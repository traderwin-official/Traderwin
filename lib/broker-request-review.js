const ALLOWED_REVIEW_STATUSES = new Set(["REVIEWING", "NEEDS_BRIDGE", "REJECTED"]);

export function normalizeBrokerRequestReview(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, reason: "INVALID_REQUEST" };
  }
  const allowed = new Set(["requestId", "status", "note"]);
  if (Object.keys(input).some(key => !allowed.has(key))) {
    return { ok: false, reason: "UNSUPPORTED_FIELDS" };
  }
  const requestId = typeof input.requestId === "string" ? input.requestId.trim() : "";
  const status = typeof input.status === "string" ? input.status.trim().toUpperCase() : "";
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
    return { ok: false, reason: "INVALID_REQUEST_ID" };
  }
  if (!ALLOWED_REVIEW_STATUSES.has(status)) {
    return { ok: false, reason: "INVALID_REVIEW_STATUS" };
  }
  if (note.length > 500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(note)) {
    return { ok: false, reason: "INVALID_REVIEW_NOTE" };
  }
  return { ok: true, review: Object.freeze({ requestId, status, note }) };
}

export function parseBrokerRequestReviewers(value) {
  if (typeof value !== "string" || !value.trim()) return [];
  const ids = value.split(",").map(item => item.trim()).filter(Boolean);
  if (ids.some(id => !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))) {
    throw new TypeError("BROKER_REQUEST_REVIEWER_IDS contains an invalid user ID.");
  }
  return [...new Set(ids)];
}
