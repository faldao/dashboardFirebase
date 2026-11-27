// Revise only the unique-reservation rule; preserve all other operator content.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { initializeApp, cert, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { cleanResource, nextResource } from '../lib/studio/model.mjs';
import { DEFAULT_GUEST_ASSISTANCE_PROMPTS } from '../lib/guest-assistance/prompts.mjs';

const ID='RESERVATION_IDENTIFICATION_CONVERSATIONAL';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const [action,release]=process.argv.slice(2);
if(!['--prepare','--apply','--verify'].includes(action)||!/^[a-z0-9][a-z0-9-]{1,60}$/u.test(release||''))throw new Error('Indicar acción y revisión.');
const file=path.join(root,'.integration-staging',`identification-handoff-prompt-${release}.json`);
const canonical=value=>JSON.stringify(value,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.entries(item).sort(([a],[b])=>a.localeCompare(b))):item);
const hash=value=>createHash('sha256').update(canonical(value)).digest('hex');
const account=JSON.parse(await fs.readFile(path.resolve(root,'../Firebase/chatbot-viproomer-firebase-adminsdk-fbsvc-e1b69ab2a8.json'),'utf8'));
const app=initializeApp({credential:cert(account)},'identification-handoff-rule');
const timer=setTimeout(()=>{console.error('La revisión superó45segundos.');process.exit(2);},45000);
try{
  const db=getFirestore(app);db.settings({preferRest:true});
  const ref=db.collection('configuracion_prompts_IA').doc(ID);
  if(action==='--prepare'){
    const snapshot=await ref.get(), before=snapshot.exists?snapshot.data():null;
    if(!before||before._studio?.deleted)throw new Error('El prompt no está disponible.');
    const candidate=structuredClone(before), rules=candidate.reglas_particulares?.parametros;
    const matches=rules?.filter(rule=>rule.nombre==='unique')||[];
    const replacement=DEFAULT_GUEST_ASSISTANCE_PROMPTS[ID].reglas_particulares.parametros.find(rule=>rule.nombre==='unique')?.regla;
    if(matches.length!==1||!replacement||!replacement.includes('pregunta'))throw new Error('Revisar la regla única antes de continuar.');
    matches[0].regla=replacement;
    await fs.writeFile(file,JSON.stringify({id:ID,before,candidate,expectedHash:hash(before),revision:before._studio?.revision||0},null,2),{flag:'wx'});
    console.log(JSON.stringify({prepared:true,id:ID,fromRevision:before._studio?.revision||0,changedField:'reglas_particulares.parametros[unique].regla'}));
  }else{
    const plan=JSON.parse(await fs.readFile(file,'utf8'));
    if(plan.id!==ID)throw new Error('El plan corresponde a otro prompt.');
    // Reject any plan that changes fields beyond the reviewed unique rule.
    const restored=structuredClone(plan.candidate);
    const oldRule=plan.before.reglas_particulares.parametros.find(rule=>rule.nombre==='unique');
    const newRules=restored.reglas_particulares?.parametros?.filter(rule=>rule.nombre==='unique')||[];
    if(newRules.length!==1)throw new Error('Regla no válida.');
    newRules[0].regla=oldRule.regla;
    if(hash(restored)!==hash(plan.before))throw new Error('El plan contiene cambios fuera del bloque revisado.');
    if(action==='--apply'){
      const result=await db.runTransaction(async transaction=>{
        const snapshot=await transaction.get(ref), current=snapshot.exists?snapshot.data():null;
        if(!current||current._studio?.deleted)throw new Error('El prompt cambió o fue eliminado.');
        if(hash(cleanResource(current))===hash(cleanResource(plan.candidate)))return {revision:current._studio?.revision||0,unchanged:true};
        if(hash(current)!==plan.expectedHash||(current._studio?.revision||0)!==plan.revision)throw new Error('Otra sesión cambió el prompt. Preparar otra revisión.');
        const next=nextResource(plan.candidate,current);
        transaction.set(ref,next);
        return {revision:next._studio.revision,unchanged:false};
      });
      console.log(JSON.stringify({applied:true,id:ID,...result}));
    }else{
      const snapshot=await ref.get(), current=snapshot.data();
      if(hash(cleanResource(current))!==hash(cleanResource(plan.candidate))||current._studioHistory?.[0]?.revision!==plan.revision)throw new Error('No se verificó contenido e historial.');
      console.log(JSON.stringify({verified:true,id:ID,revision:current._studio.revision,previousSaved:true}));
    }
  }
}catch(error){console.error(error.message||'No se pudo revisar el prompt.');process.exitCode=1;}
finally{clearTimeout(timer);await deleteApp(app);}
