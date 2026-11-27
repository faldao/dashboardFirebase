import test from 'node:test';
import assert from 'node:assert/strict';
import { proposedRules, validatePlan, testCases, transport, PROJECT, RELEASE, POLICY, COLLECTION, sha } from '../tools/protect-guest-manual-documents.mjs';

const original = `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    // Existing application policy is preserved.
    match /{collection}/{document=**} {
      allow read, write: if request.auth != null
        && collection != 'guest_knowledge_entries'
        && collection != 'guest_knowledge_versions'
        && collection != 'guest_knowledge_queries'
        && collection != 'guest_knowledge_hosts'
        && collection != 'guest_knowledge_correlations'
        && collection != 'guest_knowledge_replies'
        && collection != 'guest_knowledge_events'
        && collection != 'guest_knowledge_test_entries'
        && collection != 'guest_knowledge_test_versions'
        && collection != 'guest_knowledge_test_queries'
        && collection != 'guest_knowledge_test_hosts'
        && collection != 'guest_knowledge_test_correlations'
        && collection != 'guest_knowledge_test_replies'
        && collection != 'guest_knowledge_test_events';
    }
  }
}
`;
const plan = () => ({ policy: POLICY, project: PROJECT, collection: COLLECTION, release: RELEASE, source_file: 'firestore.rules',
  baseline: { ruleset_name: `projects/${PROJECT}/rulesets/fixture`, release: { name: RELEASE, rulesetName: `projects/${PROJECT}/rulesets/fixture`, updateTime: '2026-11-19T00:00:00Z' } },
  original, proposed: proposedRules(original), original_sha256: sha(original), proposed_sha256: sha(proposedRules(original)),
});

test('la regla agrega sólo la colección privada y conserva exactamente el resto del archivo y su formato', () => {
  for (const source of [original, original.replace(/\n/g, '\r\n')]) {
    const proposed = proposedRules(source), eol = source.includes('\r\n') ? '\r\n' : '\n';
    assert.equal(proposed.replace(`'guest_knowledge_test_events'${eol}        && collection != 'guest_manual_documents';`, "'guest_knowledge_test_events';"), source);
    assert.equal([...proposed.matchAll(/collection != /g)].length, 15);
    assert.ok(proposed.includes('// Existing application policy is preserved.'));
  }
});

test('otra estructura, exclusiones alteradas, permiso adicional o protección ya presente fallan cerrados', () => {
  for (const source of [original.replace('guest_knowledge_queries', 'different_collection'), original.replace('allow read, write:', 'allow read:'), original + '\nallow read: if true;', proposedRules(original)]) {
    assert.throws(() => proposedRules(source));
  }
});

test('un plan no puede cambiar otra colección ni otro permiso aunque se actualice el hash del contenido alterado', () => {
  assert.equal(validatePlan(plan()).collection, COLLECTION);
  const tampered = plan();
  tampered.proposed = tampered.proposed.replace("collection != 'guest_knowledge_entries'", "collection != 'different_entries'");
  tampered.proposed_sha256 = sha(tampered.proposed);
  assert.throws(() => validatePlan(tampered));
  for (const field of ['project', 'collection', 'release']) {
    const wrong = plan(); wrong[field] += '-other'; assert.throws(() => validatePlan(wrong));
  }
});

test('la matriz distingue usuarios anónimos autenticados y cambia únicamente el permiso de los documentos de manuales', () => {
  const time = '2026-11-19T00:00:00.000Z', before = testCases({ proposed: false, time }), after = testCases({ proposed: true, time });
  assert.equal(before.length, 57); assert.equal(after.length, 57);
  const changed = [];
  for (let i = 0; i < before.length; i++) {
    assert.deepEqual(before[i].request, after[i].request);
    if (before[i].expectation !== after[i].expectation) changed.push(after[i]);
    if (!after[i].request.auth) assert.equal(after[i].expectation, 'DENY');
    if (after[i].request.path.includes('/guest_knowledge')) assert.equal(after[i].expectation, 'DENY');
  }
  assert.equal(changed.length, 4, 'dos rutas de manual × dos proveedores autenticados');
  assert.ok(changed.every(c => c.request.path.includes('/guest_manual_documents/') && c.expectation === 'DENY'));
  assert.ok(changed.some(c => c.request.auth.token.firebase.sign_in_provider === 'anonymous'));
});

test('el transporte no permite otros proyectos ni borrados y no revela respuestas privadas de error', async () => {
  let calls = 0;
  const request = transport('private-fixture-never-output', async () => { calls++; return new Response(JSON.stringify({ error: { status: 'PERMISSION_DENIED', message: 'private-body-never-output' } }), { status: 403 }); });
  await assert.rejects(request('projects/other-project/releases/cloud.firestore'));
  await assert.rejects(request(RELEASE, 'DELETE'));
  assert.equal(calls, 0);
  await assert.rejects(request(RELEASE), error => {
    assert.equal(error.httpStatus, 403);
    assert.doesNotMatch(error.publicMessage, /private-body|private-fixture/);
    return true;
  });
  assert.equal(calls, 1);
});
