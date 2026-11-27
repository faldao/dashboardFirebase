import React from "react";

const reasons = {
  guest_requested: "Solicitó atención de una persona",
  pending_management: "Gestión pendiente",
  conversation_closed: "Cierre de conversación",
};
const statuses = { pending: "Pendiente", in_progress: "En atención", resolved: "Resuelta" };
const notices = {
  pending_configuration: "El aviso está pendiente de envío.",
  sent: "WhatsApp aceptó el aviso.",
  uncertain: "No se pudo confirmar el envío del aviso.",
  rejected: "El aviso no se envió.",
  not_required: "No se requiere un aviso adicional.",
};
const replyStatuses = {
  pending_manual: "Pendiente de atención manual",
  pending_configuration: "El aviso al huésped está pendiente de envío.",
  sent: "WhatsApp aceptó el aviso al huésped.",
  uncertain: "No se confirmó el envío al huésped.",
  rejected: "El aviso al huésped no se envió.",
  not_required: "No se requiere un aviso al huésped.",
};
const text = value => typeof value === "string" ? value.trim() : "";
const label = (values, key, fallback) => Object.hasOwn(values, key) ? values[key] : fallback;
function dateView(value) {
  const date = value == null ? null : new Date(value);
  if (!date || !Number.isFinite(date.getTime()) || date.getTime() <= 0) return { dateTime: undefined, dateLabel: null };
  return { dateTime: date.toISOString(), dateLabel: date.toLocaleString("es-AR", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) };
}

export function handoffView(handoff) {
  if (!handoff || typeof handoff !== "object" || Array.isArray(handoff) || !/^[a-f0-9]{64}$/u.test(handoff.id || "")) return null;
  const replies = Array.isArray(handoff.replies) ? handoff.replies.filter(reply => reply && /^[a-f0-9]{64}$/u.test(reply.id || "") && text(reply.text)).slice(-5).map(reply => ({
    id: reply.id,
    text: text(reply.text).slice(0, 2000),
    property: text(reply.propertyLabel).slice(0, 240),
    units: Array.isArray(reply.unitLabels) ? [...new Set(reply.unitLabels.map(value => text(value).slice(0, 240)).filter(Boolean))] : [],
    guestStatus: label(replyStatuses, reply.guestStatus, "El estado del aviso al huésped está por actualizar."),
    ...dateView(reply.receivedAt),
  })) : [];
  return {
    reason: label(reasons, handoff.reason, "Atención de la conversación"),
    status: label(statuses, handoff.status, "Estado por actualizar"),
    statusClass: Object.hasOwn(statuses, handoff.status) ? handoff.status : "unknown",
    notification: label(notices, handoff.notificationStatus, "El estado del aviso está por actualizar."),
    summary: text(handoff.summary),
    properties: Array.isArray(handoff.propertyLabels) ? [...new Set(handoff.propertyLabels.map(text).filter(Boolean))] : [],
    replies,
    ...dateView(handoff.requestedAt),
  };
}

export function ConversationHandoffBadge({ handoff }) {
  const view = handoffView(handoff);
  if (!view) return null;
  return <span className={`conversation-handoff-badge is-${view.statusClass}`} title={view.reason}>{view.status === "Pendiente" ? "Atención pendiente" : view.status === "Resuelta" ? "Atención resuelta" : view.status}</span>;
}

export default function ConversationHandoff({ handoff, readOnly = false, onResolve, disabled = false, busy = false }) {
  const view = handoffView(handoff);
  if (!view) return null;
  return <section className={`conversation-handoff is-${view.statusClass}`} aria-label="Seguimiento de la conversación">
    <header className="conversation-handoff-heading"><h3>{view.reason}</h3><span className="conversation-handoff-status">{view.status}</span></header>
    <div className="conversation-handoff-metadata">{view.dateLabel && <time dateTime={view.dateTime}>{view.dateLabel}</time>}{view.properties.length > 0 && <span>{view.properties.join(" · ")}</span>}{readOnly && <span>Solo lectura</span>}</div>
    <p className="conversation-handoff-notification">{view.notification}</p>
    {view.replies.length > 0 && <section className="conversation-handoff-replies" aria-label="Respuestas del anfitrión"><h4>Respuestas del anfitrión</h4><ol>{view.replies.map(reply => <li key={reply.id}>
      {(reply.property || reply.units.length > 0) && <p className="conversation-handoff-reply-scope">{[reply.property, ...reply.units].filter(Boolean).join(" · ")}</p>}
      <p className="conversation-handoff-reply-text">{reply.text}</p>
      <p className="conversation-handoff-reply-state">{reply.guestStatus}</p>
      {reply.dateLabel && <time dateTime={reply.dateTime}>{reply.dateLabel}</time>}
    </li>)}</ol></section>}
    {view.summary ? <details className="conversation-handoff-summary"><summary>Ver resumen de la conversación</summary><p>{view.summary}</p></details> : <p className="conversation-handoff-no-summary">Todavía no hay un resumen disponible.</p>}
    {!readOnly && view.statusClass !== "resolved" && typeof onResolve === "function" && <footer className="conversation-handoff-actions"><button className="studio-button secondary" type="button" disabled={disabled || busy} onClick={onResolve}>{busy ? "Actualizando…" : "Marcar como resuelta"}</button></footer>}
  </section>;
}
