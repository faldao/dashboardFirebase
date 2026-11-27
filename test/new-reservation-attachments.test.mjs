import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildSync } from 'esbuild';
import { flowSimulationMessages } from '../src/studio/useFlowSimulation.js';

const compiled = buildSync({ entryPoints: [new URL('../src/studio/ReservationAttachments.jsx', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/u, '$1')],
  bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic', external: ['react', 'react/*'], loader: { '.css': 'empty' }, logLevel: 'silent' });
const loaded = { exports: {} };
new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(createRequire(import.meta.url), loaded, loaded.exports);
const Attachments = loaded.exports.default;
const image = n => ({ url: `https://images.example.test/room-${n}.jpg`, alt: `Foto ${n}` });
const action = (type, id = '103') => ({ type, entityType: 'unit', parentId: '100', id, collectionId: 'c0123456789abcdef', label: `${type} Studio ${id}` });
const item = n => ({ id: String(n), title: `Studio ${n}`, description: 'Cocina equipada.', location: 'Centro · Bariloche',
  features: { Ambientes: 1, Piso: 3, Vista: 'Lago' }, priceText: 'Tarifa: USD 100 más impuestos', images: [image(n), image(n + 30)],
  actions: [action('select', String(n)), action('gallery', String(n))] });
const carousel = overrides => ({ type: 'carousel', version: 1, entityType: 'unit', collectionId: 'c0123456789abcdef',
  page: 0, pageSize: 10, total: 1, items: [item(103)], actions: [], ...overrides });
const render = (attachments, disabled = false) => renderToStaticMarkup(createElement(Attachments, { attachments, disabled, onAction() {} }));

test('carousel keeps at most ten cards, current group range, details and tariff below characteristics', () => {
  const html = render([carousel({ page: 1, total: 21, items: Array.from({ length: 11 }, (_, i) => item(i + 11)),
    actions: [{ type: 'page', entityType: 'unit', collectionId: 'c0123456789abcdef', page: 2, label: 'Ver más opciones' }] })]);
  assert.equal((html.match(/role="listitem"/gu) || []).length, 10);
  assert.match(html, /11–20 de 21/u);
  assert.match(html, /Centro · Bariloche/u);
  assert.match(html, /Cocina equipada/u);
  assert.ok(html.indexOf('Vista') < html.indexOf('Tarifa: USD 100 más impuestos'));
  assert.doesNotMatch(html, /Studio 21/u);
  assert.match(html, /data-reservation-action="page"/u);
  assert.match(html, /referrerPolicy="no-referrer"/iu);
});

test('historical cards disable flow actions while photo navigation stays available', () => {
  const html = render([carousel()], true);
  const buttons = html.match(/<button\b[\s\S]*?<\/button>/gu);
  const flowActions = buttons.filter(button => button.includes('data-reservation-action='));
  assert.equal(flowActions.length, 2);
  assert.ok(flowActions.every(button => button.includes('disabled=""')));
  const nextPhoto = buttons.find(button => button.includes('Foto siguiente de Studio 103'));
  assert.ok(nextPhoto);
  assert.ok(!nextPhoto.includes('disabled=""'));
});

test('gallery renders every public photograph in original order without a ten-image cap', () => {
  const html = render([{ type: 'gallery', entityType: 'unit', id: '103', title: 'Studio 103', images: Array.from({ length: 18 }, (_, i) => image(i + 1)) }]);
  assert.equal((html.match(/<img\b/gu) || []).length, 18);
  for (let i = 1; i < 18; i++) assert.ok(html.indexOf(`/room-${i}.jpg`) < html.indexOf(`/room-${i + 1}.jpg`));
  assert.equal((html.match(/loading="lazy"/gu) || []).length, 18);
  assert.match(html, /Foto 18 de 18/u);
});

test('gallery exposes entity selection and return-to-options actions only while active', () => {
  const gallery = { type: 'gallery', entityType: 'unit', id: '103', title: 'Studio 103', images: [image(1)],
    actions: [action('select'), { type: 'page', entityType: 'unit', collectionId: 'c0123456789abcdef', page: 0, label: 'Volver a opciones' }] };
  const active = render([gallery]);
  assert.match(active, /data-reservation-action="select"/u);
  assert.match(active, /Volver a opciones/u);
  const historic = render([gallery], true);
  const buttons = historic.match(/<button\b[\s\S]*?<\/button>/gu);
  assert.equal(buttons.length, 2);
  assert.ok(buttons.every(button => button.includes('disabled=""')));
});

test('property photo provenance remains visible in both the card and full gallery without inferring a source', () => {
  const caption = 'Fotos de Studio Junior 4, dentro de Urbana 460.';
  const card = carousel({ entityType: 'property', items: [{ ...item(101), title: 'Urbana 460', imageCaption: caption }] });
  const html = render([card, { type: 'gallery', entityType: 'property', id: '101', title: 'Urbana 460', imageCaption: caption, images: [image(1)] }]);
  assert.equal(html.split(caption).length - 1, 2);
  assert.equal((html.match(/class="reservation-image-caption"/gu) || []).length, 2);
  assert.doesNotMatch(render([carousel()]), /reservation-image-caption/u);
});

test('unsafe and missing image URLs use an entity-labelled fallback and untrusted labels stay plain text', () => {
  const html = render([carousel({ items: [{ ...item(103), title: '<script>Studio</script>', images: [
    { url: 'javascript:alert(1)' }, { url: 'https://user:secret@images.example.test/private.jpg' }, { url: 'https://127.0.0.1/private.jpg' },
  ] }] })]);
  assert.doesNotMatch(html, /<img\b|<script>|javascript:|user:secret|127\.0\.0\.1/u);
  assert.match(html, /Foto no disponible/u);
  assert.match(html, /&lt;script&gt;Studio&lt;\/script&gt;/u);
});

test('visible media text replaces only the UI message and keeps historical attachment snapshots', () => {
  const attachment = carousel({ replaceText: true, text: 'Departamentos disponibles · 1–1 de 1.' });
  const entry = { flowId: 'f', stepId: 's', visitIndex: 0, message: 'Texto íntegro para el historial conversacional.', attachments: [attachment] };
  const [message] = flowSimulationMessages([entry]);
  assert.equal(message.text, attachment.text);
  assert.deepEqual(message.attachments, [attachment]);
  assert.equal(entry.message, 'Texto íntegro para el historial conversacional.');
  assert.equal(flowSimulationMessages([{ ...entry, attachments: [{ ...attachment, replaceText: false }] }])[0].text, entry.message);
  assert.equal(flowSimulationMessages([{ ...entry, message: '' }]).length, 1);
});
