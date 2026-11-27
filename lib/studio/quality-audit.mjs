import { createHash } from 'node:crypto';

/** Internal server/CLI store. Its caller must already be an authorized operator. */
export const COLECCIONES_CALIDAD = Object.freeze({ campanas: 'control_ia_campanas', pruebas: 'control_ia_pruebas', hallazgos: 'control_ia_hallazgos' });
export const DURACION_MINIMA_CAMPANA_MS = 4 * 60 * 60 * 1000;
export const TIPOS_HALLAZGO = Object.freeze(['contradiccion_datos', 'accion_no_confirmada', 'perdida_contexto', 'informacion_interna', 'respuesta_incompleta', 'flujo_incorrecto', 'error_tecnico', 'rendimiento', 'otro']);
export const SEVERIDADES_HALLAZGO = Object.freeze(['critica', 'alta', 'media', 'baja']);
export const ESTADOS_REVISION = Object.freeze(['pendiente', 'confirmado', 'descartado', 'resuelto']);
export const RESULTADOS_PRUEBA = Object.freeze(['pass', 'fail', 'bloqueada']);
const CATEGORIAS = ['aceptacion', 'borde', 'estres'];
const ID = /^(?:campana|prueba|hallazgo)_[a-f0-9]{48}$/u;
const SESION = /^sesiones_temp\/[A-Za-z0-9_-]{1,128}$/u;
const OBJETO = value => Boolean(value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype);
const sha = value => createHash('sha256').update(value).digest('hex');
const canonico = value => Array.isArray(value) ? `[${value.map(canonico).join(',')}]` : OBJETO(value) ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonico(value[key])}`).join(',')}}` : JSON.stringify(value);
const huella = value => sha(canonico(value));
const falla = (message, status = 400) => { const error = new Error(message); error.status = status; throw error; };
const texto = (value, field, max = 4000) => { if (typeof value !== 'string' || !value.trim() || value.trim().length > max) falla(`Revisá ${field}.`); return value.trim(); };
const fecha = (value, field) => { if (!Number.isSafeInteger(value) || value < 0) falla(`Revisá ${field}.`); return value; };
const opcion = (value, options, field) => { if (!options.includes(value)) falla(`Revisá ${field}.`); return value; };
const identificador = (value, prefix) => { if (!ID.test(value || '') || !value.startsWith(`${prefix}_`)) falla(`Revisá el identificador de ${prefix}.`); return value; };
const operador = value => texto(value, 'operador', 128);
const idEstable = (prefix, values) => `${prefix}_${huella(values).slice(0, 48)}`;

const SECRETO = /^(?:authorization|proxy-authorization|x-api-key|api[-_]?key|password|passwd|token|access[-_]?token|refresh[-_]?token|private[-_]?key|client[-_]?secret|secret|contrase[nñ]a|credencial)$/iu;
const CONTACTO = /(?:telefono|tel[eé]fono|phone|whatsapp|correo|email|e-mail)/iu;
function ocultarTexto(value) {
  return value.replace(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu, '[correo oculto]')
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+\/-]+=*/giu, '[credencial oculta]')
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/giu, '$1[credencial oculta]@')
    .replace(/([?&](?:token|api[_-]?key|password|secret|access[_-]?token)=)[^&#\s]+/giu, '$1[credencial oculta]')
    .replace(/\b(?:token|password|contrase[nñ]a|api[_-]?key)["']?\s*[:=]\s*["']?[^"'\s,;}]+/giu, '[credencial oculta]')
    .replace(/(?<![\p{L}\p{N}])\+?\d[\d\s().-]{5,}\d(?![\p{L}\p{N}])/gu, match => /^\d{4}-\d{2}-\d{2}$/u.test(match.trim()) || match.replace(/\D/gu, '').length < 8 ? match : '[telefono oculto]');
}

/** Returns a JSON copy; never modifies the source evidence or stores raw contacts. */
export function enmascararEvidencia(value) {
  const seen = new WeakSet();
  let entries = 0;
  function visitar(item, depth = 0, key = '') {
    if (++entries > 2500 || depth > 16) falla('La evidencia supera la estructura admitida.');
    if (SECRETO.test(key)) return '[credencial oculta]';
    if (CONTACTO.test(key) && item != null) return '[contacto oculto]';
    if (item === null || typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item)) return item;
    if (typeof item === 'string') {
      if (item.length > 16000) falla('La evidencia contiene un texto demasiado largo.');
      return ocultarTexto(item);
    }
    if (!Array.isArray(item) && !OBJETO(item) || seen.has(item)) falla('La evidencia debe ser JSON sin ciclos.');
    seen.add(item);
    const result = Array.isArray(item) ? item.map(current => visitar(current, depth + 1)) : Object.fromEntries(Object.entries(item).map(([name, current]) => {
      if (['__proto__', 'prototype', 'constructor'].includes(name)) falla('La evidencia contiene un campo reservado.');
      return [name, visitar(current, depth + 1, name)];
    }));
    seen.delete(item);
    return result;
  }
  const result = visitar(value);
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > 128 * 1024) falla('La evidencia supera 128 KiB.', 413);
  return result;
}

function versiones(input = {}) {
  const deploy = input.versiones_deploy ?? {}, prompts = input.versiones_prompts ?? [];
  if (!OBJETO(deploy) || Object.keys(deploy).length > 10 || !Array.isArray(prompts) || prompts.length > 30) falla('Revisá las versiones de despliegues y prompts.');
  const versiones_deploy = Object.fromEntries(Object.entries(deploy).map(([name, value]) => {
    if (!/^[a-z][a-z0-9_]{0,39}$/u.test(name)) falla('Componente de despliegue inválido.');
    return [name, ocultarTexto(texto(value, 'versión de despliegue', 400))];
  }));
  const versiones_prompts = prompts.map(prompt => {
    if (!OBJETO(prompt) || !Number.isSafeInteger(prompt.revision) || prompt.revision < 1 || prompt.sha256 != null && !/^[a-f0-9]{64}$/u.test(prompt.sha256)) falla('Revisá la revisión del prompt efectivamente utilizado.');
    return { id: texto(prompt.id, 'identificador del prompt', 160), revision: prompt.revision, ...(prompt.sha256 ? { sha256: prompt.sha256 } : {}) };
  });
  if (new Set(versiones_prompts.map(prompt => prompt.id)).size !== versiones_prompts.length) falla('Hay versiones de prompts duplicadas.');
  return { versiones_deploy, versiones_prompts };
}
function evidencia(input, required = false) {
  if (!OBJETO(input)) falla('La evidencia debe ser un objeto.');
  if (required) { texto(input.observado, 'evidencia observada', 16000); texto(input.esperado, 'comportamiento esperado', 16000); }
  return enmascararEvidencia(input);
}
function sesion(value) { if (value == null) return null; if (typeof value !== 'string' || !SESION.test(value)) falla('Usá session_ref con la ruta sesiones_temp/{id}.'); return value; }
function mismo(existing, content) { if (existing.huella_registro !== huella(content)) falla('El identificador ya existe con contenido diferente.', 409); return structuredClone(existing); }
function limite(value = 100) { if (!Number.isSafeInteger(value) || value < 1 || value > 200) falla('El límite debe estar entre 1 y 200.'); return value; }

export function crearRegistroCalidad(db, { ahora = Date.now } = {}) {
  if (typeof db?.runTransaction !== 'function' || typeof db?.collection !== 'function' || typeof ahora !== 'function') throw new Error('Configuración de registro de calidad inválida.');
  const referencia = (kind, id) => db.collection(COLECCIONES_CALIDAD[kind]).doc(id);
  const tiempo = () => fecha(ahora(), 'fecha actual');
  const registro = async (tx, ref, label) => { const snapshot = await tx.get(ref); if (!snapshot.exists) falla(`No existe ${label}.`, 404); return snapshot.data(); };
  return {
    async crearCampana(input, actor) {
      if (!OBJETO(input)) falla('Revisá la campaña.');
      const clave = texto(input.clave, 'clave estable de campaña', 200), id = idEstable('campana', [clave]);
      const duracion = input.duracion_objetivo_ms ?? DURACION_MINIMA_CAMPANA_MS;
      if (!Number.isSafeInteger(duracion) || duracion < DURACION_MINIMA_CAMPANA_MS) falla('La campaña requiere al menos cuatro horas.');
      const content = { id, clave, nombre: ocultarTexto(texto(input.nombre, 'nombre de campaña', 200)), objetivo: ocultarTexto(texto(input.objetivo, 'objetivo', 4000)), duracion_objetivo_ms: duracion, ...versiones(input), creado_por: operador(actor) };
      return db.runTransaction(async tx => {
        const ref = referencia('campanas', id), snapshot = await tx.get(ref);
        if (snapshot.exists) return mismo(snapshot.data(), content);
        const created = { ...content, estado: 'preparada', creado_en: tiempo(), iniciado_en: null, finalizado_en: null, duracion_real_ms: 0, pruebas_totales: 0, pruebas_pass: 0, pruebas_fail: 0, pruebas_bloqueadas: 0, hallazgos_totales: 0, huella_registro: huella(content) };
        tx.create(ref, created); return structuredClone(created);
      });
    },
    async iniciarCampana(id, actor) {
      identificador(id, 'campana'); const quien = operador(actor);
      return db.runTransaction(async tx => {
        const ref = referencia('campanas', id), saved = await registro(tx, ref, 'la campaña');
        if (saved.estado === 'en_curso') return structuredClone(saved);
        if (saved.estado !== 'preparada') falla('La campaña ya terminó; creá otra campaña.', 409);
        const next = { ...saved, estado: 'en_curso', iniciado_en: tiempo(), iniciado_por: quien };
        tx.update(ref, next); return structuredClone(next);
      });
    },
    async finalizarCampana(id, { estado = 'completada', motivo = '' } = {}, actor) {
      identificador(id, 'campana'); opcion(estado, ['completada', 'interrumpida'], 'estado final'); const quien = operador(actor);
      if (typeof motivo !== 'string' || motivo.length > 2000) falla('Revisá el motivo de finalización.');
      if (estado === 'interrumpida') texto(motivo, 'motivo de interrupción', 2000);
      return db.runTransaction(async tx => {
        const ref = referencia('campanas', id), saved = await registro(tx, ref, 'la campaña');
        if (saved.estado === estado) return structuredClone(saved);
        if (saved.estado !== 'en_curso') falla('La campaña no está en curso.', 409);
        const fin = tiempo(), duracion = fin - saved.iniciado_en;
        if (duracion < 0) falla('El reloj retrocedió.', 409);
        if (estado === 'completada' && (duracion < saved.duracion_objetivo_ms || !saved.pruebas_totales)) falla('Faltan las cuatro horas de campaña o pruebas registradas.', 409);
        const next = { ...saved, estado, finalizado_en: fin, duracion_real_ms: duracion, finalizado_por: quien, motivo_finalizacion: ocultarTexto(motivo.trim()) };
        tx.update(ref, next); return structuredClone(next);
      });
    },
    async registrarPrueba(input, actor) {
      if (!OBJETO(input)) falla('Revisá la prueba.');
      const campana_id = identificador(input.campana_id, 'campana'), clave = texto(input.clave, 'clave estable de prueba', 200);
      const id = idEstable('prueba', [campana_id, clave]), inicio = fecha(input.iniciado_en, 'inicio de prueba'), fin = fecha(input.finalizado_en, 'fin de prueba');
      const resultado = opcion(input.resultado, RESULTADOS_PRUEBA, 'resultado de prueba');
      if (fin < inicio || fin > tiempo()) falla('Las fechas de prueba son inconsistentes.');
      const content = { id, campana_id, clave, titulo: ocultarTexto(texto(input.titulo, 'título de prueba', 300)), categoria: opcion(input.categoria, CATEGORIAS, 'categoría'), resultado, session_ref: sesion(input.session_ref), iniciado_en: inicio, finalizado_en: fin, duracion_ms: fin - inicio, evidencia: evidencia(input.evidencia, resultado === 'fail'), ...versiones(input), registrado_por: operador(actor) };
      return db.runTransaction(async tx => {
        const campRef = referencia('campanas', campana_id), ref = referencia('pruebas', id);
        const saved = await registro(tx, campRef, 'la campaña'), existing = await tx.get(ref);
        if (existing.exists) return mismo(existing.data(), content);
        if (saved.estado !== 'en_curso' || inicio < saved.iniciado_en) falla('Registrá pruebas dentro de una campaña en curso.', 409);
        const created = { ...content, creado_en: tiempo(), huella_registro: huella(content) };
        const contador = resultado === 'bloqueada' ? 'pruebas_bloqueadas' : `pruebas_${resultado}`;
        tx.create(ref, created); tx.update(campRef, { pruebas_totales: saved.pruebas_totales + 1, [contador]: saved[contador] + 1 });
        return structuredClone(created);
      });
    },
    async registrarHallazgo(input, actor) {
      if (!OBJETO(input)) falla('Revisá el hallazgo.');
      const campana_id = identificador(input.campana_id, 'campana'), prueba_id = identificador(input.prueba_id, 'prueba'), clave = texto(input.clave, 'clave estable del hallazgo', 200);
      const id = idEstable('hallazgo', [campana_id, prueba_id, clave]);
      const content = { id, campana_id, prueba_id, clave, tipo: opcion(input.tipo, TIPOS_HALLAZGO, 'tipo de hallazgo'), severidad: opcion(input.severidad, SEVERIDADES_HALLAZGO, 'severidad'), confianza: opcion(input.confianza ?? 'alta', ['alta', 'media', 'baja'], 'confianza'), descripcion: ocultarTexto(texto(input.descripcion, 'descripción', 4000)), evidencia: evidencia(input.evidencia, true), registrado_por: operador(actor), origen: 'revision_manual' };
      return db.runTransaction(async tx => {
        const campRef = referencia('campanas', campana_id), ref = referencia('hallazgos', id);
        const camp = await registro(tx, campRef, 'la campaña'), prueba = await registro(tx, referencia('pruebas', prueba_id), 'la prueba'), existing = await tx.get(ref);
        if (prueba.campana_id !== campana_id || prueba.resultado !== 'fail') falla('Un hallazgo requiere una prueba fallida de la misma campaña.', 409);
        if (existing.exists) return mismo(existing.data(), content);
        const now = tiempo(), created = { ...content, session_ref: prueba.session_ref, versiones_deploy: prueba.versiones_deploy, versiones_prompts: prueba.versiones_prompts, duracion_prueba_ms: prueba.duracion_ms, estado_revision: 'pendiente', creado_en: now, actualizado_en: now, historial_revision: [], huella_registro: huella(content) };
        tx.create(ref, created); tx.update(campRef, { hallazgos_totales: camp.hallazgos_totales + 1 }); return structuredClone(created);
      });
    },
    async revisarHallazgo(id, { estado_revision, comentario = '' }, actor) {
      identificador(id, 'hallazgo'); opcion(estado_revision, ESTADOS_REVISION, 'estado de revisión'); const quien = operador(actor);
      const note = ocultarTexto(texto(comentario, 'comentario de revisión', 2000));
      return db.runTransaction(async tx => {
        const ref = referencia('hallazgos', id), saved = await registro(tx, ref, 'el hallazgo');
        const last = saved.historial_revision.at(-1);
        if (saved.estado_revision === estado_revision && last?.comentario === note && last?.operador === quien) return structuredClone(saved);
        if (saved.historial_revision.length >= 100) falla('El hallazgo alcanzó el límite de revisiones.', 409);
        const now = tiempo(), next = { ...saved, estado_revision, actualizado_en: now, historial_revision: [...saved.historial_revision, { estado_revision, comentario: note, operador: quien, revisado_en: now }] };
        tx.update(ref, next); return structuredClone(next);
      });
    },
    async obtenerCampana(id) { identificador(id, 'campana'); const snapshot = await referencia('campanas', id).get(); if (!snapshot.exists) falla('No existe la campaña.', 404); return { id: snapshot.id, ...snapshot.data() }; },
    async consultarPorTipo({ tipo, campana_id, limite: max } = {}) {
      opcion(tipo, TIPOS_HALLAZGO, 'tipo de hallazgo');
      let query = db.collection(COLECCIONES_CALIDAD.hallazgos).where('tipo', '==', tipo);
      if (campana_id != null) query = query.where('campana_id', '==', identificador(campana_id, 'campana'));
      const snapshot = await query.orderBy('creado_en', 'desc').limit(limite(max)).get();
      return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    },
    async consultarPorRevision({ severidad, estado_revision, limite: max } = {}) {
      opcion(severidad, SEVERIDADES_HALLAZGO, 'severidad'); opcion(estado_revision, ESTADOS_REVISION, 'estado de revisión');
      const snapshot = await db.collection(COLECCIONES_CALIDAD.hallazgos).where('severidad', '==', severidad).where('estado_revision', '==', estado_revision).orderBy('creado_en', 'desc').limit(limite(max)).get();
      return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    },
  };
}
