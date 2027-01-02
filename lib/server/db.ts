import "server-only";
import { Pool, type PoolClient, type QueryResultRow } from "pg";
import { env, requireDatabaseUrl } from "@/lib/server/env";
import { log } from "./logger";

declare global {
  var __binsoPool:Pool|undefined;
}

// pg emits idle-client errors asynchronously. Only allowlisted diagnostic codes
// and aggregate counters are logged; never the driver error, client or SQL.
const connectionCodes=new Set(["57P01","57P02","57P03","08000","08001","08003","08004","08006","08007","08P01","53300","ECONNREFUSED","ECONNRESET","ENETUNREACH","EHOSTUNREACH","ETIMEDOUT","EPIPE","ENOTFOUND","EAI_AGAIN"]);
function connectionCode(error:unknown):string{
  const code=(error as {code?:unknown}|null)?.code;
  return typeof code==="string"&&connectionCodes.has(code)?code:"unknown";
}
function reportConnectionError(event:string,error:unknown,pool:Pool){
  log("error",event,{code:connectionCode(error),poolTotal:pool.totalCount,poolIdle:pool.idleCount,poolWaiting:pool.waitingCount});
}

function createPool(){
  const pool=new Pool({
    connectionString:requireDatabaseUrl(),
    max:env.databasePoolMax,
    ssl:env.databaseSsl?{rejectUnauthorized:env.databaseSslRejectUnauthorized}:undefined,
    idleTimeoutMillis:30_000,
    connectionTimeoutMillis:8_000,
    // Cancel the statement on the server; a browser abort alone cannot stop SQL.
    statement_timeout:15_000,
    idle_in_transaction_session_timeout:30_000
  });
  // pg already evicts the failed idle client. Never retry a statement or
  // close the entire pool in this handler.
  pool.on("error",error=>reportConnectionError("database_idle_client_error",error,pool));
  return pool;
}

export function db(){
  if(!global.__binsoPool)global.__binsoPool=createPool();
  return global.__binsoPool;
}

export async function query<T extends QueryResultRow=QueryResultRow>(text:string,params:unknown[]=[]){
  return db().query<T>(text,params);
}

export async function withTransaction<T>(fn:(client:PoolClient)=>Promise<T>):Promise<T>{
  const pool=db();
  const client=await pool.connect();
  let begun=false,discard=false,disconnected:Error|undefined;
  const onError=(error:Error)=>{
    discard=true;
    disconnected??=error;
    reportConnectionError("database_checked_out_client_error",error,pool);
  };
  client.on("error",onError);
  try{
    await client.query("BEGIN");
    begun=true;
    const result=await fn(client);
    if(disconnected)throw disconnected;
    await client.query("COMMIT");
    begun=false;
    return result;
  }catch(error){
    // A failed BEGIN or a lost connection cannot safely be returned to the
    // pool. A failed rollback must not replace the original operation error.
    if(!begun||disconnected)discard=true;
    else{
      try{await client.query("ROLLBACK");}
      catch(rollbackError){
        discard=true;
        reportConnectionError("database_rollback_failed",rollbackError,pool);
      }
    }
    throw error;
  }finally{
    client.removeListener("error",onError);
    client.release(discard);
  }
}

export async function withTenant<T>(organizationId:string,userId:string,fn:(client:PoolClient)=>Promise<T>,options:{snapshot?:boolean}={}):Promise<T>{
  return withTransaction(async client=>{
    if(options.snapshot)await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SELECT set_config('app.organization_id',$1,true),set_config('app.user_id',$2,true)",[organizationId,userId]);
    return fn(client);
  });
}

export async function withPlatform<T>(fn:(client:PoolClient)=>Promise<T>,options:{snapshot?:boolean}={}):Promise<T>{
  return withTransaction(async client=>{
    if(options.snapshot)await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SELECT set_config('app.platform_operator','true',true)");
    return fn(client);
  });
}
