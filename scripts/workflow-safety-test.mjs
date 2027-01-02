import assert from 'node:assert/strict';
import './v8-runtime-grants-test.mjs';
import fs from 'node:fs';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),yaml=createRequire(require.resolve('eslint'))('js-yaml');
const directory='.github/workflows';
const setup=yaml.load(fs.readFileSync('.github/actions/setup-node/action.yml','utf8'));
for(const step of setup.runs.steps)if(step.uses)assert(/@[a-f0-9]{40}$/.test(step.uses),'Pinned composite dependency');
const workflows=Object.fromEntries(fs.readdirSync(directory).filter(f=>f.endsWith('.yml')).map(f=>[f,yaml.load(fs.readFileSync(directory+'/'+f,'utf8'))]));
for(const file of ['quality.yml','avatar-profile.yml','document-discounts.yml','v25-final-sample.yml','invoice-readiness.yml']){
 const install=Object.values(workflows[file].jobs).flatMap(job=>job.steps??[]).find(step=>step.run?.includes('install --with-deps'));
 assert(install,'Every browser workflow retains complete system dependency installation: '+file);
 assert(install.run.indexOf('bash scripts/prepare-browser-host.sh')>=0&&install.run.indexOf('bash scripts/prepare-browser-host.sh')<install.run.indexOf('install --with-deps'),'Prepare the same reliable signed archive before browser dependencies: '+file);
}
const browserHost=fs.readFileSync('scripts/prepare-browser-host.sh','utf8');
assert(browserHost.includes('https://archive.ubuntu.com/ubuntu'));
assert(browserHost.includes('/etc/apt/apt-mirrors.txt'),'Hosted Ubuntu mirror+file sources must be prepared too');
assert(!/AllowUnauthenticated|AllowInsecureRepositories|Verify-Peer.*false|trusted=yes/.test(browserHost),'Mirror reliability cannot bypass package or TLS verification');
for(const name of ['checks','ux-compliance']){
 const checkout=workflows['quality.yml'].jobs[name].steps.find(step=>step.uses?.startsWith('actions/checkout@'));
 assert.equal(checkout.with['fetch-depth'],0,'Immutable navigation reference checks require real historical source in '+name);
 assert.equal(checkout.with['persist-credentials'],false,'Historical source access cannot persist credentials');
}
// Evaluate the actual event expressions over synthetic contexts; no credentials,
// service calls, deployment, mail or database operation is executed by this test.
const evaluate=(expression,github,inputs={})=>Function('github','inputs','return ('+expression.replace(/^\$\{\{\s*|\s*\}\}$/g,'')+')')(github,inputs);
for(const [file,workflow] of Object.entries(workflows)){
 assert.equal(workflow.permissions.contents,'read',file);
 assert(!['pull_request_target','workflow_run'].some(event=>event in workflow.on),'No privileged follow-on trigger: '+file);
 for(const [name,job] of Object.entries(workflow.jobs)){
  assert(job['timeout-minutes']>0&&job['timeout-minutes']<=45,'Bounded job: '+file+'/'+name);
  for(const step of job.steps??[])if(step.uses&&!step.uses.startsWith('./'))assert(/@[a-f0-9]{40}$/.test(step.uses),'Immutable action: '+step.uses);
  if(['production','production-app'].includes(job.environment)){
   assert(job.if,'Production job needs an explicit branch guard: '+file);
   for(const event_name of ['push','schedule','workflow_dispatch'])assert.equal(Boolean(evaluate(job.if,{event_name,ref:'refs/heads/feature'},{approve_production:true})),false,file);
  }
 }
}
const graph=workflows['graph-mail-readiness.yml'];
const graphStep=graph.jobs['graph-mail'].steps.find(s=>s.env?.SEND_SELF_TEST);
for(const event_name of ['push','schedule','workflow_dispatch'])for(const send_self_test of [false,true]){
 assert.equal(evaluate(graphStep.env.SEND_SELF_TEST,{event_name},{send_self_test}),event_name==='workflow_dispatch'&&send_self_test);
}
assert(graphStep.run.indexOf('if [ "$SEND_SELF_TEST" != true ]')<graphStep.run.indexOf('/sendMail'));
assert(graphStep.run.includes('exit 0'),'Read-only validation exits before sendMail');
assert.equal(workflows['retention-maintenance.yml'],undefined,'Azure owns scheduled authentication retention');
const watch=workflows['operations-watch.yml'];
assert.equal(watch.permissions['id-token'],undefined,'Operations Watch only uses public status endpoints');
assert(watch.jobs['readiness-and-maintenance'].steps.some(step=>step.run?.includes('/api/health/retention')));
assert.equal(graph.on.workflow_dispatch.inputs.send_self_test.default,false);
const deploy=workflows['deploy-azure.yml'].jobs.deploy;
const appRelease=workflows['deploy-production.yml'];
for(const [file,workflow] of Object.entries(workflows)){
 if(file==='deploy-production.yml'||file==='pr-quality.yml')continue;
 assert(!workflow.on.push&&!workflow.on.pull_request,'Separate checks do not run on code changes: '+file);
}
const prQuality=workflows['pr-quality.yml'];
assert.deepEqual(prQuality.on,{pull_request:{branches:['main']}});
assert.deepEqual(prQuality.permissions,{contents:'read'});
assert.deepEqual(Object.keys(prQuality.jobs),['contracts']);
const prContract=prQuality.jobs.contracts;
assert.equal(prContract.name,'PR quality contracts');
assert.equal(prContract.environment,undefined);
assert.equal(prContract.permissions,undefined);
assert.equal(prContract.if,undefined);
const prCheckout=prContract.steps.find(step=>step.uses?.startsWith('actions/checkout@'));
assert.equal(prCheckout.with['persist-credentials'],false);
assert(!/secrets\.|azure\/|deploy-production/.test(JSON.stringify(prQuality)),'PR checks cannot use deployment credentials or actions');
assert.deepEqual(appRelease.on.push.branches,['main'],'Only main pushes trigger customer releases');
assert.ok(appRelease.on.workflow_dispatch,'Manual retry remains available');
assert.equal(appRelease.on.workflow_dispatch.inputs.deploy,undefined,'Customer releases do not require a manual approval input');
assert.equal(appRelease.concurrency.group,workflows['deploy-azure.yml'].concurrency.group);
assert.equal(appRelease.jobs.release.needs,'package');
assert.equal(appRelease.jobs.package.permissions?.['id-token'],undefined,'Packaging cannot authenticate to Azure');
const artifactCheck=appRelease.jobs.release.steps.find(step=>step.id==='package').run;
for(const guard of ['node scripts/release-artifact.mjs verify','git merge-base --is-ancestor','git diff --quiet'])
 assert(artifactCheck.includes(guard),'App release guard: '+guard);
assert.doesNotMatch(artifactCheck,/workflows\/quality|gh run download/,'Customer deploy builds in the same workflow');
const appSteps=appRelease.jobs.release.steps;
const applyMigration=appSteps.find(step=>step.name==='Apply migrations through the private Azure slot');
assert.ok(applyMigration.if.includes("steps.package.outputs.migrate == 'true'"));
assert.ok(appSteps.indexOf(applyMigration)<appSteps.findIndex(step=>step.id==='release'));
assert.equal(appSteps.find(step=>step.id==='release').if,'inputs.probe_migrations != true');
// The one-time 2026-10-27 checksum attestation is complete. Its exact historical
// plan and receipt are documented; the ongoing release uses the private slot.
// Never restore a hosted-runner firewall writer merely to re-run old evidence.
assert.equal(workflows['legacy-checksum-attestation.yml'],undefined,'Completed one-time attestation must not remain a dispatchable workflow');
assert.equal(fs.existsSync('.github/actions/postgres-runner-access/action.yml'),false,'Retired firewall composite action cannot open public runner access');
assert.equal(fs.existsSync('scripts/postgres-runner-access.sh'),false,'Retired automation cannot create or delete hosted-runner firewall rules');
for(const [file,workflow] of Object.entries(workflows)){
 assert.doesNotMatch(JSON.stringify(workflow),/postgres-runner-access|firewall-rule\s+(?:create|delete)|legacy-checksum-attestation\.mjs/,'No active workflow revives the retired public database writer: '+file);
}
assert(workflows['quality.yml'].jobs.checks.steps.some(step=>step.run==='node scripts/legacy-checksum-attestation-test.mjs'),'Attestation adversaries are mandatory in CI');
assert.equal(workflows['deploy-azure.yml'].permissions['id-token'],undefined,'OIDC is job-scoped');
assert.equal(deploy.permissions['id-token'],'write');
const guard=deploy.steps[0];
assert.equal(guard.name,'Validate dispatch identity before checking out code');
const validate=Function('process','context',guard.with.script),sha='a'.repeat(40);
validate({env:{BINSO_DEPLOY_SHA:sha}},{sha,ref:'refs/heads/main'});
for(const context of [{sha:'b'.repeat(40),ref:'refs/heads/main'},{sha,ref:'refs/heads/feature'}])assert.throws(()=>validate({env:{BINSO_DEPLOY_SHA:sha}},context));
assert.throws(()=>validate({env:{BINSO_DEPLOY_SHA:'main'}},{sha,ref:'refs/heads/main'}));
const steps=deploy.steps.map(s=>s.name);
assert.equal(workflows['deploy-azure.yml'].on.workflow_dispatch.inputs.apply_v8_runtime_grants.default,false,'V8 runtime grants require separate explicit opt-in');
const grantStep=deploy.steps.find(s=>s.name==='Apply explicitly approved V8 runtime object grants');
assert.equal(evaluate(grantStep.if,{},{}),false);
assert.equal(evaluate(grantStep.if,{},{apply_v8_runtime_grants:false}),false);
assert.equal(evaluate(grantStep.if,{},{apply_v8_runtime_grants:true}),true);
assert(grantStep.run.includes("fs.readFile('database/operations/grant-v8-billing-completion.sql','utf8')")&&grantStep.run.includes('rejectUnauthorized:true'),'Only the reviewed SQL is executed with verified TLS');
assert(steps.indexOf('Validate and migrate Azure PostgreSQL')<steps.indexOf(grantStep.name)&&steps.indexOf(grantStep.name)<steps.indexOf('Validate runtime role and prepare authorized development settings'),'Reviewed grants follow migration and precede runtime validation and deployment');
assert(steps.indexOf('Validate deploy artifact')<steps.indexOf('Validate and migrate Azure PostgreSQL'));
assert(deploy.steps.find(s=>s.name==='Validate deploy artifact').run.includes('release-artifact.mjs verify'));
const quality=workflows['quality.yml'];
assert.deepEqual(quality.jobs.quality.needs,['plan','checks','build','browser','ux-compliance','scanner-engine']);
assert.equal(quality.permissions['id-token'],undefined,'Untrusted PR tests cannot request Azure identity');
assert(quality.jobs.checks.steps.some(s=>s.run?.includes('node scripts/workflow-safety-test.mjs')),'Safety test is a mandatory Quality contract');
const promotion=quality.jobs.quality.steps;
const verification=promotion.findIndex(s=>s.run?.includes('release-artifact.mjs verify'));
assert(verification>promotion.findIndex(s=>s.uses?.startsWith('actions/checkout@'))&&verification>promotion.findIndex(s=>s.uses?.startsWith('actions/setup-node@')),'Central verifier source and runtime must exist before verification');
assert.equal(promotion[verification].if,undefined,'Non-production PR/manual runs also exercise the final verifier');
console.log('Workflow safety: actual YAML event truth tables, main-only production jobs, explicit writes, pinned actions, timeouts, exact dispatch and mandatory gates passed.');
