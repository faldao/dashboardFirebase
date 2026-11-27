// Synthetic channel data belongs to the simulator, never to a real WhatsApp sender.
export const SIMPLE_TEST_PHONE = '+5492221476';
export const SIMPLE_TEST_PHONE_DISPLAY = '+54 9 222 1476';

const fields = ['nombre_usuario', 'nombre_titular', 'telefono', 'telefono_conversacion', 'telefono_reserva', 'correo', 'intencion_inicial'];
const intentions = new Set(['nueva_reserva', 'identificar_reserva', 'asistencia_estadia', 'sin_definir']);

/** Only contact context can be seeded; conversation/session system variables stay engine-owned. */
export function createSimulationContext(value) {
  const result = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return Object.freeze(result);
  for (const key of fields) {
    if (!Object.hasOwn(value, key) || typeof value[key] !== 'string') continue;
    const text = value[key].trim();
    if (!text || text.length > (key === 'correo' ? 254 : 120)) continue;
    if (key === 'intencion_inicial' && !intentions.has(text)) continue;
    if (key.startsWith('telefono')) {
      const phone = text.replace(/[\s().-]/gu, '');
      if (!/^\+[1-9]\d{7,14}$/u.test(phone)) continue;
      result[key] = phone;
    } else result[key] = text;
  }
  return Object.freeze(result);
}
