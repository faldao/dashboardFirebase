import { createHandler1AI } from './runtime.mjs';
import { RESERVATION_FIELDS, SEARCH_FIELDS, selectHandler1State } from './contract.mjs';
import { validStayRange, invalidStayRangeMessage } from './stay-range.mjs';

const HANDLER_NAME = 'HANDLER1';
const complete = datos => RESERVATION_FIELDS.every(key => !!datos[key]);
const invalidRange = datos => Boolean(datos.checkin && datos.checkout && !validStayRange(datos.checkin, datos.checkout));

export function createHandler1Endpoint({ firestore, limpiarValor, ejecutarConManejoDeErrores, consultarZonasDisponibles, consultarPropiedadesPorZona, cacheDisponibilityinFirestore, modelOptions, createAI = createHandler1AI }) {
  return async function handler(req, res) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Método no permitido' });

    await ejecutarConManejoDeErrores(req, res, HANDLER_NAME, async () => {
      const { session_id, user_message, respuesta_ia = '', datos: datosPrevios = {} } = req.body || {};
      if (typeof session_id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(session_id) ||
          typeof user_message !== 'string' || !user_message.trim() || user_message.length > 4096 ||
          typeof respuesta_ia !== 'string' || respuesta_ia.length > 4000 ||
          !datosPrevios || typeof datosPrevios !== 'object' || Array.isArray(datosPrevios)) {
        return res.status(400).json({ error: 'Faltan datos obligatorios o son inválidos (session_id, user_message, datos)' });
      }

      const sessionRef = firestore.collection('sesiones_temp').doc(session_id);
      const sessionDoc = await sessionRef.get();
      if (!sessionDoc.exists) return res.status(404).json({ error: `Sesión temporal ${session_id} no encontrada.` });
      const { idioma } = sessionDoc.data() || {};
      if (!idioma) return res.status(400).json({ error: 'Idioma no definido en la sesión.' });

      const now = new Date();
      const fechaActual = now.toLocaleDateString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', day: '2-digit', month: '2-digit', year: 'numeric' });
      const anioActual = Number(fechaActual.split('/')[2]);
      let firestoreError = false;
      const zonasDisponibles = await consultarZonasDisponibles().catch(() => { firestoreError = true; return []; });
      const ai = createAI({ firestore, modelOptions });
      const baseContext = { fecha_actual: fechaActual, anio_actual: anioActual, zonas_disponibles: zonasDisponibles, idioma, datos_previos: datosPrevios, respuesta_previa: respuesta_ia };
      const nuevosDatos = await ai.extract(user_message, baseContext);
      const datos = Object.fromEntries(RESERVATION_FIELDS.map(key => [key, limpiarValor(nuevosDatos[key]) ?? limpiarValor(datosPrevios[key])]));
      const dataChanged = RESERVATION_FIELDS.some(key => String(datos[key] ?? '') !== String(limpiarValor(datosPrevios[key]) ?? ''));
      const awaitingConfirmation = complete(datosPrevios) && !dataChanged && !!respuesta_ia.trim();
      let intencion = { confirmado: false, cambio_fecha: false, cambio_zona: false };
      if (complete(datos) && !firestoreError && !invalidRange(datos)) {
        intencion = await ai.intent(user_message, { ...baseContext, datos, awaiting_confirmation: awaitingConfirmation });
        // A correction may already contain the replacement values. Clear only
        // values the guest still needs to supply, rather than discarding them.
        if (intencion.cambio_zona) datos.zona = nuevosDatos.zona ?? null;
        if (intencion.cambio_fecha) {
          datos.checkin = nuevosDatos.checkin ?? null;
          datos.checkout = nuevosDatos.checkout ?? null;
        }
      }
      if (invalidRange(datos)) {
        const reply = invalidStayRangeMessage(idioma);
        return res.status(200).json({ respuesta: reply, respuesta_ia: reply, datos,
          completo: 0, confirmado: 0, zonasDisponibles, propiedades: [] });
      }
      const datosEstanCompletos = complete(datos);
      const puedeChequearDisponibilidad = SEARCH_FIELDS.every(key => !!datos[key]);

      let propiedadesZona = [];
      if (datos.zona && !firestoreError) {
        propiedadesZona = await consultarPropiedadesPorZona(datos.zona).catch(() => { firestoreError = true; return []; });
      }
      const propiedadesValidas = propiedadesZona.filter(p => p && p.id && p.api_key && p.chatbot_rate);
      let algunaDisponible = false;
      let propiedadesConDisponibilidad = [];
      let disponibilidadError = false;
      if (puedeChequearDisponibilidad && propiedadesValidas.length && !firestoreError) {
        try {
          const disponibilidad = await cacheDisponibilityinFirestore(firestore, session_id, propiedadesValidas, datos.checkin, datos.checkout, datos.personas);
          disponibilidadError = Object.values(disponibilidad).some(result => result?.error === true);
          propiedadesConDisponibilidad = propiedadesValidas.flatMap(p => {
            const found = disponibilidad[p.id];
            return found?.disponible === true && Array.isArray(found.departamentos_disponibles) && found.departamentos_disponibles.length
              ? [{ ...p, departamentos_disponibles: found.departamentos_disponibles }] : [];
          });
          algunaDisponible = propiedadesConDisponibilidad.length > 0;
        } catch {
          disponibilidadError = true;
        }
      }

      const confirmado = datosEstanCompletos && awaitingConfirmation && intencion.confirmado === true && !intencion.cambio_fecha && !intencion.cambio_zona && algunaDisponible && !disponibilidadError && !firestoreError;
      const estado = selectHandler1State({ technicalError: firestoreError || disponibilidadError, canSearch: puedeChequearDisponibilidad, available: algunaDisponible, complete: datosEstanCompletos, confirmed: confirmado });
      const nuevaRespuestaIA = await ai.respond(user_message, {
        ...baseContext, datos, estado, missing_fields: RESERVATION_FIELDS.filter(key => !datos[key]),
        awaiting_confirmation: estado === 'awaiting_confirmation', confirmado,
        puede_chequear_disponibilidad: puedeChequearDisponibilidad, disponibilidad_consultada: puedeChequearDisponibilidad && propiedadesValidas.length > 0 && !firestoreError && !disponibilidadError,
        alguna_disponible: algunaDisponible, firestore_error: firestoreError, disponibilidad_error: disponibilidadError,
      });
      if (confirmado) await sessionRef.set({ modificar_ultimo_mensaje: true }, { merge: true });

      return res.status(200).json({
        respuesta: nuevaRespuestaIA, respuesta_ia: nuevaRespuestaIA, datos,
        completo: Number(datosEstanCompletos), confirmado: Number(confirmado),
        zonasDisponibles, propiedades: propiedadesConDisponibilidad,
      });
    });
  };
}
