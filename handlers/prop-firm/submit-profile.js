import { createClient } from "@supabase/supabase-js";
import { getServerSupabaseConfig } from "../../lib/server-supabase-config.js";
import { normalizePropFirmProfileSubmission } from "../../lib/prop-firm-profile.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ error: "Method not allowed." }); }
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) return res.status(503).json({ error: "Prop-firm profile service is not configured." });
  const bearer = req.headers.authorization || "";
  if (!bearer.startsWith("Bearer ") || !bearer.slice(7).trim()) return res.status(401).json({ error: "Sign in is required." });
  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const normalized = normalizePropFirmProfileSubmission(body);
    if (!normalized.ok) return res.status(400).json({ error: normalized.reason });
    const db = createClient(supabase.url, supabase.serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: auth, error: authError } = await db.auth.getUser(bearer.slice(7).trim());
    if (authError || !auth.user) return res.status(401).json({ error: "Your login session is invalid." });
    const p = normalized.profile;
    const { data, error } = await db.from("prop_firm_account_profiles").upsert({
      user_id: auth.user.id, broker_code: p.brokerCode, broker_account_ref: p.brokerAccountRef,
      account_mode: p.accountMode, firm_name: p.firmName, program_name: p.programName,
      account_stage: p.accountStage, policy_rules: p.policyRules, rules_source_url: p.rulesSourceUrl,
      rules_terms_version: p.rulesTermsVersion, status: "PENDING", rules_source_reviewed: false, reviewed_at: null,
      reviewed_by: null, review_note: null
    }, { onConflict: "user_id,broker_code,broker_account_ref,account_mode,firm_name,program_name,account_stage" })
      .select("id,broker_code,broker_account_ref,account_mode,firm_name,program_name,account_stage,status,submitted_at")
      .single();
    if (error || !data) { console.error("Prop-firm profile submission failed:", error?.message); return res.status(503).json({ error: "Could not save the profile for review." }); }
    return res.status(200).json({ ok: true, profile: data, tradingEnabled: false, note: "Profile submitted for review. It is not verified and cannot authorize trading." });
  } catch (error) {
    console.error("Prop-firm profile submission error:", error?.message || "Unknown error");
    return res.status(400).json({ error: "Could not process the profile safely." });
  }
}
