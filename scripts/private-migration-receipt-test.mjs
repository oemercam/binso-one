import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {receiptContext, preflightReceiptDestination, ambiguousTriggerFailure, buildReceipt, finalizeMigration} from './private-migration-receipt.mjs';

const id = 'a'.repeat(32);
const digest = 'b'.repeat(64);
const source = 'c'.repeat(40);
const when = new Date('2027-01-02T07:00:00Z');
const baseEnv = path => ({BINSO_PRIVATE_MIGRATION_RECEIPT: path,
  BINSO_PRIVATE_MIGRATION_SOURCE_SHA: source, BINSO_PRIVATE_MIGRATION_RUN_ID: 'ado:123'});
const success = {status: 'success', stage: 'migration', arbitraryWorkerField: 'must-not-copy'};
const context = receiptContext('deploy/private-migration-probe.tar.gz', baseEnv('/tmp/test-receipt.json'));
const args = {result: success, context, jobId: id, digest, completedAt: when};

test('legacy invocation with no receipt context remains supported', () => {
  assert.equal(receiptContext('legacy.tar.gz', {}), null);
  assert.equal(buildReceipt({...args, context: null}), null);
});
test('known archives distinguish probe from migration', () => {
  assert.equal(context.operation, 'probe');
  assert.equal(receiptContext('deploy/private-migrations.tar.gz', baseEnv('receipt.json')).operation, 'migration');
});
test('incomplete or foreign contexts fail before authentication', () => {
  for (const env of [{BINSO_PRIVATE_MIGRATION_RECEIPT: '/tmp/test'},
    {BINSO_PRIVATE_MIGRATION_SOURCE_SHA: source}, {...baseEnv(' ')} ,
    {...baseEnv('receipt'), BINSO_PRIVATE_MIGRATION_SOURCE_SHA: 'main'},
    {...baseEnv('receipt'), BINSO_PRIVATE_MIGRATION_RUN_ID:'123'},
    {...baseEnv('receipt'), BINSO_PRIVATE_MIGRATION_RUN_ID:'ado:0'}]) {
    assert.throws(() => receiptContext('private-migrations.tar.gz', env));
  }
  assert.throws(() => receiptContext('unapproved.tar.gz', baseEnv('receipt')));
});
test('receipt includes only exact scope, source, run, job, request digest and terminal result', () => {
  assert.deepEqual(buildReceipt(args), {schemaVersion: 1, worker: 'app-binso-one-prod/db-migrations',
    operation: 'probe', sourceSha: source, runId:'ado:123', jobId:id, requestBundleSha256:digest,
    completedAtUtc: '2027-01-02T07:00:00.000Z', result:{status:'success',stage:'migration'}});
});
test('failed, non-terminal and malformed worker results cannot produce a receipt', () => {
  for (const result of [null, {}, {status:'failed',stage:'migration'}, {status:'success', stage:'upload'},
    {status:'running',stage:'migration'}]) assert.throws(() => buildReceipt({...args, result}));
});
test('wrong job, digest, source, run, operation and timestamp fail closed', () => {
  for(const override of [{jobId:'other'}, {digest:'other'}, {completedAt:new Date('bad')},
    {context:{...context,sourceSha:'main'}}, {context:{...context,runId:'ado:0'}},
    {context:{...context,operation:'other'}}]) assert.throws(() => buildReceipt({...args,...override}));
});
test('persist precedes cleanup and only sanitized fields are persisted', async () => {
  const sequence=[];
  const out=await finalizeMigration({...args, persist: async (p,r)=>{
    sequence.push('persist'); assert.equal(p, context.path); assert.equal(r.result.stage,'migration');
    assert.equal(Object.hasOwn(r,'arbitraryWorkerField'),false);
  },cleanupResult: async()=>{sequence.push('cleanup');return true;}});
  assert.deepEqual(sequence,['persist','cleanup']); assert.deepEqual(out,{receiptWritten:true,cleanupSucceeded:true});
});
test('persistence failure retains remote evidence and fails', async () => {
  let cleaned=false;
  await assert.rejects(finalizeMigration({...args,persist:async()=>{throw new Error('disk failure');},
    cleanupResult:async()=>{cleaned=true;return true;}}), /disk failure/);
  assert.equal(cleaned,false);
});
test('failed worker result never persists or cleans up', async () => {
  let called=false;
  await assert.rejects(finalizeMigration({...args,result:{status:'failed',stage:'migration'},
    persist:async()=>{called=true;},cleanupResult:async()=>{called=true;return true;}}));
  assert.equal(called,false);
});
test('cleanup failure after persisted success is explicit but not a second migration', async () => {
  const out=await finalizeMigration({...args,persist:async()=>{},cleanupResult:async()=>{throw new Error('network');}});
  assert.deepEqual(out,{receiptWritten:true,cleanupSucceeded:false});
});
test('legacy success still invokes cleanup without writing a receipt', async () => {
  let count=0;const out=await finalizeMigration({...args,context:null,persist:async()=>{throw new Error('must not');},
    cleanupResult:async()=>{count++;return true;}});
  assert.equal(count,1);assert.deepEqual(out,{receiptWritten:false,cleanupSucceeded:true});
});
test('actual file is private, valid JSON, exclusive and remains intact on collision', async () => {
  const dir=await mkdtemp(join(tmpdir(),'binso-private-migration-'));
  try {
    const path=join(dir,'receipt.json');const cx=receiptContext('private-migrations.tar.gz',baseEnv(path));
    let count=0;const cleanupResult=async()=>{count++;return true;};
    await finalizeMigration({...args,context:cx,cleanupResult});
    const saved=await readFile(path,'utf8');assert.equal(JSON.parse(saved).requestBundleSha256,digest);
    if(process.platform!=='win32')assert.equal((await stat(path)).mode&0o777,0o600);
    await assert.rejects(finalizeMigration({...args,context:cx,cleanupResult}),{code:'EEXIST'});
    assert.equal(await readFile(path,'utf8'),saved);assert.equal(count,1);
    const existing=join(dir,'existing');await writeFile(existing,'keep');
    await assert.rejects(finalizeMigration({...args,context:{...cx,path:existing},cleanupResult}),{code:'EEXIST'});
    assert.equal(await readFile(existing,'utf8'),'keep');assert.equal(count,1);
  } finally {await rm(dir,{recursive:true,force:true});}
});
test('preflight detects occupied and missing destinations before triggering', async () => {
  const dir=await mkdtemp(join(tmpdir(),'binso-private-migration-'));
  try {
    const path=join(dir,'receipt.json');const cx=receiptContext('private-migrations.tar.gz',baseEnv(path));
    await preflightReceiptDestination(null);
    await preflightReceiptDestination(cx);
    await writeFile(path,'keep');
    await assert.rejects(preflightReceiptDestination(cx),/already exists/);
    await assert.rejects(preflightReceiptDestination({...cx,path:join(dir,'missing','receipt')}),{code:'ENOENT'});
    assert.equal(await readFile(path,'utf8'),'keep');
  } finally {await rm(dir,{recursive:true,force:true});}
});
test('transport ambiguity after trigger polls the same job, explicit errors remain errors', () => {
  assert.equal(ambiguousTriggerFailure(new DOMException('timeout','TimeoutError')),true);
  assert.equal(ambiguousTriggerFailure(new TypeError('network ambiguous')),true);
  assert.equal(ambiguousTriggerFailure(new Error('HTTP 403')),false);
});
test('actual invocation wires the context before auth and single trigger before finalization', async () => {
  const script=await readFile(new URL('./invoke-private-migrations.mjs',import.meta.url),'utf8');
  assert(script.indexOf('const context = receiptContext') < script.indexOf('const token = execFileSync'));
  assert(script.indexOf('await preflightReceiptDestination(context)') < script.indexOf('const token = execFileSync'));
  assert.equal((script.match(/await put\('\.json'/g)??[]).length,1);
  assert(script.includes('if (!ambiguousTriggerFailure(error)) throw error;'));
  assert(script.indexOf('const finalized = await finalizeMigration') < script.indexOf("method: 'DELETE'"));
  assert(script.includes("status === 404 || response.status === 429 || response.status >= 500"));
});
