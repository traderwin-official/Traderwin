import { createClient } from "@supabase/supabase-js";
import { evaluateDerivConnectionStatus } from "../../lib/deriv-connection-status.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed." });
  }

  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return res.status(503).json({ error: "Server configuration incomplete." });
  }

  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Sign in is required." });
  }

  try {
    const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const { data: auth, error: authError } = await admin.auth.getUser(header.slice(7).trim());
    if (authError || !auth.user) {
      return res.status(401).json({ error: "Your login session is invalid." });
    }

    const { data, error } = await admin
      .from("deriv_connections")
      .select("deriv_account_id,accounts,token_expires_at,connected_at,updated_at")
      .eq("user_id", auth.user.id)
      .maybeSingle();

    if (error) {
      console.error("Deriv status lookup failed:", error.message);
      return res.status(503).json({ error: "Deriv connection status is temporarily unavailable." });
    }

    return res.status(200).json(evaluateDerivConnectionStatus(data ? { ...data, demo_account_id: data.deriv_account_id } : null));
  } catch (error) {
    console.error("Deriv status error:", error.message);
    return res.status(500).json({ error: "Could not check Deriv connection." });
  }
}
