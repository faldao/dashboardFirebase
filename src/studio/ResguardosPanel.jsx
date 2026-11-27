import { useEffect, useMemo, useState } from 'react';
import { Archive, Eye, FileText, Play, RefreshCw, Save, ShieldCheck, Smartphone, Workflow } from 'lucide-react';
import { getFlowVersion } from '../../lib/studio/flow-versions.mjs';
import { mobileTestPayload } from '../../lib/studio/mobile-test-payload.mjs';
import FlowPreview from './FlowPreview';
import { Modal } from './StudioShell';
import './resguardos.css';

const BACKEND = 'https://viproomertest5.vercel.app';
const SAFE_PATHS = new Set(['entryPoint', 'chatExtractWithRespuestaIAHandler0', 'identifyReservation', 'reservationGuest', 'guestAssistance', 'inicioConversacion', 'datosUsuario']);
const localTime = value => new Intl.DateTimeFormat('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
const redact = value => String(value ?? '')
  .replace(/-----BEGIN [^-]+-----[\s\S]*?-----END [^-]+-----/gu, '[credencial]')
  .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9+/_.=-]{8,}/giu, '[credencial]')
  .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/gu, '[credencial]')
  .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/giu, '[correo]')
  .replace(/\+\d[\d\s().-]{7,}\d/gu, '[teléfono]');

function promptText(prompt) {
  if (!prompt) return '';
  const context = prompt.texto?.contenido ? 'texto' : 'contexto';
  const blocks = ['rol_principal', context, 'historial', 'reglas_particulares', 'formato', 'directrices_calidad', 'reglas_salida', 'manejo_excepciones'];
  const lines = blocks.flatMap(key => {
    const block = prompt[key];
    if (!block) return [];
    const content = typeof block === 'string' ? block : block.contenido;
    const rules = key === 'reglas_particulares' && Array.isArray(block.parametros)
      ? block.parametros.map(rule => `${rule.nombre || ''}${rule.activo === false ? ' (inactiva)' : ''}: ${rule.regla || ''}`) : [];
    return [block.titulo || '', content || '', ...rules].filter(Boolean);
  });
  return redact(lines.join('\n\n') || prompt.prompt || (typeof prompt.system === 'string' && prompt.system.length > 24 ? prompt.system : 'Este prompt no tiene bloques de texto guardados.'));
}

function prepareTrial(workspace, flow) {
  if (!flow) return { error: 'Seleccioná un flujo de esta copia.' };
  try {
    const flows = workspace.flows.map(item => item.id === flow.id ? flow : item);
    const snapshot = structuredClone(mobileTestPayload({ flowId: flow.id, flows, genericApis: workspace.genericApis || [] }));
    const safeApi = api => {
      if (!api.request) return api;
      const request = api.request, url = new URL(request.url);
      const endpoint = url.pathname.replace(/^\/api\//u, '').replace(/\.(?:js|mjs)$/u, '').replace(/\/$/u, '');
      if (url.origin !== BACKEND || request.method !== 'POST' || request.bodyFormat !== 'json' || !SAFE_PATHS.has(endpoint) || url.search || url.hash) throw new Error('Este flujo contiene una API sin modo de simulación protegido. Podés revisar sus definiciones; la ejecución requiere configurarla primero.');
      const body = typeof request.body === 'string' ? request.body.trim() : '';
      if (!body.startsWith('{') || !body.endsWith('}')) throw new Error('La API de esta copia necesita un cuerpo JSON para simularse.');
      return { ...api, request: { ...request, body: `${body.slice(0, -1)}${body.slice(1, -1).trim() ? ',' : ''}\n  "simulation": true\n}` } };
    };
    snapshot.genericApis = snapshot.genericApis.map(safeApi);
    snapshot.flows = snapshot.flows.map(item => ({ ...item, apis: (item.apis || []).map(safeApi) }));
    return { snapshot, flow: snapshot.flows.find(item => item.id === flow.id) };
  } catch (error) { return { error: error.message || 'No se pudo preparar esta copia para la simulación.' }; }
}

function ReadonlyCopy({ copy, createMobileTest, onClose }) {
  const flows = copy.workspace?.flows || [], prompts = copy.prompts || [];
  const [tab, setTab] = useState('flows');
  const [flowId, setFlowId] = useState(flows[0]?.id || '');
  const [version, setVersion] = useState('draft');
  const [promptId, setPromptId] = useState(prompts[0]?.id || '');
  const [preview, setPreview] = useState(false);
  const [mobileUrl, setMobileUrl] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const original = flows.find(item => item.id === flowId);
  const flow = useMemo(() => version === 'draft' ? original : original && { ...getFlowVersion(original, Number(version)), id: original.id }, [original, version]);
  const prepared = useMemo(() => prepareTrial(copy.workspace || { flows: [], genericApis: [] }, flow), [copy.workspace, flow]);
  const selectedPrompt = prompts.find(item => item.id === promptId);

  async function createLink() {
    if (pending || prepared.error) return;
    setPending(true); setError('');
    try {
      if (typeof createMobileTest !== 'function') throw new Error('Volvé a cargar Studio para crear la prueba móvil.');
      const snapshot = await createMobileTest(prepared.snapshot);
      if (!snapshot?.id) throw new Error('No se pudo crear el enlace de prueba.');
      setMobileUrl(new URL(`/simular/${encodeURIComponent(snapshot.id)}`, window.location.origin).href);
    } catch (failure) { setError(failure.message || 'No se pudo crear el enlace de prueba.'); }
    finally { setPending(false); }
  }

  return <>
    <Modal title={`Resguardo · ${redact(copy.resguardo.nombre)}`} className="resguardos-modal" onClose={() => { if (!pending) onClose(); }}>
      <p className="flow-hint resguardos-label"><ShieldCheck size={16} aria-hidden="true" /> Copia de solo lectura · {localTime(copy.resguardo.creado_en)}</p>
      <div className="resguardos-tabs" role="tablist" aria-label="Contenido del resguardo">
        <button className={`studio-button ${tab === 'flows' ? '' : 'secondary'}`} type="button" role="tab" aria-selected={tab === 'flows'} onClick={() => setTab('flows')}><Workflow size={16} aria-hidden="true" /> Flujos y versiones</button>
        <button className={`studio-button ${tab === 'prompts' ? '' : 'secondary'}`} type="button" role="tab" aria-selected={tab === 'prompts'} onClick={() => setTab('prompts')}><FileText size={16} aria-hidden="true" /> Prompts guardados</button>
      </div>
      {tab === 'flows' ? <div className="resguardos-content">
        {flows.length ? <>
          <div className="resguardos-selectors">
            <label className="flow-field">Flujo<select value={flowId} onChange={event => { setFlowId(event.target.value); setVersion('draft'); setMobileUrl(''); setError(''); }}>{flows.map(item => <option key={item.id} value={item.id}>{redact(item.name || 'Flujo sin nombre')}</option>)}</select></label>
            <label className="flow-field">Versión<select value={version} onChange={event => { setVersion(event.target.value); setMobileUrl(''); setError(''); }}>
              <option value="draft">Borrador guardado</option>
              {(original?.versions || []).filter(item => Number.isSafeInteger(item.number) && item.snapshot).map(item => <option key={item.number} value={item.number}>Versión {item.number}{original.productionVersion === item.number ? ' · Producción en esa copia' : ''}</option>)}
            </select></label>
          </div>
          <p className="flow-hint">{flow?.steps?.length || 0} pasos · {flow?.variables?.length || 0} variables · {(flow?.apis || []).length} APIs exclusivas. Los valores iniciales de variables quedan fuera de la prueba.</p>
          <ol className="resguardos-steps">{(flow?.steps || []).map((step, index) => <li key={step.id}><span>{index + 1}</span><div><strong>{redact(step.name || 'Paso sin nombre')}</strong><small>{step.type === 'api' ? 'Ejecutar API' : step.type === 'image' ? 'Imagen' : 'Mensaje'} · {(step.conditions || []).length} condiciones</small></div></li>)}</ol>
          <p className="flow-hint">La copia conserva las definiciones y los prompts para compararlos. La simulación usa las APIs configuradas y sus prompts vigentes.</p>
          {prepared.error && <p className="flow-error-text" role="alert">{prepared.error}</p>}
          {error && <p className="flow-error-text" role="alert">{error}</p>}
          <div className="flow-modal-actions">
            <button className="studio-button secondary" type="button" disabled={Boolean(prepared.error) || pending} onClick={() => setPreview(true)}><Play size={16} aria-hidden="true" /> Simular copia</button>
            <button className="studio-button" type="button" disabled={Boolean(prepared.error) || pending} onClick={createLink}><Smartphone size={16} aria-hidden="true" /> {pending ? 'Creando enlace…' : 'Crear enlace móvil'}</button>
          </div>
          {mobileUrl && <div className="resguardos-link"><label className="flow-field">Enlace privado de prueba<input readOnly value={mobileUrl} onFocus={event => event.target.select()} /></label><a className="studio-button secondary" href={mobileUrl} target="_blank" rel="noopener noreferrer">Abrir prueba</a></div>}
        </> : <p className="flow-hint">Esta copia no tiene flujos guardados.</p>}
      </div> : <div className="resguardos-content">
        {prompts.length ? <>
          <label className="flow-field">Prompt<select value={promptId} onChange={event => setPromptId(event.target.value)}>{prompts.map(item => <option key={item.id} value={item.id}>{redact(item.id)}</option>)}</select></label>
          <p className="flow-hint">Revisión guardada: {selectedPrompt?._studio?.revision || 'sin número'} · {(selectedPrompt?._studioHistory || []).length} antecedentes conservados en el resguardo.</p>
          <pre className="resguardos-prompt">{promptText(selectedPrompt)}</pre>
        </> : <p className="flow-hint">Esta copia no contiene prompts.</p>}
      </div>}
    </Modal>
    {preview && prepared.flow && <FlowPreview flow={prepared.flow} flows={prepared.snapshot.flows} genericApis={prepared.snapshot.genericApis} onClose={() => setPreview(false)} />}
  </>;
}

/** All methods use the existing operator backend; no direct Firestore access. */
export default function ResguardosPanel({ workspace, manifiesto = {}, backendAccess, onRequestAccess, crearResguardo, listarResguardos, cargarResguardo, createMobileTest, onCreated }) {
  const [nombre, setNombre] = useState(() => `Resguardo ${localTime(Date.now())}`);
  const [copies, setCopies] = useState([]);
  const [loaded, setLoaded] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function refresh() {
    if (!backendAccess) { onRequestAccess?.(); return; }
    if (busy) return;
    setBusy('list'); setError('');
    try {
      if (typeof listarResguardos !== 'function') throw new Error('Volvé a cargar Studio para acceder a los resguardos.');
      const records = await listarResguardos();
      if (!Array.isArray(records)) throw new Error('No se pudo leer la lista de resguardos.');
      setCopies(records);
    } catch (failure) { setError(failure.message || 'No se pudo consultar el resguardo.'); }
    finally { setBusy(''); }
  }
  useEffect(() => { if (backendAccess) refresh(); else { setCopies([]); setLoaded(null); } }, [backendAccess]);

  async function save(event) {
    event.preventDefault();
    if (!backendAccess) { onRequestAccess?.(); return; }
    if (busy || !nombre.trim()) return;
    setBusy('create'); setError(''); setNotice('');
    try {
      if (typeof crearResguardo !== 'function') throw new Error('Volvé a cargar Studio para guardar el resguardo.');
      const meta = await crearResguardo({ nombre: nombre.trim(), workspace, manifiesto });
      if (!meta?.id) throw new Error('No se pudo confirmar que el resguardo quedó guardado.');
      setCopies(previous => [meta, ...previous.filter(item => item.id !== meta.id)]);
      setNotice(`Resguardo «${meta.nombre}» guardado con ${meta.flujos} flujos, ${meta.versiones} versiones y ${meta.prompts} prompts.`);
      try { await onCreated?.(meta); } catch { setError('El resguardo quedó guardado, pero no se pudo completar el paso siguiente.'); }
    } catch (failure) { setError(failure.message || 'No se pudo guardar el resguardo.'); }
    finally { setBusy(''); }
  }
  async function open(id) {
    if (!backendAccess) { onRequestAccess?.(); return; }
    if (busy) return;
    setBusy(`open:${id}`); setError('');
    try {
      if (typeof cargarResguardo !== 'function') throw new Error('Volvé a cargar Studio para abrir el resguardo.');
      const copy = await cargarResguardo(id);
      if (!copy?.workspace || !copy?.resguardo) throw new Error('No se pudo abrir la copia guardada.');
      setLoaded(copy);
    } catch (failure) { setError(failure.message || 'No se pudo abrir el resguardo.'); }
    finally { setBusy(''); }
  }

  return <section className="studio-panel resguardos-panel" aria-label="Resguardos privados">
    <div className="resguardos-heading"><div><h2><Archive size={19} aria-hidden="true" /> Resguardos</h2><p className="flow-hint">Copias privadas de flujos, versiones, APIs y prompts para consultar y probar.</p></div><button className="studio-button secondary" type="button" disabled={Boolean(busy)} onClick={refresh}><RefreshCw size={16} aria-hidden="true" /> Actualizar</button></div>
    <form className="resguardos-save" onSubmit={save}>
      <label className="flow-field">Nombre del resguardo<input value={nombre} maxLength={120} required onChange={event => setNombre(event.target.value)} /></label>
      <button className="studio-button" type="submit" disabled={Boolean(busy) || !workspace}><Save size={16} aria-hidden="true" /> {busy === 'create' ? 'Guardando…' : backendAccess ? 'Guardar resguardo actual' : 'Ingresar para guardar'}</button>
    </form>
    {notice && <p className="flow-hint" role="status">{notice}</p>}
    {error && <p className="flow-error-text" role="alert">{error}</p>}
    {!backendAccess ? <p className="flow-hint">Ingresá como operador para consultar tus copias privadas.</p> : copies.length ? <ul className="resguardos-list">{copies.map(item => <li key={item.id}><div><strong>{redact(item.nombre)}</strong><small>{localTime(item.creado_en)} · {item.flujos} flujos · {item.versiones} versiones · {item.prompts} prompts</small></div><button className="studio-button secondary" type="button" disabled={Boolean(busy)} onClick={() => open(item.id)}><Eye size={16} aria-hidden="true" /> {busy === `open:${item.id}` ? 'Abriendo…' : 'Abrir copia'}</button></li>)}</ul> : <p className="flow-hint">{busy === 'list' ? 'Consultando copias…' : 'Todavía no hay resguardos para esta cuenta.'}</p>}
    {loaded && <ReadonlyCopy copy={loaded} createMobileTest={createMobileTest} onClose={() => setLoaded(null)} />}
  </section>;
}
