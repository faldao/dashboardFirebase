import assert from 'node:assert/strict';
import { createAgentStore } from '../lib/studio/agents-store.mjs';

export const KEY = Buffer.alloc(32, 29);
export const OWNER = 'owner-one';
export const PHONE = '123456789012345';
export const WORKSPACE = {
  entryFlowId: 'welcome', flows: [{ id: 'welcome', name: 'Bienvenida', startStepId: 'say-hi', steps: [
    { id: 'say-hi', type: 'whatsapp', name: 'Saludo', message: 'Hola desde el agente', waitForReply: true, inputs: [], outputs: [], conditions: [], defaultNextStepId: '' },
  ] }], genericApis: [], prompts: [{ id: 'PROMPT_ONE', texto: { contenido: 'Texto original {{nombre}}\n  Espacios intactos.' }, _studioHistory: [{ revision: 1, value: 'Anterior' }] }],
  customMetadata: { keep: true },
};

export function fixture(options = {}) {
  const records = new Map(), commits = [], reads = [];
  const copy = value => value === undefined ? undefined : structuredClone(value);
  const snapshot = (name, data = records) => ({ id: name.split('/').at(-1), exists: data.has(name), data: () => copy(data.get(name)) });
  function reference(name) { return { id: name.split('/').at(-1), path: name, get: async () => { reads.push(name); return snapshot(name); }, collection: child => collection(`${name}/${child}`) }; }
  function collection(name) {
    const query = (conditions = [], bound = Infinity) => ({
      where(field, op, value) { assert.equal(op, '=='); return query([...conditions, [field, value]], bound); },
      limit(value) { return query(conditions, value); },
      async get() { reads.push(name); return { docs: [...records].filter(([path, row]) => path.startsWith(name + '/') && !path.slice(name.length + 1).includes('/') && conditions.every(([key, value]) => row[key] === value)).slice(0, bound).map(([path]) => snapshot(path)) }; },
    });
    return { ...query(), doc: id => reference(`${name}/${id}`) };
  }
  let queue = Promise.resolve(), time = 1795740000000;
  const database = { collection, async runTransaction(callback) {
    const previous = queue; let finish; queue = new Promise(resolve => { finish = resolve; }); await previous;
    try {
      const before = new Map([...records].map(([key, value]) => [key, copy(value)])), writes = [];
      const transaction = {
        async get(ref) { assert.equal(writes.length, 0, 'Firestore transactions must read before writing'); reads.push(ref.path); return snapshot(ref.path, before); },
        create(ref, value) { writes.push({ method: 'create', path: ref.path, value: copy(value) }); },
        set(ref, value) { writes.push({ method: 'set', path: ref.path, value: copy(value) }); },
        delete(ref) { writes.push({ method: 'delete', path: ref.path }); },
      };
      const result = await callback(transaction);
      for (const write of writes) if (write.method === 'create' && before.has(write.path)) throw Object.assign(new Error('Already exists'), { code: 6 });
      for (const write of writes) { if (write.method === 'delete') records.delete(write.path); else records.set(write.path, write.value); }
      if (writes.length) commits.push(copy(writes));
      return result;
    } finally { finish(); }
  } };
  let legacyReads = 0;
  const store = createAgentStore(database, KEY, { now: () => time++, allowedOrigins: new Set(['https://api.example.com']),
    loadLegacyPrompts: async () => { legacyReads++; return copy(options.prompts || WORKSPACE.prompts); }, ...options });
  return { database, store, records, commits, reads, get legacyReads() { return legacyReads; } };
}
export const input = (name = 'Agente A', whatsapp = { phoneNumberId: PHONE, displayPhoneNumber: '+54 000 0000' }) => ({ name, description: 'Descripción del agente', whatsapp, workspace: structuredClone(WORKSPACE) });
