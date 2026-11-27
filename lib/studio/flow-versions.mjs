import { copyJson } from "./model.mjs";

const historyOf = (flow) => Array.isArray(flow?.versions) ? flow.versions : [];
const isVersion = (number) => Number.isSafeInteger(number) && number > 0;

function versionRecord(flow, number) {
  if (!isVersion(number)) return null;
  return historyOf(flow).find((entry) => entry?.number === number &&
    entry.snapshot && typeof entry.snapshot === "object" && !Array.isArray(entry.snapshot)) ?? null;
}

function draftSnapshot(flow) {
  const { versions, productionVersion, draftVersion, status, exampleKey, ...draft } = flow;
  return copyJson(draft);
}

function sortedJson(value) {
  return JSON.stringify(value, (_, item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    const keys = Object.keys(item).sort();
    return Object.fromEntries(keys.map((key) => [key, item[key]]));
  });
}

function definitionJson(snapshot) {
  const { name, ...definition } = snapshot;
  return sortedJson(definition);
}

export function getDraftVersion(flow) {
  const latest = historyOf(flow).reduce((max, entry) =>
    isVersion(entry?.number) ? Math.max(max, entry.number) : max, 0);
  return latest + 1;
}

export function getFlowVersion(flow, number) {
  const record = versionRecord(flow, number);
  return record ? copyJson(record.snapshot) : null;
}

export function flowProductionVersion(flow) {
  return versionRecord(flow, flow?.productionVersion)?.number ?? null;
}

export function canSaveFlowVersion(flow) {
  const number = getDraftVersion(flow);
  const previous = versionRecord(flow, number - 1);
  return isVersion(number) && (!previous ||
    definitionJson(previous.snapshot) !== definitionJson(draftSnapshot(flow)));
}

export function publishFlowVersion(flow, { now = Date.now(), activate = true } = {}) {
  const number = getDraftVersion(flow);
  const savedAt = now instanceof Date ? now.getTime() : now;
  if (!isVersion(number) || !Number.isFinite(savedAt)) {
    throw new Error("No se pudo registrar la nueva versión del flujo.");
  }
  if (!canSaveFlowVersion(flow)) {
    throw new Error("El borrador coincide con la última versión guardada.");
  }

  return {
    ...flow,
    versions: [...historyOf(flow), { number, savedAt, snapshot: draftSnapshot(flow) }],
    productionVersion: activate ? number : flowProductionVersion(flow),
  };
}

export function activateFlowVersion(flow, number) {
  if (!versionRecord(flow, number)) throw new Error("La versión seleccionada no existe.");
  return { ...flow, productionVersion: number };
}

export function restoreFlowVersionAsDraft(flow, number) {
  const snapshot = getFlowVersion(flow, number);
  if (!snapshot) throw new Error("La versión seleccionada no existe.");
  return {
    ...snapshot,
    id: flow.id,
    name: flow.name,
    ...(Object.hasOwn(flow, "status") ? { status: flow.status } : {}),
    ...(Object.hasOwn(flow, "exampleKey") ? { exampleKey: flow.exampleKey } : {}),
    versions: historyOf(flow),
    productionVersion: flowProductionVersion(flow),
  };
}
