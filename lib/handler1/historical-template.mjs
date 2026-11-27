/** Opt-in renderer for the three recovered HANDLER1 inline templates.
 * No expressions from the document or interpolated guest text are executed. */
export const HANDLER1_HISTORICAL_FORMAT = 'handler1-inline-v1';
export const isHistoricalHandler1Template = config => config?._historicalTemplate?.format === HANDLER1_HISTORICAL_FORMAT;

const invalid = () => new Error('La plantilla histórica de HANDLER1 tiene un contenido o contexto incompatible.');
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const stringValue = value => { if (typeof value !== 'string') throw invalid(); return value; };
const scalar = value => { if (!['string', 'number', 'boolean'].includes(typeof value)) throw invalid(); return String(value); };

/** Keep the stored fallback literal; do not invent a conversational alternative. */
export function historicalHandler1Fallback(config) {
  const value = config?._historicalTemplate?.fallbackResponse;
  return isHistoricalHandler1Template(config) && typeof value === 'string' && value.trim() && value.length <= 4096 ? value : null;
}

export function renderHistoricalHandler1Template(config, phase, state, { context = {}, userMessage = '' } = {}) {
  if (!isHistoricalHandler1Template(config) || !['extract', 'intent', 'respond'].includes(phase)) throw invalid();
  const block = config.texto ?? config.contexto;
  if (!block || block.activo === false || typeof block.contenido !== 'string' || !block.contenido.trim()) throw invalid();
  if (!object(context)) throw invalid();
  const year = () => { if (!Number.isSafeInteger(context.anio_actual)) throw invalid(); return context.anio_actual; };
  const zones = () => {
    if (!Array.isArray(context.zonas_disponibles) || context.zonas_disponibles.some(value => typeof value !== 'string')) throw invalid();
    return context.zonas_disponibles.join(', ');
  };
  const value = (key, fallback) => scalar((object(context.datos) ? context.datos[key] : undefined) ?? fallback);
  const mission = () => {
    const block = config.reglas_particulares;
    const matches = block?.activo === false ? [] : (Array.isArray(block?.parametros) ? block.parametros : [])
      .filter(rule => rule?.activo !== false && rule.nombre === state && typeof rule.regla === 'string' && rule.regla.trim());
    if (phase !== 'respond' || matches.length !== 1) throw invalid();
    return matches[0].regla.replace('TAREA CRÍTICA: ', '');
  };
  const expressions = new Map([
    ['fechaActual', () => stringValue(context.fecha_actual)],
    ['anioActual', year],
    ['anioActual + 1', () => year() + 1],
    ['zonasDisponibles.join(", ")', zones],
    ['zonasDisponibles.join(", ") || "(ninguna por el momento)"', () => zones() || '(ninguna por el momento)'],
    ['user_message', () => stringValue(userMessage)],
    ['idioma', () => stringValue(context.idioma)],
    ['datos.nombre ?? "aún no proporcionado"', () => value('nombre', 'aún no proporcionado')],
    ['datos.checkin ?? "aún no proporcionado"', () => value('checkin', 'aún no proporcionado')],
    ['datos.checkout ?? "aún no proporcionado"', () => value('checkout', 'aún no proporcionado')],
    ['datos.zona ?? "aún no proporcionada"', () => value('zona', 'aún no proporcionada')],
    ['datos.personas ?? "aún no proporcionado"', () => value('personas', 'aún no proporcionado')],
    ['instruccionEspecifica.replace("TAREA CRÍTICA: ", "")', mission],
  ]);
  const source = block.contenido;
  let rendered = '', cursor = 0;
  for (;;) {
    const start = source.indexOf('${', cursor);
    if (start < 0) return rendered + source.slice(cursor);
    const end = source.indexOf('}', start + 2);
    if (end < 0) throw invalid();
    const expression = source.slice(start + 2, end);
    const resolve = expressions.get(expression);
    if (!resolve) throw invalid();
    // Advance through the source, never through replacement values. A literal
    // ${...} in a guest message, name, zone or edited mission stays literal.
    rendered += source.slice(cursor, start) + String(resolve());
    cursor = end + 1;
  }
}
