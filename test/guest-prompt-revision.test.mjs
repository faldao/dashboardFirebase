import assert from 'node:assert/strict';
import test from 'node:test';
import { buildReviewedPrompt, REVIEW_POLICY, REVIEW_PROMPT_IDS } from '../tools/guest-prompt-revision-content.mjs';
import { nextResource } from '../lib/studio/model.mjs';
const complete = Object.fromEntries(['rol_principal','contexto','historial','formato','directrices_calidad','reglas_salida','manejo_excepciones'].map(key=>[key,{activo:true,titulo:key,contenido:`Contenido revisado ${key}`} ]));
const options={identificationDefault:{...complete,tipo_prompt:'extractor',version:3},assistanceDefaults:Object.fromEntries(REVIEW_PROMPT_IDS.filter(id=>!['HANDLER0_CONVERSACIONAL','RESERVATION_IDENTIFICATION'].includes(id)).map(id=>[id,{...complete,version:3}]))};
const before={id:'RESERVATION_IDENTIFICATION_CONVERSATIONAL',descripcion:'Descripción del operador',tipo_prompt:'conversacional',temperature:0.7,model:'gpt-6-luna',custom:{keep:true},_studio:{revision:2,createdAt:10,updatedAt:20},_studioHistory:[]};
test('revisión conserva ajustes y campos propios, completa bloques y sincroniza contexto/texto',()=>{
  const original=structuredClone(before);const revised=buildReviewedPrompt(before.id,before,options);
  assert.equal(revised.temperature,0.7);assert.equal(revised.model,before.model);assert.deepEqual(revised.custom,before.custom);assert.equal(revised.descripcion,before.descripcion);
  assert.equal(revised.contexto.contenido,revised.texto.contenido);assert.equal(revised._promptReview.policy,REVIEW_POLICY);assert.deepEqual(before,original);
  const saved=nextResource(revised,before,30);assert.equal(saved._studio.revision,3);assert.equal(saved._studioHistory[0].revision,2);assert.deepEqual(saved._studioHistory[0].data.custom,before.custom);
});
test('no revisa referencias H1/H2 ni registros eliminados o plantillas incompletas',()=>{
  for(const id of ['HANDLER1','HANDLER2','HANDLER2_CONVERSACIONAL']){assert.ok(!REVIEW_PROMPT_IDS.includes(id));assert.throws(()=>buildReviewedPrompt(id,{...before,id},options));}
  assert.throws(()=>buildReviewedPrompt(before.id,{...before,_studio:{deleted:true}},options));
  assert.throws(()=>buildReviewedPrompt('RESERVATION_IDENTIFICATION',{...before,id:'RESERVATION_IDENTIFICATION'},{...options,identificationDefault:{rol_principal:{contenido:'Falta completar'}}}));
});
test('primer contacto conserva texto de salida y documenta derivación, nombre corto y trato neutral',()=>{
  const result=buildReviewedPrompt('HANDLER0_CONVERSACIONAL',{...before,id:'HANDLER0_CONVERSACIONAL'},options);
  assert.match(result.reglas_salida.contenido,/únicamente el texto/);assert.match(result.formato.contenido,/Ale/);assert.match(result.formato.contenido,/neutral/);
  const existing=result.reglas_particulares.parametros.find(item=>item.nombre==='consulta_reserva_existente');assert.match(existing.regla,/No indiques que deba ir a otro canal/);
});
