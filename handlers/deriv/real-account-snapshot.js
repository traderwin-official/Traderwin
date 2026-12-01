import { createClient } from "@supabase/supabase-js";
import { decryptToken } from "../../lib/encryption.js";
import { normalizeVerifiedDerivAccounts } from "../../lib/deriv-accounts.js";
import {
  normalizeDerivBalanceResponse,
  normalizeDerivPortfolioResponse,
  normalizeDerivOpenContractValuation,
  buildDerivAccountSnapshot
} from "../../lib/deriv/account-snapshot.js";
import { calculateDerivOptionsOpenStakeRisk } from "../../lib/deriv/options-portfolio-risk.js";
import { fetchAccountScopedWsSnapshot } from "../../lib/deriv/account-snapshot-websocket.js";

const noStore = res => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
};
async function readJson(response) { return response.json().catch(() => ({})); }

export default async function handler(req, res) {
  noStore(res);
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed." });
  }
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, TOKEN_ENCRYPTION_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !TOKEN_ENCRYPTION_KEY) {
    return res.status(503).json({ error: "Secure REAL account monitoring is not configured." });
  }
  const bearer = req.headers.authorization || "";
  if (!bearer.startsWith("Bearer ") || !bearer.slice(7).trim()) {
    return res.status(401).json({ error: "Sign in is required." });
  }
  const requestedAccountId = typeof req.query?.account_id === "string" ? req.query.account_id.trim() : "";
  if (!requestedAccountId || requestedAccountId.length > 128) {
    return res.status(400).json({ error: "Provide the exact registered REAL Deriv account ID." });
  }
  try {
    const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const { data: auth, error: authError } = await db.auth.getUser(bearer.slice(7).trim());
    if (authError || !auth.user) return res.status(401).json({ error: "Your login session is invalid." });

    const [{ data: connection, error: connectionError }, { data: deriv, error: derivError }] = await Promise.all([
      db.from("broker_connections")
        .select("provider,external_account_id,account_mode,connection_status,verified_at,last_verified_at,capabilities")
        .eq("user_id", auth.user.id).eq("provider", "DERIV").eq("external_account_id", requestedAccountId).eq("account_mode", "REAL")
        .eq("connection_status", "CONNECTED").maybeSingle(),
      db.from("deriv_connections")
        .select("encrypted_access_token,token_expires_at")
        .eq("user_id", auth.user.id).maybeSingle()
    ]);
    if (connectionError || derivError) return res.status(503).json({ error: "Could not load the verified REAL account connection." });
    if (!connection?.external_account_id || !deriv?.encrypted_access_token) {
      return res.status(409).json({ error: "Register a verified Deriv REAL account before monitoring it." });
    }
    const expiry = Date.parse(deriv.token_expires_at || "");
    if (!Number.isFinite(expiry) || expiry <= Date.now()) {
      return res.status(409).json({ error: "Deriv authorization expired. Reconnect before monitoring the REAL account." });
    }

    const token = decryptToken(deriv.encrypted_access_token);
    const accountsResponse = await fetch("https://api.derivws.com/trading/v1/options/accounts", {
      headers: { Authorization: "Bearer " + token, Accept: "application/json" },
      signal: AbortSignal.timeout(10000)
    });
    const accountsPayload = await readJson(accountsResponse);
    if (!accountsResponse.ok) return res.status(accountsResponse.status === 401 ? 409 : 503)
      .json({ error: "Deriv could not re-verify the REAL account." });
    const accountId = connection.external_account_id;
    const verified = normalizeVerifiedDerivAccounts(accountsPayload).find(item =>
      item.account_id === accountId && item.account_type === "real" && item.status === "active"
    );
    if (!verified) return res.status(403).json({ error: "Deriv no longer verifies this account as active REAL." });

    const otpResponse = await fetch(
      "https://api.derivws.com/trading/v1/options/accounts/" + encodeURIComponent(accountId) + "/otp",
      { method: "POST", headers: { Authorization: "Bearer " + token, Accept: "application/json" }, signal: AbortSignal.timeout(10000) }
    );
    const otpPayload = await readJson(otpResponse);
    const wsUrl = otpPayload?.data?.url;
    if (!otpResponse.ok || typeof wsUrl !== "string") return res.status(503).json({ error: "Could not open the authenticated REAL account session." });
    let parsed;
    try { parsed = new URL(wsUrl); } catch { parsed = null; }
    if (!parsed || parsed.protocol !== "wss:" || parsed.hostname !== "api.derivws.com" ||
        parsed.pathname !== "/trading/v1/options/ws/real" || !parsed.searchParams.has("otp")) {
      return res.status(502).json({ error: "Deriv returned an invalid REAL WebSocket endpoint." });
    }

    const raw = await fetchAccountScopedWsSnapshot(parsed.toString());
    const receivedAt = new Date().toISOString();
    const balance = normalizeDerivBalanceResponse(raw.balance, accountId, receivedAt);
    const portfolio = normalizeDerivPortfolioResponse(raw.portfolio, accountId, receivedAt);
    if (!balance.ok || !portfolio.ok || !Array.isArray(raw.valuations) || raw.valuations.length !== portfolio.contracts.length) {
      return res.status(502).json({ error: "Deriv returned incomplete or mismatched REAL account data." });
    }
    const now = Date.now();
    const valuations = raw.valuations.map((payload, index) =>
      normalizeDerivOpenContractValuation(payload, portfolio.contracts[index]?.contractId, { now, maxAgeSeconds: 30 })
    );
    if (valuations.some(item => item.ok !== true)) return res.status(502).json({ error: "Deriv returned stale or mismatched REAL position valuation." });
    const snapshot = buildDerivAccountSnapshot({
      balance, portfolio, valuations, expectedAccountId: accountId, accountMode: "REAL", now, maxAgeMs: 15000
    });
    if (!snapshot.ok) return res.status(502).json({ error: "REAL account snapshot failed freshness or consistency checks." });
    const risk = calculateDerivOptionsOpenStakeRisk(snapshot);
    if (!risk.ok) return res.status(502).json({ error: "REAL open-position risk data is incomplete." });

    // This endpoint reads Deriv OPTIONS contracts, not forex/CFD positions.
    // A USD options snapshot must never satisfy the platform's generic REAL
    // trading valuation gate for a forex/CFD execution adapter.
    const optionsUsdVerified = snapshot.currency === "USD";
    const verifiedAt = new Date().toISOString();
    const previous = connection.capabilities && typeof connection.capabilities === "object" ? connection.capabilities : {};
    const { error: updateError } = await db.from("broker_connections").update({
      account_currency: snapshot.currency,
      last_verified_at: verifiedAt,
      capabilities: {
        ...previous,
        accountDiscoveryVerified: true,
        realPortfolioReadVerified: true,
        liveValuationVerified: false,
        verifiedUsdValuation: false,
        realOptionsValuationVerified: optionsUsdVerified,
        liveOrdersEnabled: false
      },
      updated_at: verifiedAt
    }).eq("user_id", auth.user.id).eq("provider", "DERIV")
      .eq("external_account_id", accountId).eq("account_mode", "REAL");
    if (updateError) return res.status(503).json({ error: "Could not persist the REAL valuation verification result." });

    return res.status(200).json({
      account: {
        account_id: snapshot.accountId, account_mode: "REAL", balance: snapshot.balance,
        currency: snapshot.currency, open_contract_count: snapshot.openContractCount,
        open_contracts: snapshot.openContracts, balance_as_of: snapshot.balanceAsOf,
        portfolio_as_of: snapshot.portfolioAsOf, source: snapshot.source,
        open_stake_at_risk: risk.openStakeAtRisk,
        open_unrealized_profit: risk.openUnrealizedProfit,
        open_stake_risk_ratio: risk.balanceRatio, risk_basis: risk.riskBasis,
        options_usd_valuation_verified: optionsUsdVerified,
        live_fx_usd_valuation_verified: false
      },
      live_execution_enabled: false,
      execution_authorized: false,
      note: optionsUsdVerified
        ? "Deriv REAL options-account valuation is read-only and USD-denominated. It does not verify forex/CFD valuation; generic REAL trading authorization and live orders remain blocked."
        : "Deriv REAL options-account valuation is read-only in its native currency. USD conversion is not verified; generic REAL trading authorization and live orders remain blocked."
    });
  } catch (error) {
    console.error("Deriv REAL account snapshot failed:", { name: error?.name || null, message: error?.message || null });
    return res.status(503).json({ error: "Could not obtain a trusted read-only Deriv REAL account snapshot." });
  }
}
