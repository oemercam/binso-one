import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import fs from 'node:fs/promises';
import ts from 'typescript';

// Exercise the exact TypeScript source with the real production logger;
// substitute only the Pool constructor/fixture env, never a production URL.
const moduleUrl=source=>'data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64');
const logger=moduleUrl((await fs.readFile('lib/server/logger.ts','utf8')).replace('import "server-only";',''));
const poolModule=moduleUrl('export const Pool=globalThis.__binsoDbResilienceFixturePool;');
const envModule=moduleUrl('export const env={databasePoolMax:2,databaseSsl:false};export function requireDatabaseUrl(){return globalThis.__binsoDbResilienceFixtureUrl;}');
const source=(await fs.readFile('lib/server/db.ts','utf8')).replace('import "server-only";','').replace('"pg"',JSON.stringify(poolModule)).replace('"@/lib/server/env"',JSON.stringify(envModule)).replace('"./logger"',JSON.stringify(logger));
const captured=[];
const previousError=console.error;
const oldPool=globalThis.__binsoPool;
const keyPool='__binsoDbResilienceFixturePool',keyUrl='__binsoDbResilienceFixtureUrl';
assert.equal(globalThis[keyPool],undefined);
assert.equal(globalThis[keyUrl],undefined);
assert.equal(oldPool,undefined,'must run in isolated test process or with no application pool');
const failure=(code='57P01')=>Object.assign(new Error('SYNTHETIC-PRIVATE-DB-PASSWORD'),{code,detail:'SYNTHETIC-PRIVATE-DETAIL',client:{connectionString:'SYNTHETIC-PRIVATE-URL'}});
class Client extends EventEmitter{
 statements=[];releases=[];failures=new Map();
 async query(sql){this.statements.push(sql);if(this.failures.has(sql))throw this.failures.get(sql);return {rows:[]};}
 release(discard){this.releases.push(discard);}
}
class MockPool extends EventEmitter{
 totalCount=1;idleCount=1;waitingCount=0;client=new Client();
 async connect(){return this.client;}
}
function checkLog(event,code){
 const entry=JSON.parse(captured.at(-1)[0]);
 assert.equal(entry.message,event);assert.equal(entry.code,code);
 for(const field of ['poolTotal','poolIdle','poolWaiting'])assert.equal(typeof entry[field],'number');
 assert.ok(!JSON.stringify(captured).includes('SYNTHETIC-PRIVATE'));
}
try{
 console.error=(...args)=>captured.push(args);
 globalThis[keyPool]=MockPool;globalThis[keyUrl]='fixture-only';
 const simulated=await import(moduleUrl(source));
 const pool=simulated.db();
 assert.equal(simulated.db(),pool);assert.equal(pool.listenerCount('error'),1);
 assert.doesNotThrow(()=>pool.emit('error',failure(),{connectionString:'SYNTHETIC-PRIVATE-CLIENT'}));
 checkLog('database_idle_client_error','57P01');
 pool.emit('error',failure('SYNTHETIC-PRIVATE-CODE'));
 checkLog('database_idle_client_error','unknown');
 assert.equal(await simulated.withTransaction(async()=>42),42);
 assert.deepEqual(pool.client.statements,['BEGIN','COMMIT']);assert.deepEqual(pool.client.releases,[false]);assert.equal(pool.client.listenerCount('error'),0);
 pool.client=new Client();let original=failure('ECONNRESET');
 await assert.rejects(()=>simulated.withTransaction(async()=>{throw original;}),error=>error===original);
 assert.deepEqual(pool.client.statements,['BEGIN','ROLLBACK']);assert.deepEqual(pool.client.releases,[false]);
 pool.client=new Client();pool.client.failures.set('ROLLBACK',failure('EPIPE'));
 await assert.rejects(()=>simulated.withTransaction(async()=>{throw original;}),error=>error===original);
 assert.deepEqual(pool.client.releases,[true]);checkLog('database_rollback_failed','EPIPE');
 pool.client=new Client();pool.client.failures.set('BEGIN',original);
 await assert.rejects(()=>simulated.withTransaction(async()=>assert.fail('callback after failed BEGIN')),error=>error===original);
 assert.deepEqual(pool.client.statements,['BEGIN']);assert.deepEqual(pool.client.releases,[true]);
 pool.client=new Client();
 await assert.rejects(()=>simulated.withTransaction(async client=>{client.emit('error',original);return 'must-not-commit';}),error=>error===original);
 assert.deepEqual(pool.client.statements,['BEGIN']);assert.deepEqual(pool.client.releases,[true]);assert.equal(pool.client.listenerCount('error'),0);checkLog('database_checked_out_client_error','ECONNRESET');
 pool.client=new Client();pool.client.failures.set('COMMIT',original);
 await assert.rejects(()=>simulated.withTransaction(async()=>42),error=>error===original);
 assert.deepEqual(pool.client.statements,['BEGIN','COMMIT','ROLLBACK'],'Never automatically replay transaction writes');
 console.log('DB resilience simulated: idle and checked-out error events, safe log fields, original errors preserved, discard and never replay passed.');

 const address=process.env.BINSO_DB_PARALLEL_TEST_URL;
 if(address){
  const url=new URL(address);
  assert.ok(['localhost','127.0.0.1'].includes(url.hostname)&&url.port==='5432'&&url.pathname==='/binso_v213_test'&&url.username==='binso_test'&&url.password==='binso_test'&&!url.search&&!url.hash,'Only the disposable localhost PostgreSQL fixture is allowed');
  const {Pool:PgPool}=await import('pg');
  delete globalThis.__binsoPool;
  globalThis[keyPool]=PgPool;
  globalThis[keyUrl]=address;
  // Different data URL => clean module evaluation and fresh real Pool binding.
  const realPoolModule=moduleUrl('export const Pool=globalThis.__binsoDbResilienceFixturePool; // isolated-real-pool');
  const realSource=source.replace(JSON.stringify(poolModule),JSON.stringify(realPoolModule));
  const actual=await import(moduleUrl(realSource+'\n// isolated-real-postgres'));
  const connection=actual.db();
  const control=new PgPool({connectionString:address,max:1});
  try{
   const guard=(await control.query('SELECT current_database() AS db,current_user AS actor,pg_backend_pid() AS pid')).rows[0];
   assert.equal(guard.db,'binso_v213_test');assert.equal(guard.actor,'binso_test');
   const idle=(await actual.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
   assert.notEqual(idle,guard.pid);assert.equal(connection.idleCount,1);
   const idleError=once(connection,'error',{signal:AbortSignal.timeout(8000)});
   assert.equal((await control.query('SELECT pg_terminate_backend($1) AS terminated',[idle])).rows[0].terminated,true);
   const [driverError]=await idleError;
   assert.equal(driverError.code,'57P01');checkLog('database_idle_client_error','57P01');
   const recovered=(await actual.query('SELECT pg_backend_pid() AS pid,1 AS ready')).rows[0];
   assert.equal(recovered.ready,1);assert.notEqual(recovered.pid,idle);
   await assert.rejects(()=>actual.withTransaction(async client=>{
    const leased=(await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    assert.notEqual(leased,guard.pid);
    const lost=once(client,'error',{signal:AbortSignal.timeout(8000)});
    assert.equal((await control.query('SELECT pg_terminate_backend($1) AS terminated',[leased])).rows[0].terminated,true);
    const [error]=await lost;assert.equal(error.code,'57P01');
    return 'must-not-commit';
   }),error=>error.code==='57P01');
   checkLog('database_checked_out_client_error','57P01');
   assert.equal((await actual.query('SELECT 1 AS ready')).rows[0].ready,1);
   console.log('DB resilience native isolated PostgreSQL: real idle and leased backend termination, 57P01, safe logs and replacement connection passed.');
  }finally{await connection.end();await control.end();}
 }
}finally{
 console.error=previousError;
 delete globalThis.__binsoPool;delete globalThis[keyPool];delete globalThis[keyUrl];
}
