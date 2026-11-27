import test from 'node:test';
import assert from 'node:assert/strict';
import {publicReservationOption, reservationOptionBlock, localizeReservationSpanish} from '../lib/studio/new-reservation-presentation.mjs';

test('public options retain factual descriptions and known characteristics while dropping backend credentials and unknown nested fields', () => {
  const raw = { id: '103', nombre: 'Unidad 103', product_id: 12, roomTypeId: 'room:1', totalRate: '1234 USD', capacidad: 4,
    descripcion_corta: '<p>Dos ambientes &amp; balcón.</p>', descripcion: '<script>private-code()</script><p>Vista al lago.</p>',
    caracteristicas: { Ambientes: 2, Piso: 3, Vista: 'al lago', Capacidad: '4', api_key: 'SECRET', token: 'SECRET', secreto: { value: 'SECRET' }, WiFi: true },
    api_key: 'SECRET', chatbot_rate: 'SECRET', guest_email: 'secret@example.com', galeria: [{ token: 'SECRET' }] };
  const before = structuredClone(raw), option = publicReservationOption(raw, true);
  assert.equal(option.descripcion_corta, 'Dos ambientes & balcón.');assert.equal(option.descripcion, 'Vista al lago.');
  assert.equal(option.product_id, '12');assert.equal(option.roomTypeId, 'room:1');assert.equal(option.totalRate, '1234 USD');
  assert.deepEqual(option.caracteristicas, { Ambientes: 2, Piso: 3, Vista: 'al lago', Capacidad: '4', WiFi: true });
  assert.doesNotMatch(JSON.stringify(option), /SECRET|secret@example|script|private-code|api_key|chatbot_rate/u);assert.deepEqual(raw, before);
});

test('numbered property descriptions prefer the configured short text and never invent a property tariff', () => {
  const block = reservationOptionBlock({ id: 'p1', nombre: 'Lago', descripcion_corta: 'Complejo junto al lago.', descripcion_breve: 'Otro texto.', descripcion: 'Descripción larga.', totalRate: '240 USD', capacidad: 4 }, 1);
  assert.equal(block, '2. Lago\nComplejo junto al lago.');assert.doesNotMatch(block, /Tarifa/u);
  assert.match(reservationOptionBlock({ id: 'p1', nombre: 'Lago', descripcion_breve: 'Complejo en Centro.' }, 0), /Complejo en Centro\./u);
});

test('unit rows format the actual backend USD rates below their factual description', () => {
  assert.equal(reservationOptionBlock({ id: '103', nombre: 'Unidad 103', descripcion: 'Dos ambientes.', totalRate: '1234 USD' }, 0, true), '1. Unidad 103\nDos ambientes.\nTarifa: USD 1.234 más impuestos');
  for (const rate of [240, '240 USD', 'USD 240', '240']) assert.match(reservationOptionBlock({ id: '1', nombre: 'Azul', totalRate: rate }, 0, true), /Tarifa: USD 240 más impuestos$/u);
  for (const rate of ['1.250,50 USD', 'USD 1,250.50', 1250.5]) assert.match(reservationOptionBlock({ id: '1', nombre: 'Azul', totalRate: rate }, 0, true), /Tarifa: USD 1\.250,50 más impuestos$/u);
});

test('Consultar, missing, zero, negative and unsupported currency rates never become invented USD amounts', () => {
  for (const rate of ['Consultar', undefined, null, 0, -50, Infinity, '0 USD', '240 EUR', '$ 240', 'USD 240 por noche', '1.2.3 USD']) {
    const block = reservationOptionBlock({ id: '1', nombre: 'Azul', totalRate: rate }, 0, true);
    assert.match(block, /Tarifa: a consultar\.$/u);assert.doesNotMatch(block, /USD|más impuestos/u);
  }
});

test('description fallback summarizes only supplied rooms, floor, view and maximum capacity', () => {
  const block = reservationOptionBlock({ id: '1', nombre: 'Azul', capacidad: 4, caracteristicas: { Ambientes: 2, Piso: 0, Vista: 'al bosque' }, totalRate: 'Consultar' }, 0, true);
  assert.equal(block, '1. Azul\n2 ambientes · Piso 0 · Vista: al bosque · Hasta 4 personas\nTarifa: a consultar.');
  assert.match(reservationOptionBlock({ id: '1', nombre: 'Azul', caracteristicas: [{ label: 'Ambientes', value: 1 }, { nombre: 'Vista', valor: 'al jardín' }, { label: 'Capacidad', value: '2' }, { label: 'Piso', value: 8, activo: false }] }, 0), /1 ambiente · Vista: al jardín · Hasta 2 personas/u);
  assert.equal(reservationOptionBlock({ id: 'p1', nombre: 'Lago' }, 0), '1. Lago\nSin descripción disponible.');
});

test('invalid options and oversized descriptions stay bounded without leaking HTML or control characters', () => {
  for (const value of [null, [], {}, { id: '../secrets', nombre: 'Lago' }, { id: '1', nombre: '' }]) assert.equal(publicReservationOption(value), null);
  const row = reservationOptionBlock({ id: '1', nombre: '<b>Azul</b>\u0000', descripcion: 'Una descripción factual extensa '.repeat(1000), totalRate: '240 USD' }, 0, true);
  assert.ok(row.length < 550);assert.match(row, /^1\. Azul\n/u);assert.doesNotMatch(row, /<[^>]+>|\u0000/u);assert.match(row, /…\nTarifa/u);
  assert.equal(publicReservationOption({ id: '1', nombre: 'Azul', descripcion: `<script>${'private-code();'.repeat(2000)}` }).descripcion, undefined);
});

test('Spanish presentation uses Argentine voseo, preserving case and third-person narration', () => {
  assert.equal(localizeReservationSpanish('¿Puedes elegir? ¿Quieres ver otra? Tú prefieres esta. Tienes dos opciones y necesitas decidir.'), '¿Podés elegir? ¿Querés ver otra? Vos preferís esta. Tenés dos opciones y necesitás decidir.');
  assert.equal(localizeReservationSpanish('Elige una unidad. Por favor, confirma las fechas.\nRevisa el resumen. El sistema confirma disponibilidad y la persona revisa el correo.'), 'Elegí una unidad. Por favor, confirmá las fechas.\nRevisá el resumen. El sistema confirma disponibilidad y la persona revisa el correo.');
  assert.equal(localizeReservationSpanish('PUEDES seguir conmigo; está listo para ti y puedo hablar contigo.'), 'PODÉS seguir conmigo; está listo para vos y puedo hablar con vos.');
  assert.equal(localizeReservationSpanish('Tus reservas y consultas siguen visibles.'), 'Tus reservas y consultas siguen visibles.');
});

test('dialect adjustment protects URLs, emails, IDs, code, labeled names and caller supplied property names', () => {
  const text = '¿Quieres visitar Hotel Puedes? https://ejemplo.com/quieres?puedes=1 puedes@example.com hotel-puedes `Puedes`\nNombre: Puedes Pérez\nPropiedad: Quieres Lago\nPuedes elegir /cambiar fechas.';
  const expected = '¿Querés visitar Hotel Puedes? https://ejemplo.com/quieres?puedes=1 puedes@example.com hotel-puedes `Puedes`\nNombre: Puedes Pérez\nPropiedad: Quieres Lago\nPodés elegir /cambiar fechas.';
  assert.equal(localizeReservationSpanish(text, 'es', { protectedTerms: ['Hotel Puedes'] }), expected);
  assert.equal(localizeReservationSpanish('Prefieres ¿Quieres ver otra?', 'es-AR', ['Prefieres']), 'Prefieres ¿Querés ver otra?');
  assert.equal(localizeReservationSpanish('Puedes visitar https://example.com/puedes y unidad NR-0.', 'es', ['NR', '0']), 'Podés visitar https://example.com/puedes y unidad NR-0.');
  assert.equal(localizeReservationSpanish('¿Quieres otra?', 'en'), '¿Quieres otra?');assert.equal(localizeReservationSpanish('¿Quieres otra?', 'pt'), '¿Quieres otra?');
});
