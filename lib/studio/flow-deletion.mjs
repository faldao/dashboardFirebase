import { getTargetFlowId } from "./flow-model.mjs";

export function getFlowDeletionReferences(flows, flowId) {
  const references = [];
  for (const source of flows) {
    if (source.id === flowId) continue;

    function collect(definition, version) {
      for (const step of Array.isArray(definition?.steps) ? definition.steps : []) {
        if (!step || typeof step !== "object" || Array.isArray(step)) continue;
        const targets = [step.defaultNextStepId, step.errorNextStepId,
          ...(Array.isArray(step.conditions) ? step.conditions : []).map((condition) => condition?.nextStepId)];
        if (!targets.some((target) => getTargetFlowId(target) === flowId)) continue;
        references.push({
          flowId: source.id,
          flowName: source.name || source.id,
          stepId: step.id,
          stepName: step.name || step.id,
          ...(version === undefined ? {} : { version }),
        });
      }
    }

    collect(source);
    for (const record of Array.isArray(source.versions) ? source.versions : []) {
      collect(record?.snapshot, record?.number);
    }
  }
  return references;
}

export function deleteFlowFromCatalog(flows, flowId) {
  const flow = flows.find((item) => item.id === flowId);
  if (!flow) throw new Error("El flujo que querés eliminar ya no existe.");

  const references = getFlowDeletionReferences(flows, flowId);
  if (references.length) {
    const first = references[0];
    const version = first.version === undefined ? "" : ` (versión ${first.version})`;
    const others = references.length === 2 ? " y otra conexión" : references.length > 2 ? ` y otras ${references.length - 1} conexiones` : "";
    throw new Error(`No se puede eliminar «${flow.name || flow.id}»: el paso «${first.stepName}» de «${first.flowName}»${version}${others} lo invoca. Quitá esas conexiones antes de eliminarlo.`);
  }

  return flows.filter((item) => item.id !== flowId);
}
