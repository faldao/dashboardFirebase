import assert from 'node:assert/strict';

const copy = value => value == null ? value : structuredClone(value);
const merge = (previous, next) => {
  const result = { ...previous };
  for (const [key, value] of Object.entries(next)) result[key] = value && typeof value === 'object' && !Array.isArray(value) ? merge(previous?.[key] || {}, value) : copy(value);
  return result;
};

// Real store logic runs against transaction/query semantics: commits are atomic,
// concurrent transactions serialize, and Firestore's read-before-write rule holds.
export function fakeFirestore() {
  const documents = new Map();
  let queue = Promise.resolve();
  const snapshot = path => ({ id: path.split('/').at(-1), exists: documents.has(path), data: () => copy(documents.get(path)) });
  const reference = path => ({ path, id: path.split('/').at(-1), get: async () => snapshot(path), collection: name => collection(`${path}/${name}`) });
  const collection = (path, options = {}) => ({
    doc: id => reference(`${path}/${id}`),
    orderBy: (field, direction = 'asc') => collection(path, { ...options, field, direction }),
    startAfter: after => collection(path, { ...options, after }),
    limit: limit => collection(path, { ...options, limit }),
    async get() {
      const direction = options.direction === 'desc' ? -1 : 1;
      const compare = (a, b) => {
        const left = a.data()?.[options.field], right = b.data()?.[options.field];
        return direction * (left < right ? -1 : left > right ? 1 : a.id.localeCompare(b.id));
      };
      let docs = [...documents.keys()].filter(key => key.startsWith(`${path}/`) && key.slice(path.length + 1).indexOf('/') === -1).map(snapshot).sort(compare);
      if (options.after) docs = docs.filter(doc => compare(doc, options.after) > 0);
      return { docs: docs.slice(0, options.limit || Infinity) };
    },
  });
  return {
    documents,
    collection,
    async runTransaction(callback) {
      const work = queue.then(async () => {
        const writes = [];
        const result = await callback({
          async get(ref) { assert.equal(writes.length, 0, 'Firestore reads precede writes'); return snapshot(ref.path); },
          set(ref, value, options) { writes.push({ ref, value: copy(value), options }); },
        });
        for (const { ref, value, options } of writes) documents.set(ref.path, options?.merge ? merge(documents.get(ref.path), value) : value);
        return result;
      });
      queue = work.catch(() => {});
      return work;
    },
  };
}

