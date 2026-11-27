import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { getExistingFirebaseCliAccessToken } from '../.integration-staging/firebase-cli-read-token.mjs';
const PROJECT = 'chatbot-viproomer', COLLECTION = 'whatsapp_session_channels';
const release = `projects/${PROJECT}/releases/cloud.firestore`;
const filename = new URL('../.integration-staging/consultas-publicacion-20261120/reglas-canales.json', import.meta.url);
const sha = value => createHash('sha256').update(value).digest('hex');
const mode = process.argv[2];
if (!['--prepare','--validate','--publish','--verify'].includes(mode)) throw new Error('Acción de reglas inválida');
const { accessToken } = await getExistingFirebaseCliAccessToken();
async function api(name, method='GET', body) {
  if (!new RegExp(`^projects/${PROJECT}(?::test|/(?:releases/cloud\\.firestore|rulesets(?:/[A-Za-z0-9-]+)?))$`, 'u').test(name)) throw new Error('Ruta inesperada');
  const response = await fetch(`https://firebaserules.googleapis.com/v1/${name}`, {method,headers:{Authorization:`Bearer ${accessToken}`,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(20000)});
  const data = await response.json(); if(!response.ok)throw new Error(`No se pudo verificar reglas (HTTP ${response.status})`); return data;
}
async function current(){const publication=await api(release);if(!new RegExp(`^projects/${PROJECT}/rulesets/[A-Za-z0-9-]+$`,'u').test(publication.rulesetName||''))throw new Error('Publicación inesperada');const rules=await api(publication.rulesetName);if(rules.source?.files?.length!==1||rules.source.files[0].name!=='firestore.rules')throw new Error('Fuente inesperada');return {publication,source:rules.source.files[0].content};}
function proposed(source){
  if(typeof source!=='string'||source.length>100000||(source.match(/\ballow\b/gu)||[]).length!==1||!source.includes('match /{collection}/{document=**}'))throw new Error('Se necesita revisar la estructura de reglas');
  if(source.includes(`collection != '${COLLECTION}'`))return source;
  const matches=[...source.matchAll(/allow read, write: if request\.auth != null[\s\S]*?;/gu)];if(matches.length!==1)throw new Error('Permiso amplio no reconocido');
  const before=matches[0][0];return source.replace(before,`${before.slice(0,-1)}\n        && collection != '${COLLECTION}';`);
}
async function test(source, backupPrivate){
  const exclusions=[...source.matchAll(/collection != '([^']+)'/gu)].map(m=>m[1]);
  const paths=[...new Set([...exclusions.filter(v=>v!==COLLECTION),COLLECTION])].flatMap(name=>[{path:`${name}/prueba_reglas`,private:name!==COLLECTION||backupPrivate},{path:`${name}/prueba_reglas/partes/prueba`,private:name!==COLLECTION||backupPrivate}]);
  paths.push({path:'configuracion_prompts_IA/prueba_reglas',private:false});
  const actors=[null,{uid:'prueba-reglas-operador',token:{firebase:{sign_in_provider:'password'}}},{uid:'prueba-reglas-anonimo',token:{firebase:{sign_in_provider:'anonymous'}}}];
  const cases=paths.flatMap(target=>actors.flatMap(auth=>['get','create'].map(method=>({expectation:auth&&!target.private?'ALLOW':'DENY',request:{path:`/databases/(default)/documents/${target.path}`,method,auth,time:new Date().toISOString()},expressionReportLevel:'NONE'}))));
  const result=await api(`projects/${PROJECT}:test`,'POST',{source:{files:[{name:'firestore.rules',content:source}]},testSuite:{testCases:cases}});
  if(result.issues?.some(v=>v.severity==='ERROR')||result.testResults?.length!==cases.length||result.testResults.some(v=>v.state!=='SUCCESS'))throw new Error('No pasó la verificación de privacidad');return cases.length;
}
try {
  if(mode==='--prepare'){
    const before=await current(),next=proposed(before.source);
    const plan={project:PROJECT,collection:COLLECTION,baseline:before.publication,original:before.source,proposed:next,before_sha:sha(before.source),after_sha:sha(next)};
    await fs.mkdir(new URL('.',filename),{recursive:true});await fs.writeFile(filename,JSON.stringify(plan,null,2),{flag:'wx'});
    console.log(JSON.stringify({prepared:true,project:PROJECT,changed:plan.before_sha!==plan.after_sha,existing_exclusions:[...before.source.matchAll(/collection != '([^']+)'/gu)].map(m=>m[1])}));
  }else{
    const plan=JSON.parse(await fs.readFile(filename,'utf8'));if(plan.project!==PROJECT||plan.collection!==COLLECTION||sha(plan.original)!==plan.before_sha||proposed(plan.original)!==plan.proposed||sha(plan.proposed)!==plan.after_sha)throw new Error('Plan inesperado');
    const active=await current();
    if(mode==='--verify'){if(active.source!==plan.proposed)throw new Error('No está publicada la privacidad del resguardo');console.log(JSON.stringify({verified:true,project:PROJECT,ruleset:active.publication.rulesetName}));}
    else {
      if(active.publication.rulesetName!==plan.baseline.rulesetName||active.source!==plan.original)throw new Error('Cambió la publicación; no se reemplaza');
      const baselineCases=await test(plan.original,plan.original===plan.proposed),proposedCases=await test(plan.proposed,true);
      if(mode==='--validate')console.log(JSON.stringify({validated:true,baselineCases,proposedCases}));
      else{
        const check=await current();if(check.source!==plan.original||check.publication.rulesetName!==plan.baseline.rulesetName)throw new Error('Cambió la publicación durante la validación');
        const rules=await api(`projects/${PROJECT}/rulesets`,'POST',{source:{files:[{name:'firestore.rules',content:plan.proposed}]}});
        if(!new RegExp(`^projects/${PROJECT}/rulesets/[A-Za-z0-9-]+$`,'u').test(rules.name||''))throw new Error('Ruleset inesperado');
        await api(release,'PATCH',{release:{name:release,rulesetName:rules.name}});const final=await current();if(final.source!==plan.proposed)throw new Error('No coincide la publicación');
        const receipt={published:true,ruleset:final.publication.rulesetName,baselineCases,proposedCases,sha256:plan.after_sha};await fs.writeFile(new URL('reglas-canales-publicadas.json',filename),JSON.stringify(receipt,null,2),{flag:'wx'});console.log(JSON.stringify(receipt));
      }
    }
  }
}catch(error){console.error(error.message||'No se pudo verificar privacidad');process.exitCode=1;}
