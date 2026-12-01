import { createClient } from "@supabase/supabase-js";
import { getServerSupabaseConfig } from "../../lib/server-supabase-config.js";
import { decryptToken } from "../../lib/encryption.js";
import { normalizeVerifiedDerivAccounts } from "../../lib/deriv-accounts.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed." });
  }
  const supabase = getServerSupabaseConfig();
  const { TOKEN_ENCRYPTION_KEY } = process.env;
  if (!supabase.ok || !TOKEN_ENCRYPTION_KEY) {
    return res.status(503).json({ error: "Secure Deriv account verification is not configured." });
  }
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ") || !header.slice(7).trim()) {
    return res.status(401).json({ error: "Sign in is required." });
  }
  const accountId = req.body?.account_id;
  if (typeof accountId !== "string" || !accountId.trim() || accountId.length > 128) {
    return res.status(400).json({ error: "Choose a valid REAL Deriv account." });
  }

  try {
    const admin = createClient(supabase.url, supabase.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const { data: auth, error: authError } = await admin.auth.getUser(header.slice(7).trim());
    if (authError || !auth.user) return res.status(401).json({ error: "Your login session is invalid." });

    const { data: saved, error: lookupError } = await admin.from("deriv_connections")
      .select("encrypted_access_token,token_expires_at")
      .eq("user_id", auth.user.id).maybeSingle();
    if (lookupError) return res.status(503).json({ error: "Could not load your secure Deriv connection." });
    if (!saved?.encrypted_access_token) return res.status(404).json({ error: "Connect Deriv before selecting a REAL account." });

    const expiresAt = Date.parse(saved.token_expires_at || "");
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      return res.status(409).json({ error: "Deriv authorization expired. Reconnect before selecting a REAL account." });
    }

    const accessToken = decryptToken(saved.encrypted_access_token);
    const response = await fetch("https://api.derivws.com/trading/v1/options/accounts", {
      headers: { Authorization: "Bearer " + accessToken, Accept: "application/json" },
      signal: AbortSignal.timeout(12000)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      return res.status(response.status === 401 ? 409 : 503).json({
        error: response.status === 401
          ? "Deriv authorization expired. Reconnect to refresh your account verification."
          : "Deriv could not verify the account list right now."
      });
    }
    const account = normalizeVerifiedDerivAccounts(payload).find(item =>
      item.account_id === accountId && item.account_type === "real" && item.status === "active"
    );
    if (!account) {
      return res.status(403).json({ error: "That account is not currently verified by Deriv as an active REAL account." });
    }

    const verifiedAt = new Date().toISOString();
    const { error: saveError } = await admin.from("broker_connections").upsert({
      user_id: auth.user.id,
      provider: "DERIV",
      broker_brand: "Deriv",
      transport: "API",
      external_account_id: account.account_id,
      account_label: "Deriv REAL · " + account.account_id,
      account_mode: "REAL",
      connection_status: "CONNECTED",
      verified_at: verifiedAt,
      last_verified_at: verifiedAt,
      account_currency: account.currency,
      server_name: account.group,
      capabilities: {
        accountDiscoveryVerified: true,
        liveOrdersEnabled: false,
        liveValuationVerified: false
      },
      updated_at: verifiedAt
    }, { onConflict: "user_id,provider,external_account_id" });
    if (saveError) {
      console.error("Deriv REAL account registration failed:", { code: saveError.code || null });
      return res.status(503).json({ error: "Could not securely register the verified REAL account." });
    }

    return res.status(200).json({
      ok: true,
      account: {
        provider: "DERIV",
        accountId: account.account_id,
        accountMode: "REAL",
        currency: account.currency,
        verifiedAt
      },
      liveExecutionEnabled: false,
      message: account.currency === "USD"
        ? "Deriv REAL account verified and registered. Live orders remain locked pending subscription, release approval, verified valuation and execution tests."
        : "Deriv REAL account verified and registered. Live orders remain locked; USD-normalized valuation support is required for this account currency."
    });
  } catch (error) {
    console.error("Deriv REAL account selection failed:", error?.message || "Unknown error");
    return res.status(503).json({ error: "Could not verify and register the REAL Deriv account safely." });
  }
}
