import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { buildSync } from 'esbuild';
import { developmentUiFixture } from './helpers/development-ui-fixture.mjs';

const compiled = buildSync({ entryPoints: [fileURLToPath(new URL('../src/studio/DevelopmentPage.jsx', import.meta.url))], bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic', external: ['react', 'react/*', 'react-router-dom', 'lucide-react', './AgentWorkspace', './HttpBackend', './operator-auth.js', './DevelopmentCodeEditor'], loader: { '.css': 'empty' }, logLevel: 'silent' });
const loaded = { exports: {} };
const require = createRequire(import.meta.url);
const presentationRequire = name => name === './AgentWorkspace' ? { useAgentOperatorSession: () => ({}) } : name === './HttpBackend' ? { useHttpBackend: () => ({ editorProps: {}, access: null }) } : name === './operator-auth.js' ? { studioOperatorAuth: () => { throw Error('Presentation must not authenticate'); } } : name === './DevelopmentCodeEditor' ? { default: () => null } : require(name);
new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(presentationRequire, loaded, loaded.exports);
const { DevelopmentWorkspaceView, DevelopmentPreviewPane, DevelopmentDiffPanel } = loaded.exports;
const noop = () => {}, actions = new Proxy({}, { get: () => noop });
const render = model => renderToStaticMarkup(createElement(StaticRouter, { location: '/desarrollo' }, createElement(DevelopmentWorkspaceView, { model, actions })));
const button = (html, text) => (html.match(/<button\b[\s\S]*?<\/button>/gu) || []).find(value => value.includes(text));

test('workspace keeps task navigation, chat and preview permanent with four secondary tabs', () => {
  const html = render(developmentUiFixture());
  assert.match(html, /aria-label="Tareas de desarrollo"/u);
  assert.match(html, /aria-label="Chat de la tarea"/u); assert.match(html, /aria-label="Preview de la tarea"/u);
  for (const name of ['Cambios', 'Pruebas', 'Código', 'Versiones']) assert.match(html, new RegExp(`role="tab"[^>]*>[\\s\\S]*?${name}`, 'u'));
  assert.match(html, /codex\/desarrollo-test/u); assert.match(html, /Base/u); assert.match(html, /conserve las fechas/u);
  assert.doesNotMatch(html, /role="dialog"/u); assert.match(html, /title="Preview de la tarea de desarrollo"/u);
});

test('unconfigured view shows real missing requirements and blocks creation', () => {
  const html = render(developmentUiFixture({ task: null, taskId: '', creating: true, configuration: { configured: false, reasons: ['Falta configurar Vercel Sandbox.', 'Falta elegir el modelo.'] }, newTitle: 'Una tarea', newInstruction: 'Una instrucción' }));
  assert.match(html, /Falta configurar Vercel Sandbox/u); assert.match(html, /Falta elegir el modelo/u);
  assert.ok(button(html, 'Crear tarea').includes('disabled=""'));
  assert.doesNotMatch(html, /<iframe/u); assert.doesNotMatch(html, /PUBLICACIÓN EN PRODUCCIÓN/u);
});

test('creating requires an initial instruction as well as a title', () => {
  const html = render(developmentUiFixture({ task: null, taskId: '', creating: true, newTitle: 'Una tarea', newInstruction: '' }));
  assert.ok(button(html, 'Crear tarea').includes('disabled=""'));
});

test('active task locks code and offers real cancellation while preserving chat and preview', () => {
  const model = developmentUiFixture({ tab: 'code', file: { path: 'src/search.js', content: 'original', revision: 'file-hash' }, fileDraft: 'edited', fileDirty: true, busy: true });
  model.task = { ...model.task, state: 'preparing', agent: { status: 'completed' } };
  const html = render(model);
  assert.ok(button(html, 'Detener')); assert.ok(!button(html, 'Detener').includes('disabled=""'));
  assert.ok(button(html, 'Guardar archivo').includes('disabled=""'));
  assert.ok(button(html, 'Enviar instrucción').includes('disabled=""'));
  assert.match(html, /aria-label="Chat de la tarea"/u); assert.match(html, /aria-label="Preview de la tarea"/u);
});

test('a dirty editor can save without allowing unrelated actions over unsaved code', () => {
  const model = developmentUiFixture({ tab: 'code', file: { path: 'src/search.js', content: 'original', revision: 'file-hash' }, fileDraft: 'edited', fileDirty: true, busy: true });
  const html = render(model);
  assert.ok(!button(html, 'Guardar archivo').includes('disabled=""'));
  assert.ok(button(html, 'Enviar instrucción').includes('disabled=""'));
  assert.match(html, /Sin guardar/u);
});

test('preview uses a new tab when embedding is not allowed and never renders same-origin content', () => {
  const renderPane = preview => renderToStaticMarkup(createElement(DevelopmentPreviewPane, { preview, parentOrigin: 'https://studio.example.test', onStart: noop, enabled: true }));
  const standalone = renderPane({ status: 'ready', url: 'https://preview.example.test/task', canEmbed: false, reason: 'El entorno requiere otra pestaña.' });
  assert.doesNotMatch(standalone, /<iframe/u); assert.match(standalone, /El entorno requiere otra pestaña/u); assert.match(standalone, /target="_blank"/u);
  const sameOrigin = renderPane({ status: 'ready', url: 'https://studio.example.test/app', canEmbed: true });
  assert.doesNotMatch(sameOrigin, /<iframe/u); assert.doesNotMatch(sameOrigin, /href="https:\/\/studio.example.test/u);
});

test('real file additions and deletions remain visible in the readonly diff', () => {
  const html = renderToStaticMarkup(createElement(DevelopmentDiffPanel, { diff: { files: [{ path: 'new.js', status: 'A', patch: '+new line' }, { path: 'old.js', status: 'D', patch: '-old line' }] } }));
  assert.match(html, /development-file-status added/u); assert.match(html, /development-file-status deleted/u);
  assert.match(html, /\+new line/u); assert.match(html, /-old line/u);
});

test('publish is an explicit inline confirmation of the exact verified commit and revision', () => {
  const model = developmentUiFixture({ tab: 'versions' });
  model.publishTarget = { sha: model.task.currentSha, revision: model.task.revision };
  let html = render(model);
  assert.match(html, /PUBLICACIÓN EN PRODUCCIÓN/u); assert.match(html, new RegExp(model.task.currentSha, 'u'));
  assert.ok(button(html, 'Confirmar publicación').includes('disabled=""'));
  html = render({ ...model, publishText: 'PUBLICAR' }); assert.ok(!button(html, 'Confirmar publicación').includes('disabled=""'));
  html = render({ ...model, publishText: 'PUBLICAR', task: { ...model.task, revision: 'new-tree' } });
  assert.ok(button(html, 'Confirmar publicación').includes('disabled=""')); assert.match(html, /La revisión cambió/u);
});

test('provider failure remains visible and no deployment is announced without a ready result', () => {
  const model = developmentUiFixture({ tab: 'versions' }); model.task = { ...model.task, error: { message: 'El sandbox no pudo iniciar.' }, verifiedRevision: null, deployments: [{ id: 'd1', state: 'failed', target: 'production', sha: model.task.currentSha, url: 'https://failed.example.test' }] };
  const html = render(model);
  assert.match(html, /El sandbox no pudo iniciar/u); assert.ok(button(html, 'Publicar').includes('disabled=""')); assert.doesNotMatch(html, /href="https:\/\/failed.example.test/u);
  assert.doesNotMatch(render({ ...model, operation: { id: 'old-request', state: 'queued' } }), /development-operation-status/u);
});

test('every saved version exposes its diff and historical changes stay explicitly identified', () => {
  const model = developmentUiFixture({ tab: 'versions' });
  assert.ok(button(render(model), 'Ver cambios'));
  const historical = render({ ...model, tab: 'changes', diffSha: model.task.currentSha });
  assert.match(historical, /Versión Git/u); assert.match(historical, new RegExp(`title="${model.task.currentSha}"`, 'u'));
  assert.ok(button(historical, 'Volver a cambios actuales'));
});

test('a provider question accepts a reply while editor and other task actions stay blocked', () => {
  const model = developmentUiFixture({ tab: 'code', instruction: 'Aprobar', busy: true, file: { path: 'src/search.js', content: 'old', revision: 'file-revision' }, fileDraft: 'new', fileDirty: false });
  model.task = { ...model.task, state: 'waiting', activeOperation: { id: 'operation-1' }, agent: { status: 'requires_action' }, pendingInput: { message: 'El proveedor necesita autorización.', actions: [{ id: 'a1', description: 'Leer la documentación del repositorio.' }] } };
  const html = render(model);
  assert.match(html, /Leer la documentación del repositorio/u); assert.ok(!button(html, 'Continuar').includes('disabled=""'));
  assert.ok(button(html, 'Guardar archivo').includes('disabled=""')); assert.ok(button(html, 'Actualizar preview').includes('disabled=""')); assert.ok(button(html, 'Detener'));
});
