import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
export function checkAdvisories(report){
 if(!report||!report.advisories||typeof report.advisories!=='object'||Array.isArray(report.advisories))throw new Error('Invalid dependency audit report');
 for(const advisory of Object.values(report.advisories)){
  if(!advisory||!['low','moderate','high','critical'].includes(advisory.severity))throw new Error('Invalid dependency advisory');
  if(['high','critical'].includes(advisory.severity))throw new Error('Blocking dependency advisory: '+(advisory.github_advisory_id??advisory.id));
 }
 return [];
}
// Report identifiers only. Do not print registry payloads, paths or remediation
// text, which may contain unrelated or untrusted information.
export function describeNonBlockingAdvisories(report){
 checkAdvisories(report);
 return Object.values(report.advisories).map(advisory=>({
  severity:advisory.severity,
  advisory:typeof advisory.github_advisory_id==='string'&&/^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/i.test(advisory.github_advisory_id)?advisory.github_advisory_id:typeof advisory.id==='number'&&Number.isSafeInteger(advisory.id)&&advisory.id>0?String(advisory.id):'unknown',
  package:typeof advisory.module_name==='string'&&advisory.module_name.length<=214&&/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(advisory.module_name)?advisory.module_name:'unknown'
 }));
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 // Never allow a development exception to bypass the production dependency gate.
 const production=spawnSync('pnpm',['audit','--prod','--audit-level','high'],{stdio:'inherit',shell:process.platform==='win32'});
 if(production.error)throw production.error;
 if(production.status!==0)throw new Error('Production dependency audit is blocking');
 const result=spawnSync('pnpm',['audit','--audit-level','high','--json'],{encoding:'utf8',shell:process.platform==='win32'});
 if(result.error)throw result.error;
 if(result.status===0)console.log('Full dependency audit passed.');
 else{let report;try{report=JSON.parse(result.stdout)}catch{throw new Error('Dependency audit did not return valid JSON')}
 const findings=describeNonBlockingAdvisories(report);
 console.error('Dependency audit advisory identifiers (diagnostic only; gate still blocked): '+JSON.stringify(findings));
 throw new Error('Full dependency audit failed without a valid successful exit');}
}
