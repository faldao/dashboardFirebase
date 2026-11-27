export const PLACEHOLDER = /\{\{([^{}]+)\}\}/g;
const WHOLE_PLACEHOLDER = /^\{\{([^{}]+)\}\}$/;

export function getPath(value, path) {
  if (typeof path !== "string") return undefined;
  const normalized = path.trim().replace(/^\$(?=\.|\[|$)\.?/, "").replace(/^\./, "");
  if (!normalized) return value;
  const keyPattern = /(?:^|\.)([^.[\]]+)|\[(\d+)\]|\[("(?:[^"\\]|\\.)*")\]/gy;
  let cursor = 0;
  while (cursor < normalized.length) {
    keyPattern.lastIndex = cursor;
    const match = keyPattern.exec(normalized);
    if (!match) return undefined;
    let key;
    try { key = match[1] ?? match[2] ?? JSON.parse(match[3]); } catch { return undefined; }
    if (value == null || !Object.hasOwn(value, key)) return undefined;
    value = value[key];
    cursor = keyPattern.lastIndex;
  }
  return value;
}

export function getVariable(variables, name) {
  const key = typeof name === "string" ? name.trim() : "";
  if (!key) return undefined;
  return Object.hasOwn(variables, key) ? variables[key] : getPath(variables, key);
}

export function asText(value) {
  return typeof value === "object" && value !== null ? JSON.stringify(value) : String(value);
}

export function renderTemplate(value, readVariable, preserveType = false, keepMissing = true) {
  if (typeof value !== "string") return value;
  const whole = preserveType && WHOLE_PLACEHOLDER.exec(value);
  if (whole) {
    const resolved = readVariable(whole[1]);
    return resolved === undefined && keepMissing ? value : resolved;
  }
  let missing = false;
  const text = value.replace(PLACEHOLDER, (placeholder, name) => {
    const resolved = readVariable(name);
    if (resolved !== undefined) return asText(resolved);
    missing = true;
    return placeholder;
  });
  return missing && !keepMissing ? undefined : text;
}
