import { createClient } from "@supabase/supabase-js";
import { getServerSupabaseConfig } from "../../lib/server-supabase-config.js";
import { normalizeBrokerRequestReview, parseBrokerRequestReviewers } from "../../lib/broker-request-review.js";

const noStore = res => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
};

export default async function handler(req, res) {
  noStore(res);
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed." });
  }
  const { BROKER_REQUEST_REVIEWER_IDS } = process.env;
  const supabase = getServerSupabaseConfig();
  if (!supabase.ok) {
    return res.status(503).json({ error: "Broker request review is not configured." });
  }
  const bearer = req.headers.authorization || "";
  if (!bearer.startsWith("Bearer ") || !bearer.slice(7).trim()) {
    return res.status(401).json({ error: "Sign in is required." });
  }

  try {
    const reviewers = parseBrokerRequestReviewers(BROKER_REQUEST_REVIEWER_IDS);
    if (!reviewers.length) return res.status(503).json({ error: "No broker request reviewers are configured." });
    const normalized = normalizeBrokerRequestReview(
      typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {})
    );
    if (!normalized.ok) return res.status(400).json({ error: normalized.reason });

    const db = createClient(supabase.url, supabase.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const { data: auth, error: authError } = await db.auth.getUser(bearer.slice(7).trim());
    if (authError || !auth.user) return res.status(401).json({ error: "Your login session is invalid." });
    if (!reviewers.includes(auth.user.id)) return res.status(403).json({ error: "You are not authorized to review broker requests." });

    const review = normalized.review;
    const { data, error } = await db.from("broker_connection_requests")
      .update({
        status: review.status,
        review_note: review.note || null,
        reviewed_by: auth.user.id,
        reviewed_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      })
      .eq("id", review.requestId)
      .in("status", ["REQUESTED", "REVIEWING", "NEEDS_BRIDGE"])
      .select("id,broker_brand,adapter_code,transport,account_mode,server_name,status,review_note,reviewed_at,created_at")
      .maybeSingle();

    if (error) {
      console.error("Broker request review failed:", error.message);
      return res.status(503).json({ error: "Could not update the broker setup request." });
    }
    if (!data) return res.status(409).json({ error: "Request not found or no longer reviewable." });
    return res.status(200).json({
      ok: true,
      request: data,
      connectionVerified: false,
      liveTradingEnabled: false,
      note: "Request status updated. This does not verify or connect a broker account and does not enable trading."
    });
  } catch (error) {
    console.error("Broker request review error:", error?.message || "Unknown error");
    return res.status(400).json({ error: "Could not process the broker request review safely." });
  }
}
