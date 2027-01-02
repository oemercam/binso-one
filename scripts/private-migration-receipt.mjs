import {access, lstat, open, stat} from 'node:fs/promises';
import {constants} from 'node:fs';
import {basename, dirname} from 'node:path';

const worker = 'app-binso-one-prod/db-migrations';
const formats = new Map([
  ['private-migrations.tar.gz', 'migration'],
  ['private-migration-probe.tar.gz', 'probe'],
]);

// Opt-in for a protected release adapter. The caller must independently bind
// this source SHA and run ID to the approved source artifact and pipeline run.
export function receiptContext(input, env) {
  const path = env.BINSO_PRIVATE_MIGRATION_RECEIPT;
  const sourceSha = env.BINSO_PRIVATE_MIGRATION_SOURCE_SHA;
  const runId = env.BINSO_PRIVATE_MIGRATION_RUN_ID;
  if (path === undefined && sourceSha === undefined && runId === undefined) return null;
  const operation = formats.get(basename(input));
  if (typeof path !== 'string' || !path.trim() || !operation ||
      !/^[a-f0-9]{40}$/.test(sourceSha ?? '') ||
      !/^(ado|github):[1-9][0-9]{0,18}$/.test(runId ?? '')) {
    throw new Error('Private migration receipt requires a known package, path, exact source SHA and protected run ID');
  }
  return {path, operation, sourceSha, runId};
}

// Reject an already occupied or unavailable destination before authentication
// or triggering a job. The exclusive open still protects the later race.
export async function preflightReceiptDestination(context) {
  if (!context) return;
  try {
    await lstat(context.path);
    throw new Error('Private migration receipt destination already exists');
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const parent = dirname(context.path);
  if (!(await stat(parent)).isDirectory()) throw new Error('Private migration receipt parent is not a directory');
  await access(parent, constants.W_OK);
}

// Only these ambiguous transport outcomes may have accepted the trigger.
// Continue polling the original ID; never submit a second trigger.
export function ambiguousTriggerFailure(error) {
  return error?.name === 'TimeoutError' || error instanceof TypeError;
}

export function buildReceipt({result, context, jobId, digest, completedAt}) {
  if (!result || result.status !== 'success' || result.stage !== 'migration') {
    const stage = /^[a-z_]{1,40}$/.test(String(result?.stage)) ? String(result.stage) : 'unknown';
    throw new Error('Private migration job ' + jobId + ' failed at ' + stage);
  }
  if (!context) return null;
  if (!/^[a-f0-9]{32}$/.test(jobId) || !/^[a-f0-9]{64}$/.test(digest) ||
      !['migration', 'probe'].includes(context.operation) ||
      !/^[a-f0-9]{40}$/.test(context.sourceSha) ||
      !/^(ado|github):[1-9][0-9]{0,18}$/.test(context.runId) ||
      !(completedAt instanceof Date) || !Number.isFinite(completedAt.getTime())) {
    throw new Error('Private migration receipt has an invalid evidence context');
  }
  return {
    schemaVersion: 1, worker, operation: context.operation,
    sourceSha: context.sourceSha, runId: context.runId, jobId,
    requestBundleSha256: digest, completedAtUtc: completedAt.toISOString(),
    result: {status: 'success', stage: 'migration'},
  };
}

// No overwrite, no arbitrary worker response fields, no credentials. A caller
// must publish/verify the receipt in its existing protected pipeline artifact.
// It attests observed success, not remote digest echo, lease, idle or permission.
export async function writeReceipt(path, receipt) {
  const file = await open(path, 'wx', 0o600);
  try {
    await file.writeFile(JSON.stringify(receipt) + '\n', {encoding: 'utf8'});
    await file.sync();
  } finally {
    await file.close();
  }
}

export async function finalizeMigration({result, context, jobId, digest, cleanupResult,
    completedAt = new Date(), persist = writeReceipt}) {
  const receipt = buildReceipt({result, context, jobId, digest, completedAt});
  // Failed persistence is fatal and deliberately leaves the remote result
  // available for operator reconciliation. Do not hide failures or retry jobs.
  if (receipt) await persist(context.path, receipt);
  let cleanupSucceeded = false;
  try {
    cleanupSucceeded = await cleanupResult() === true;
  } catch {
    // A successful job remains successful if optional cleanup fails.
  }
  return {receiptWritten: receipt !== null, cleanupSucceeded};
}
