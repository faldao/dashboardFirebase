import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {transform} from 'esbuild';

const require=createRequire(import.meta.url);
const source=await fs.readFile(new URL('../src/studio/ConversationHandoff.jsx',import.meta.url),'utf8');
const compiled=await transform(source,{loader:'jsx',jsx:'transform',format:'esm'});
const executable=compiled.code.replace('from "react"',`from ${JSON.stringify(pathToFileURL(require.resolve('react')).href)}`);
const {default:ConversationHandoff,ConversationHandoffBadge}=await import('data:text/javascript;base64,'+Buffer.from(executable).toString('base64'));
const handoff={id:'a'.repeat(64),reason:'guest_requested',status:'pending',requestedAt:Date.parse('2026-11-24T01:00:00Z'),summary:'El huésped pidió hablar con una persona.\nTiene una consulta pendiente.',notificationStatus:'pending_configuration',propertyLabels:['Alojamiento de prueba']};
const render=(value=handoff,props={})=>renderToStaticMarkup(React.createElement(ConversationHandoff,{handoff:value,...props}));

test('el operador ve motivo, estado real, fecha, propiedad y resumen sin destinatarios técnicos',()=>{
  const html=render({...handoff,recipient:'secret_recipient',hostPhone:'secret_phone',token:'secret_token'});
  assert.match(html,/Solicitó atención de una persona/u);assert.match(html,/Pendiente/u);assert.match(html,/2026-11-24T01:00:00.000Z/u);assert.match(html,/Alojamiento de prueba/u);assert.match(html,/El huésped pidió hablar/u);assert.match(html,/aviso está pendiente de envío/u);
  assert.doesNotMatch(html,/secret_recipient|secret_phone|secret_token|Entregado|Leído/u);
});

test('aceptación de WhatsApp no se presenta como entrega ni como respuesta del anfitrión',()=>{
  const html=render({...handoff,notificationStatus:'sent'});assert.match(html,/WhatsApp aceptó el aviso/u);assert.doesNotMatch(html,/Entregado|Leído|el anfitrión recibió|el anfitrión respondió/u);
  const uncertain=render({...handoff,notificationStatus:'uncertain'});assert.match(uncertain,/No se pudo confirmar el envío/u);assert.doesNotMatch(uncertain,/WhatsApp aceptó|Entregado|Leído/u);
  assert.match(render({...handoff,notificationStatus:'rejected'}),/El aviso no se envió/u);
});

test('las simulaciones nunca ofrecen resolver una atención aunque reciban un callback',()=>{
  const html=render(handoff,{readOnly:true,onResolve:()=>{throw new Error('must not run');}});assert.match(html,/Solo lectura/u);assert.doesNotMatch(html,/<button|Marcar como resuelta/u);
});

test('resolver exige callback, se deshabilita durante operaciones y desaparece al quedar resuelta',()=>{
  assert.doesNotMatch(render(),/<button/u);
  assert.match(render(handoff,{onResolve:()=>{}}),/Marcar como resuelta/u);
  assert.match(render(handoff,{onResolve:()=>{},disabled:true}),/button[^>]+disabled/u);
  const busy=render(handoff,{onResolve:()=>{},busy:true});assert.match(busy,/Actualizando…/u);assert.match(busy,/button[^>]+disabled/u);
  const resolved=render({...handoff,status:'resolved'},{onResolve:()=>{}});assert.match(resolved,/Resuelta/u);assert.doesNotMatch(resolved,/<button/u);
});

test('el resumen y las etiquetas se escapan como texto y los estados desconocidos no inventan resultados',()=>{
  const html=render({...handoff,summary:'<script>secret()</script>',propertyLabels:['<img src=x onerror=secret()>'],reason:'__proto__',status:'toString',notificationStatus:'constructor'});
  assert.match(html,/&lt;script&gt;/u);assert.doesNotMatch(html,/<script|<img/u);assert.match(html,/Estado por actualizar/u);assert.match(html,/estado del aviso está por actualizar/u);assert.doesNotMatch(html,/WhatsApp aceptó|Resuelta/u);
});

test('sin derivación válida no se fabrican tarjeta ni insignia; sin resumen o fecha no se muestran datos falsos',()=>{
  for(const invalid of[null,{},[],{...handoff,id:'invalid'}]){assert.equal(render(invalid),'');assert.equal(renderToStaticMarkup(React.createElement(ConversationHandoffBadge,{handoff:invalid})),'');}
  const partial=render({...handoff,requestedAt:null,summary:null});assert.match(partial,/Todavía no hay un resumen disponible/u);assert.doesNotMatch(partial,/<time|1970|Invalid Date/u);
});

test('la lista distingue atención pendiente, en curso y resuelta con las mismas etiquetas del detalle',()=>{
  for(const [status,label]of[['pending','Atención pendiente'],['in_progress','En atención'],['resolved','Atención resuelta']]){
    const html=renderToStaticMarkup(React.createElement(ConversationHandoffBadge,{handoff:{...handoff,status}}));assert.match(html,new RegExp(label,'u'));
  }
});

test('las respuestas del anfitrión quedan en la tarjeta con su alcance y estado de atención, sin fingir mensajes del chat',()=>{
  const html=render({...handoff,replies:[{id:'b'.repeat(64),text:'La cuna está disponible para Casa 2.',receivedAt:Date.parse('2026-11-24T01:10:00Z'),propertyLabel:'Alojamiento de prueba',unitLabels:['Casa 2'],guestStatus:'pending_manual',hostPhone:'secret_host_phone',recipient:'secret_recipient'}]});
  assert.match(html,/Respuestas del anfitrión/u);assert.match(html,/Casa 2/u);assert.match(html,/La cuna está disponible/u);assert.match(html,/Pendiente de atención manual/u);assert.match(html,/2026-11-24T01:10:00.000Z/u);
  assert.doesNotMatch(html,/secret_host_phone|secret_recipient|conversations-message|WhatsApp aceptó el aviso al huésped|Entregado|Leído/u);
  assert.ok(html.indexOf('Respuestas del anfitrión')<html.indexOf('Ver resumen de la conversación'));
});

test('el estado del aviso al huésped es explícito y sólo se muestran las últimas cinco respuestas válidas como texto seguro',()=>{
  const replies=Array.from({length:7},(_,index)=>({id:(index+1).toString(16).repeat(64),text:`Respuesta ${index}`,guestStatus:'pending_manual'}));
  replies[5].guestStatus='sent';replies[6].guestStatus='uncertain';replies[6].text='<script>unsafe()</script>';
  const html=render({...handoff,replies:[...replies,{id:'invalid',text:'No debe aparecer'}]});
  assert.doesNotMatch(html,/Respuesta 0|Respuesta 1|No debe aparecer|<script|Entregado|Leído|1970/u);assert.match(html,/Respuesta 2/u);assert.match(html,/WhatsApp aceptó el aviso al huésped/u);assert.match(html,/No se confirmó el envío al huésped/u);assert.match(html,/&lt;script&gt;/u);
  assert.equal((html.match(/class="conversation-handoff-reply-text"/gu)||[]).length,5);
});
