import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const bridge = `searchNotice_${globalThis.crypto.randomUUID()}`;
const react = 'data:text/javascript;base64,' + Buffer.from(['useState', 'useEffect'].map(name =>
  `export const ${name} = (...args) => globalThis[${JSON.stringify(bridge)}].${name}(...args);`).join('\n')).toString('base64');
const source = (await fs.readFile(new URL('../src/studio/useReservationSearchNotice.js', import.meta.url), 'utf8'))
  .replace("from 'react'", `from ${JSON.stringify(react)}`)
  .replace(/\b(setTimeout|clearTimeout)\(/gu, (_match, name) => `globalThis[${JSON.stringify(bridge)}].${name}(`);
const { useReservationSearchNotice } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

function harness() {
  let state = null, dependencies, cleanup, now = 0, serial = 0;
  const timers = new Map();
  const hooks = {
    useState: () => [state, value => { state = value; }],
    useEffect(effect, next) {
      if (dependencies && dependencies.every((value, index) => value === next[index])) return;
      cleanup?.(); dependencies = next; cleanup = effect();
    },
    setTimeout(callback, delay) { const id = ++serial; timers.set(id, { callback, at: now + delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  return {
    render(active, requestKey) { globalThis[bridge] = hooks; return useReservationSearchNotice({ active, requestKey }); },
    tick(ms) { now += ms; for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.callback(); } },
    unmount() { cleanup?.(); },
    get timerCount() { return timers.size; },
  };
}

test('una búsqueda rápida no muestra aviso y una lenta lo muestra sin generar otra solicitud', () => {
  const app = harness();
  assert.equal(app.render(true, 'search-A'), ''); app.tick(3999);
  assert.equal(app.render(true, 'search-A'), ''); app.tick(1);
  assert.match(app.render(true, 'search-A'), /sigo buscando tu reserva/u);
  assert.equal(app.render(false, 'search-A'), '');
  assert.equal(app.timerCount, 0);
});

test('un cambio de solicitud o sesión cancela el aviso anterior y reinicia la espera', () => {
  const app = harness(); app.render(true, 'session-A:search-1'); app.tick(3500);
  assert.equal(app.render(true, 'session-B:search-1'), ''); app.tick(500);
  assert.equal(app.render(true, 'session-B:search-1'), ''); app.tick(3500);
  assert.match(app.render(true, 'session-B:search-1'), /Dame un momento más/u);
});

test('completar, fallar o salir antes del plazo descarta el aviso pendiente', () => {
  const app = harness(); app.render(true, 'search-A'); app.tick(1000);
  assert.equal(app.render(false, 'search-A'), ''); app.tick(5000);
  assert.equal(app.render(false, 'search-A'), '');
  app.render(true, 'search-B'); assert.equal(app.timerCount, 1);
  app.unmount(); assert.equal(app.timerCount, 0);
});
