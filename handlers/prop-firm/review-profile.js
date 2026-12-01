import { createClient } from "@supabase/supabase-js";
import { getServerSupabaseConfig } from "../../lib/server-supabase-config.js";
import { normalizePropFirmPolicy } from "../../lib/prop-firm-policy.js";
import { normalizePropFirmProfileReview, } from "../../lib/prop-firm-profile.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ error: "Method not allowed." }); }
  const { PROP_FIRM_PROFILE_REVIEWER_IDS } = process.env;
  const supabase = getServerSupabaseConfig();
  if (!supabase.ok) return res.status(503).json({ error: "Profile review is not configured." });
  const bearer = req.headers.authorization || "";
  if (!bearer.startsWith("Bearer ") || !bearer.slice(7).trim()) return res.status(401).json({ error: "Sign in is required." });
  try {
    const reviewers = (PROP_FIRM_PROFILE_REVIEWER_IDS || "").split(",").map(v => v.trim()).filter(Boolean);
    if (!reviewers.length || reviewers.some(id => !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))) return res.status(503).json({ error: "Authorized profile reviewers are not configured." });
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const normalized = normalizePropFirmProfileReview(body);
    if (!normalized.ok) return res.status(400).json({ error: normalized.reason });
    const db = createClient(supabase.url, supabase.serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: auth, error: authError } = await db.auth.getUser(bearer.slice(7).trim());
    if (authError || !auth.user) return res.status(401).json({ error: "Your login session is invalid." });
    if (!reviewers.includes(auth.user.id)) return res.status(403).json({ error: "You are not authorized to review prop-firm profiles." });
    const review = normalized.review;
    const { data: current, error: readError } = await db.from("prop_firm_account_profiles")
      .select("id,firm_name,account_mode,policy_rules,status,rules_source_url,rules_terms_version")
      .eq("id", review.profileId).maybeSingle();
    if (readError) return res.status(503).json({ error: "Could not load the profile for review." });
    if (!current || current.status !== "PENDING") return res.status(409).json({ error: "Profile not found or no longer pending." });
    if (review.decision === "VERIFIED") {
      const policy = normalizePropFirmPolicy(current.policy_rules);
      if (!policy.ok || policy.policy.firmName !== current.firm_name || policy.policy.accountMode !== current.account_mode ||
          !current.rules_source_url.startsWith("https://") || !current.rules_terms_version) {
        return res.status(409).json({ error: "Profile rules or terms provenance failed validation." });
      }
    }
    const now = new Date().toISOString();
    const { data, error } = await db.from("prop_firm_account_profiles").update({
      status: review.decision, reviewed_by: auth.user.id, reviewed_at: now,
      rules_source_reviewed: review.sourceReviewed, review_note: review.note || null
    }).eq("id", review.profileId).eq("status", "PENDING")
      .select("id,firm_name,program_name,account_mode,status,reviewed_at")
      .maybeSingle();
    if (error) { console.error("Prop-firm profile review failed:", error.message); return res.status(503).json({ error: "Could not save the review decision." }); }
    if (!data) return res.status(409).json({ error: "Profile changed during review; reload and retry." });
    return res.status(200).json({ ok: true, profile: data, tradingEnabled: false, note: "Review decision saved. This alone does not connect a broker or enable order execution." });
  } catch (error) {
    console.error("Prop-firm profile review error:", error?.message || "Unknown error");
    return res.status(400).json({ error: "Could not process the review safely." });
  }
}
