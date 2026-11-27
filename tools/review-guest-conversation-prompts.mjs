import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { initializeApp, cert, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { cleanResource, nextResource } from '../lib/studio/model.mjs';
import { buildReviewedPrompt, REVIEW_POLICY, REVIEW_PROMPT_IDS } from './guest-prompt-revision-content.mjs';
import { DEFAULT_GUEST_ASSISTANCE_PROMPTS } from '../lib/guest-assistance/prompts.mjs';
import { DEFAULT_IDENTIFICATION_PROMPT } from '../../ViproomerChatbotBackend/lib/reservation-identification/prompt.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const action = process.argv[2];
const release = process.argv[3];
if (!['--prepare','--apply','--verify'].includes(action) || !/^[a-z0-9][a-z0-9-]{1,60}$/u.test(release||'')) throw new Error('Usá --prepare|--apply|--verify y un ID de revisión.');
const planFile = path.join(root, '.integration-staging', `saved-prompts-${release}.json`);
const canonical = value => JSON.stringify(value, function(_key, item) {
  return item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a],[b])=>a.localeCompare(b))) : item;
});
const hash = value => createHash('sha256').update(canonical(value)).digest('hex');
const settings = { identificationDefault:DEFAULT_IDENTIFICATION_PROMPT, assistanceDefaults:DEFAULT_GUEST_ASSISTANCE_PROMPTS };
const account = JSON.parse(await fs.readFile(path.resolve(root, '../Firebase/chatbot-viproomer-firebase-adminsdk-fbsvc-e1b69ab2a8.json'), 'utf8'));
const app = initializeApp({credential:cert(account)}, 'review-guest-conversation-prompts');
const timer = setTimeout(()=>{console.error('La revisión excedió45segundos.');process.exit(2);},45000);
try {
  const db = getFirestore(app); db.settings({preferRest:true});
  const refs = REVIEW_PROMPT_IDS.map(id=>db.collection('configuracion_prompts_IA').doc(id));
  if (action==='--prepare') {
    const snapshots = await db.getAll(...refs);
    const entries = snapshots.map((snapshot,index)=>{
      if (!snapshot.exists) throw new Error(`No existe ${REVIEW_PROMPT_IDS[index]}.`);
      const before = snapshot.data();
      const candidate = buildReviewedPrompt(snapshot.id, before, settings);
      return { id:snapshot.id, expected_revision:before._studio?.revision||0, expected_hash:hash(before), before, candidate };
    });
    await fs.mkdir(path.dirname(planFile),{recursive:true});
    await fs.writeFile(planFile,JSON.stringify({policy:REVIEW_POLICY,prepared_at:new Date().toISOString(),entries},null,2),{flag:'wx'});
    console.log(JSON.stringify({action:'prepared',file:planFile,changes:entries.map(item=>({id:item.id,from_revision:item.expected_revision,to_revision:item.expected_revision+1}))}));
  } else {
    const plan=JSON.parse(await fs.readFile(planFile,'utf8'));
    if (plan.policy!==REVIEW_POLICY || plan.entries.length!==REVIEW_PROMPT_IDS.length || plan.entries.some((item,index)=>item.id!==REVIEW_PROMPT_IDS[index])) throw new Error('Plan de revisión inválido.');
    if (action==='--apply') {
      const updated = await db.runTransaction(async transaction=>{
        const snapshots = await Promise.all(refs.map(ref=>transaction.get(ref)));
        const changes = snapshots.map((snapshot,index)=>{
          const entry=plan.entries[index], current=snapshot.exists?snapshot.data():null;
          if (!current || current._studio?.deleted) throw new Error(`Cambió o se eliminó ${entry.id}. No se sobrescribe.`);
          if (hash(cleanResource(current))===hash(cleanResource(entry.candidate))) return {id:entry.id,unchanged:true,revision:current._studio?.revision||0};
          if (hash(current)!==entry.expected_hash || (current._studio?.revision||0)!==entry.expected_revision) throw new Error(`Otra sesión cambió ${entry.id}; prepará y revisá otro plan.`);
          const next=nextResource(entry.candidate,current);
          if (Buffer.byteLength(JSON.stringify(next),'utf8')>800000) throw new Error(`El documento ${entry.id} supera el tamaño permitido.`);
          return {id:entry.id,next,revision:next._studio.revision};
        });
        changes.forEach((item,index)=>{if(item.next)transaction.set(refs[index],item.next);});
        return changes.map(({id,revision,unchanged})=>({id,revision,unchanged:!!unchanged}));
      });
      console.log(JSON.stringify({action:'applied',policy:REVIEW_POLICY,updated}));
    } else {
      const snapshots=await db.getAll(...refs);
      const verified=snapshots.map((snapshot,index)=>{
        const current=snapshot.data(), entry=plan.entries[index];
        if (!current || hash(cleanResource(current))!==hash(cleanResource(entry.candidate))) throw new Error(`No coincide la revisión guardada de ${entry.id}.`);
        return {id:entry.id,revision:current._studio?.revision||0,previous_saved:current._studioHistory?.[0]?.revision===entry.expected_revision};
      });
      console.log(JSON.stringify({action:'verified',verified}));
    }
  }
} catch(error) { console.error(error.message || 'No se pudo completar la revisión de prompts.');process.exitCode=1; }
finally { clearTimeout(timer);await deleteApp(app); }
