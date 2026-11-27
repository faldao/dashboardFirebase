export const DOMAINS = ["other", "checkin", "checkout", "property_info", "apartment_info", "services", "change_request", "cancel_request", "human_support"];
export const PHASES = ["intent", "extract", "context", "action", "respond", "resume", "render_identification", "knowledge_resume"];
export const PRIVATE_DOMAINS = new Set(["checkin", "checkout", "change_request", "cancel_request"]);
export const REQUEST_DOMAINS = new Set(["checkin", "checkout", "services", "change_request", "cancel_request", "human_support"]);
