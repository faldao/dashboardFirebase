export function agentPath(agentId, section = "flujos", resourceId) {
  const base = `/agentes/${encodeURIComponent(agentId)}`;
  return `${base}${section ? `/${String(section).split("/").filter(Boolean).map(encodeURIComponent).join("/")}` : ""}${resourceId != null ? `/${encodeURIComponent(resourceId)}` : ""}`;
}
