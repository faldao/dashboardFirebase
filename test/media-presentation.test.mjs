import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildSync } from 'esbuild';
import { publicReservationGallery, reservationPhotoUrl } from '../lib/studio/reservation-media-data.mjs';
import { reservationAttachments } from '../lib/studio/reservation-media.mjs';

const original = 'https://a0.muscache.com/im/pictures/original.jpg', thumbnail = 'https://firebasestorage.googleapis.com/v0/b/chatbot-viproomer.firebasestorage.app/o/thumb.jpg?alt=media&token=fixture', gallery = thumbnail.replace('thumb.jpg', 'gallery.jpg');
const photo = { url: original, tag: 'Cocina', media: { schemaVersion: 1, status: 'ready', contentHash: 'a'.repeat(64), owner: 'DO-NOT-EXPOSE', storagePath: 'DO-NOT-EXPOSE', thumbnail: { url: thumbnail, mime: 'image/jpeg', width: 800, height: 400, bytes: 1000 }, gallery: { url: gallery, mime: 'image/jpeg', width: 1600, height: 800, bytes: 2000 } } };
const compiled = buildSync({ entryPoints: [new URL('../src/studio/ReservationAttachments.jsx', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/u, '$1')], bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic', external: ['react', 'react/*'], loader: { '.css': 'empty' }, logLevel: 'silent' });
const loaded = { exports: {} }; new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(createRequire(import.meta.url), loaded, loaded.exports);
const Attachment = loaded.exports.default;

test('galería es idempotente, conserva orden/original, elimina metadata privada y selecciona1600 paraWhatsApp', () => {
  const once = publicReservationGallery([photo, photo, { url: original + '?other', tag: 'Otra' }]);
  assert.equal(once.length, 2); assert.equal(once[0].url, gallery); assert.equal(once[0].originalUrl, original); assert.equal(once[0].alt, 'Cocina');
  assert.deepEqual(publicReservationGallery(once), once); assert.equal(reservationPhotoUrl(once[0], 'thumbnail'), thumbnail);
  assert.doesNotMatch(JSON.stringify(once), /DO-NOT-EXPOSE|storagePath|owner/u);
  const state = { stage: 'properties', properties: [{ id: '100', nombre: 'Propiedad', galeria: [photo] }], data: {}, mediaView: null };
  const attachment = reservationAttachments(state)[0]; assert.equal(attachment.items[0].images[0].url, gallery);
});

test('pending/failed/incomplete nunca fingen variantes ni reviven una galería vacía', () => {
  for (const status of ['pending', 'processing', 'failed']) { const safe = publicReservationGallery([{ ...photo, media: { ...photo.media, status } }])[0]; assert.equal(safe.url, original); assert.equal(safe.media, undefined); }
  const unsafe = { ...photo, media: { ...photo.media, gallery: { ...photo.media.gallery, url: 'https://127.0.0.1/private.jpg' } } };
  assert.equal(publicReservationGallery([unsafe])[0].url, original); assert.deepEqual(publicReservationGallery([], thumbnail), []);
});

test('renderer real usa800 en tarjetas y1600 en galería con proporciónsinrecorte/lazy', () => {
  const cards = { type: 'carousel', version: 1, entityType: 'property', total: 1, items: [{ id: '100', title: 'Propiedad', images: [photo], actions: [] }] };
  const card = renderToStaticMarkup(createElement(Attachment, { attachments: [cards] }));
  const full = renderToStaticMarkup(createElement(Attachment, { attachments: [{ type: 'gallery', entityType: 'property', id: '100', title: 'Propiedad', images: [photo] }] }));
  assert.match(card, /thumb\.jpg/u); assert.doesNotMatch(card, /src="[^"]*gallery\.jpg/u); assert.match(full, /gallery\.jpg/u);
  assert.match(card, /object-fit:contain/u); assert.match(card, /loading="lazy"/u);
});
