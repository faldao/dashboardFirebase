export const HANDLER1_PROMPT_IDS = Object.freeze({
  intent: "HANDLER1", extract: "HANDLER1_EXTRACTOR", respond: "HANDLER1_CONVERSACIONAL",
});
export const HANDLER1_STATES = Object.freeze([
  "technical_error", "collecting_search", "no_availability", "collecting_name", "awaiting_confirmation", "confirmed",
]);
export const RESERVATION_FIELDS = Object.freeze(["nombre", "checkin", "checkout", "zona", "personas"]);
export const SEARCH_FIELDS = Object.freeze(["checkin", "checkout", "zona", "personas"]);

export function cleanExtraction(value, zones) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result = {};
  for (const key of RESERVATION_FIELDS) {
    const item = value[key];
    if (item == null) continue;
    if (key === "personas") {
      const number = typeof item === "number" ? item : typeof item === "string" && /^\d+$/u.test(item.trim()) ? Number(item) : NaN;
      if (Number.isSafeInteger(number) && number > 0) result[key] = number;
    } else if (typeof item === "string" && item.trim()) {
      const text = item.trim();
      if (key === "zona" && !zones.includes(text)) continue;
      if ((key === "checkin" || key === "checkout") && !validDate(text)) continue;
      result[key] = text;
    }
  }
  return result;
}

function validDate(value) {
  if (!/^\d{2}\/\d{2}\/\d{4}$/u.test(value)) return false;
  const [day, month, year] = value.split("/").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function cleanIntention(value) {
  const changeDate = value?.cambio_fecha === true;
  const changeZone = value?.cambio_zona === true;
  return { confirmado: value?.confirmado === true && !changeDate && !changeZone, cambio_fecha: changeDate, cambio_zona: changeZone };
}

export function selectHandler1State({ technicalError, canSearch, available, complete, confirmed }) {
  if (technicalError) return "technical_error";
  if (!canSearch) return "collecting_search";
  if (!available) return "no_availability";
  if (!complete) return "collecting_name";
  return confirmed ? "confirmed" : "awaiting_confirmation";
}
