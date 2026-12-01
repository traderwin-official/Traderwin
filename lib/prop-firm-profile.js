import { normalizePropFirmPolicy } from "./prop-firm-policy.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BROKER = /^[A-Z][A-Z0-9_]{1,31}$/;

export function normalizePropFirmProfileSubmission(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, reason: "INVALID_REQUEST" };
  const allowed = new Set(["brokerCode","brokerAccountRef","accountMode","firmName","programName","accountStage","rules","rulesSourceUrl","rulesTermsVersion"]);
  if (Object.keys(input).some(key => !allowed.has(key))) return { ok: false, reason: "UNSUPPORTED_FIELDS" };
  const brokerCode = typeof input.brokerCode === "string" ? input.brokerCode.trim().toUpperCase() : "";
  const brokerAccountRef = typeof input.brokerAccountRef === "string" ? input.brokerAccountRef.trim() : "";
  const accountMode = typeof input.accountMode === "string" ? input.accountMode.trim().toUpperCase() : "";
  const firmName = typeof input.firmName === "string" ? input.firmName.trim() : "";
  const programName = typeof input.programName === "string" ? input.programName.trim() : "";
  const accountStage = typeof input.accountStage === "string" ? input.accountStage.trim().toUpperCase() : "EVALUATION";
  const rulesSourceUrl = typeof input.rulesSourceUrl === "string" ? input.rulesSourceUrl.trim() : "";
  const rulesTermsVersion = typeof input.rulesTermsVersion === "string" ? input.rulesTermsVersion.trim() : "";
  if (!BROKER.test(brokerCode) || brokerAccountRef.length < 1 || brokerAccountRef.length > 120 ||
      !["DEMO","REAL"].includes(accountMode) || firmName.length < 2 || firmName.length > 80 ||
      programName.length < 1 || programName.length > 120 ||
      !["EVALUATION","VERIFICATION","FUNDED","OTHER"].includes(accountStage) ||
      !/^https:\/\/[A-Za-z0-9.-]+(?:\/[^\s]*)?$/.test(rulesSourceUrl) || rulesSourceUrl.length > 2048 ||
      rulesTermsVersion.length < 1 || rulesTermsVersion.length > 120) {
    return { ok: false, reason: "INVALID_PROFILE_FIELDS" };
  }
  const policy = normalizePropFirmPolicy(input.rules);
  if (!policy.ok || policy.policy.firmName !== firmName || policy.policy.accountMode !== accountMode) {
    return { ok: false, reason: "INVALID_OR_MISMATCHED_RULES" };
  }
  return { ok: true, profile: {
    brokerCode, brokerAccountRef, accountMode, firmName, programName, accountStage,
    policyRules: policy.policy, rulesSourceUrl, rulesTermsVersion
  }};
}

export function normalizePropFirmProfileReview(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, reason: "INVALID_REQUEST" };
  const allowed = new Set(["profileId","decision","note","sourceReviewed"]);
  if (Object.keys(input).some(key => !allowed.has(key))) return { ok: false, reason: "UNSUPPORTED_FIELDS" };
  const profileId = typeof input.profileId === "string" ? input.profileId.trim() : "";
  const decision = typeof input.decision === "string" ? input.decision.trim().toUpperCase() : "";
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (!UUID.test(profileId)) return { ok: false, reason: "INVALID_PROFILE_ID" };
  if (!["VERIFIED","REJECTED","SUSPENDED"].includes(decision)) return { ok: false, reason: "INVALID_DECISION" };
  if (note.length > 500) return { ok: false, reason: "INVALID_REVIEW_NOTE" };
  if (decision === "VERIFIED" && input.sourceReviewed !== true) {
    return { ok: false, reason: "CURRENT_RULES_SOURCE_REVIEW_CONFIRMATION_REQUIRED" };
  }
  if (decision === "VERIFIED" && note.length < 10) {
    return { ok: false, reason: "VERIFICATION_REVIEW_NOTE_REQUIRED" };
  }
  if (input.sourceReviewed !== undefined && typeof input.sourceReviewed !== "boolean") {
    return { ok: false, reason: "INVALID_SOURCE_REVIEW_CONFIRMATION" };
  }
  return { ok: true, review: { profileId, decision, note, sourceReviewed: input.sourceReviewed === true }};
}
