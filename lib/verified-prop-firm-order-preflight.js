import { normalizePropFirmPolicy } from "./prop-firm-policy.js";
import { preflightPropFirmOrder } from "./prop-firm-order-preflight.js";

const validText = value => typeof value === "string" && value.trim().length > 0;

/**
 * Load the only policy source that may authorize a prop-firm order: a
 * reviewer-verified profile for the exact authenticated account/program.
 * The caller must supply a server-only Supabase service-role client.
 * Browser-submitted policy objects are deliberately not accepted.
 */
export async function preflightVerifiedPropFirmOrder({
  db, brokerRegistry, scope, candidate, realAuthorization = null, now = Date.now()
} = {}) {
  if (!db || typeof db.from !== "function" ||
      !scope || !validText(scope.userId) || !validText(scope.broker) ||
      !validText(scope.accountRef) || !validText(scope.firmName) ||
      !validText(scope.programName) || !validText(scope.accountStage) ||
      !["DEMO", "REAL"].includes(scope.accountMode) ||
      !Number.isFinite(now)) {
    return { allowed: false, reasons: ["INVALID_PROP_FIRM_ACCOUNT_SCOPE"] };
  }

  let result;
  try {
    result = await db.from("prop_firm_account_profiles")
      .select("id,user_id,broker_code,broker_account_ref,account_mode,firm_name,program_name,account_stage,policy_rules,rules_source_url,rules_terms_version,status,rules_source_reviewed,reviewed_at,reviewed_by")
      .eq("user_id", scope.userId)
      .eq("broker_code", scope.broker)
      .eq("broker_account_ref", scope.accountRef)
      .eq("account_mode", scope.accountMode)
      .eq("firm_name", scope.firmName)
      .eq("program_name", scope.programName)
      .eq("account_stage", scope.accountStage)
      .eq("status", "VERIFIED")
      .maybeSingle();
  } catch {
    return { allowed: false, reasons: ["PROP_FIRM_PROFILE_LOOKUP_FAILED"] };
  }
  if (result?.error) return { allowed: false, reasons: ["PROP_FIRM_PROFILE_LOOKUP_FAILED"] };

  const profile = result?.data;
  if (!profile || profile.user_id !== scope.userId ||
      profile.broker_code !== scope.broker ||
      profile.broker_account_ref !== scope.accountRef ||
      profile.account_mode !== scope.accountMode ||
      profile.firm_name !== scope.firmName ||
      profile.program_name !== scope.programName ||
      profile.account_stage !== scope.accountStage ||
      profile.status !== "VERIFIED" || profile.rules_source_reviewed !== true ||
      !validText(profile.reviewed_by) ||
      !Number.isFinite(Date.parse(profile.reviewed_at || "")) ||
      !validText(profile.rules_terms_version) ||
      !validText(profile.rules_source_url) ||
      !profile.rules_source_url.startsWith("https://")) {
    return { allowed: false, reasons: ["VERIFIED_PROP_FIRM_PROFILE_REQUIRED"] };
  }

  const normalized = normalizePropFirmPolicy(profile.policy_rules);
  if (!normalized.ok || normalized.policy.firmName !== scope.firmName ||
      normalized.policy.accountMode !== scope.accountMode) {
    return { allowed: false, reasons: ["VERIFIED_PROP_FIRM_POLICY_INVALID"] };
  }

  return preflightPropFirmOrder({
    brokerRegistry, scope, policy: normalized.policy, candidate,
    realAuthorization, now
  });
}
