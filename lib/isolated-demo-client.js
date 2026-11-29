import { createClient } from "@supabase/supabase-js";
import { isVerifiedActiveDerivDemoConnection } from "./deriv-demo-connection.js";

const PRODUCTION_PROJECT_REF = "whcmrzdvaiqfmgvlfqxo";
const ISOLATED_DEMO_PROJECT_REF = "mexyezwhojjjzojvdfzl";
const METADATA_ONLY_TOKEN_MARKER = "ISOLATED_DEMO_METADATA_ONLY_NO_BROKER_TOKEN";

function projectRef(value) {
  try {
    const host = new URL(value).hostname;
    return host.endsWith(".supabase.co") ? host.slice(0, -".supabase.co".length) : null;
  } catch {
    return null;
  }
}

export function createIsolatedDemoClient(env = process.env) {
  const url = env.DEMO_SUPABASE_URL;
  const key = env.DEMO_SUPABASE_SERVICE_ROLE_KEY;
  const expectedRef = env.DEMO_SUPABASE_EXPECTED_PROJECT_REF;
  const actualRef = projectRef(url || "");

  if (!url || !key || key.length < 30 || !expectedRef) {
    throw new Error("Isolated DEMO Supabase URL, expected project ref and service-role key are required.");
  }
  if (actualRef !== expectedRef || actualRef !== ISOLATED_DEMO_PROJECT_REF || actualRef === PRODUCTION_PROJECT_REF) {
    throw new Error("Isolated DEMO Supabase project guard rejected the configured URL.");
  }

  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
}

/**
 * Mirror only the minimum identity and connection metadata the isolated
 * paper worker needs. Never copy the production encrypted broker token,
 * REAL account identifier, email, password, or user session.
 */
export async function syncDemoWorkerIdentity({ sourceDb, demoDb, userId, now = new Date().toISOString() }) {
  if (!sourceDb || !demoDb || typeof userId !== "string" || !userId) {
    throw new Error("Production client, isolated DEMO client and user ID are required.");
  }

  const [{ data: profile, error: profileError }, { data: connection, error: connectionError }] = await Promise.all([
    sourceDb.from("trader_profiles")
      .select("account_mode,max_risk_per_trade_pct,max_daily_loss_pct")
      .eq("user_id", userId).maybeSingle(),
    sourceDb.from("deriv_connections")
      .select("deriv_account_id,accounts,token_expires_at")
      .eq("user_id", userId).maybeSingle()
  ]);

  if (profileError) throw new Error("Could not load the production account mode for DEMO mirroring.");
  if (connectionError) throw new Error("Could not verify the production Deriv DEMO connection for mirroring.");

  if (!profile || profile.account_mode !== "DEMO") {
    // Fail closed before mirroring a non-DEMO account mode. The isolated
    // latch is authoritative for the worker and is never cleared by sync.
    const { error: latchError } = await demoDb.from("demo_paper_emergency_controls").upsert({
      user_id: userId,
      broker: "DERIV",
      broker_account_ref: "DEMO:" + userId,
      entries_blocked: true,
      updated_at: now
    }, { onConflict: "user_id,broker,broker_account_ref" });
    if (latchError) throw new Error("Could not block isolated DEMO entries for a non-DEMO account mode.");

    const { error: preferenceError } = await demoDb.from("demo_scalping_preferences")
      .update({ enabled: false, paper_execution_enabled: false, updated_at: now })
      .eq("user_id", userId);
    if (preferenceError) throw new Error("Could not disable isolated DEMO scalping consent for a non-DEMO account mode.");
  }

  if (!profile) {
    const { error } = await demoDb.from("trader_profiles").delete().eq("user_id", userId);
    if (error) throw new Error("Could not clear stale isolated DEMO profile metadata.");
  } else {
    const { error } = await demoDb.from("trader_profiles").upsert({
      user_id: userId,
      account_mode: profile.account_mode,
      max_risk_per_trade_pct: profile.max_risk_per_trade_pct,
      max_daily_loss_pct: profile.max_daily_loss_pct,
      real_trading_enabled: false,
      real_risk_acknowledged_at: null,
      updated_at: now
    }, { onConflict: "user_id" });
    if (error) throw new Error("Could not mirror the isolated DEMO account-mode profile.");
  }

  const selectedDemoAccountId = connection?.deriv_account_id || null;
  const verifiedConnection = connection ? { ...connection, demo_account_id: selectedDemoAccountId } : null;

  if (!isVerifiedActiveDerivDemoConnection(verifiedConnection, Date.parse(now))) {
    const { error } = await demoDb.from("deriv_connections").delete().eq("user_id", userId);
    if (error) throw new Error("Could not revoke stale isolated DEMO connection metadata.");
    return { profileMirrored: Boolean(profile), demoConnectionMirrored: false, brokerTokenCopied: false };
  }

  const approvedDemoAccount = connection.accounts.find(account =>
    account?.account_id === selectedDemoAccountId &&
    String(account.account_type || "").toLowerCase() === "demo" &&
    String(account.status || "active").toLowerCase() === "active"
  );
  const { error } = await demoDb.from("deriv_connections").upsert({
    user_id: userId,
    deriv_account_id: selectedDemoAccountId,
    demo_account_id: selectedDemoAccountId,
    real_account_id: null,
    encrypted_access_token: METADATA_ONLY_TOKEN_MARKER,
    token_type: "METADATA_ONLY",
    requested_scopes: [],
    accounts: [{
      account_id: approvedDemoAccount.account_id,
      account_type: "demo",
      status: "active"
    }],
    token_expires_at: connection.token_expires_at,
    connected_at: now,
    updated_at: now
  }, { onConflict: "user_id" });

  if (error) throw new Error("Could not mirror verified DEMO connection metadata.");
  return { profileMirrored: Boolean(profile), demoConnectionMirrored: true, brokerTokenCopied: false };
}

export const ISOLATED_DEMO_METADATA_ONLY_TOKEN_MARKER = METADATA_ONLY_TOKEN_MARKER;
