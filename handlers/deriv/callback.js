
import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { createIsolatedDemoClient, syncDemoWorkerIdentity } from "../../lib/isolated-demo-client.js";
import { normalizeVerifiedDerivAccounts, selectUnambiguousAccountId } from "../../lib/deriv-accounts.js";
import { encryptToken } from "../../lib/encryption.js";
import { getDerivDisconnectScalpingPatch } from "../../lib/deriv-disconnect.js";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).send("Method not allowed");
  }

  const {
    DERIV_CLIENT_ID,
    DERIV_REDIRECT_URI,
    DERIV_OAUTH_SECRET,
    TOKEN_ENCRYPTION_KEY,
    SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY
  } = process.env;

  const cookie = req.headers.cookie || "";
  const match = cookie.match(/(?:^|;\s*)deriv_oauth=([^;]+)/);

  const clearCookie = () => {
    res.setHeader(
      "Set-Cookie",
      "deriv_oauth=; HttpOnly; Secure; SameSite=Lax; Path=/api/deriv; Max-Age=0"
    );
  };

  const finish = (status) => {
    clearCookie();
    res.setHeader("Cache-Control", "no-store");
    return res.redirect(303, "/?deriv=" + status);
  };

  let stage = "configuration";
  try {
    if (
      !DERIV_CLIENT_ID ||
      !DERIV_REDIRECT_URI ||
      !DERIV_OAUTH_SECRET ||
      !TOKEN_ENCRYPTION_KEY ||
      !SUPABASE_URL ||
      !SUPABASE_SERVICE_ROLE_KEY
    ) {
      console.error("Deriv callback configuration incomplete.");
      return finish("error");
    }

    if (!match) {
      return finish("error");
    }

    const cookieValue = decodeURIComponent(match[1]);
    const separator = cookieValue.lastIndexOf(".");

    if (separator === -1) {
      return finish("error");
    }

    const payload = cookieValue.slice(0, separator);
    const signature = cookieValue.slice(separator + 1);

    const expected = crypto
      .createHmac("sha256", DERIV_OAUTH_SECRET)
      .update(payload)
      .digest();

    const received = Buffer.from(signature, "base64url");

    if (
      received.length !== expected.length ||
      !crypto.timingSafeEqual(received, expected)
    ) {
      return finish("error");
    }

    const session = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8")
    );

    if (
      !session.userId ||
      !session.state ||
      !session.verifier ||
      !Number.isFinite(session.expires) ||
      session.expires < Date.now()
    ) {
      return finish("error");
    }

    const { code, state, error } = req.query;

    if (error) {
      return finish("cancelled");
    }

    if (
      typeof code !== "string" ||
      typeof state !== "string" ||
      state !== session.state
    ) {
      return finish("error");
    }

    stage = "deriv_token_exchange";
    const tokenResponse = await fetch(
      "https://auth.deriv.com/oauth2/token",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: DERIV_CLIENT_ID,
          code,
          code_verifier: session.verifier,
          redirect_uri: DERIV_REDIRECT_URI
        }),
        signal: AbortSignal.timeout(15000)
      }
    );

    const tokenData = await tokenResponse.json().catch(() => ({}));

    if (!tokenResponse.ok || typeof tokenData.access_token !== "string" || tokenData.access_token.length === 0 ||
        !Number.isFinite(Number(tokenData.expires_in)) || Number(tokenData.expires_in) <= 0) {
      console.error("Deriv token exchange failed or returned no valid expiry.");
      return finish("error");
    }

    // Verify the user's actual Deriv accounts before marking the connection complete.
    stage = "deriv_account_discovery";
    const accountsResponse = await fetch("https://api.derivws.com/trading/v1/options/accounts", {
      headers: { Authorization: "Bearer " + tokenData.access_token, Accept: "application/json" },
      signal: AbortSignal.timeout(15000)
    });
    const accountsPayload = await accountsResponse.json().catch(() => ({}));
    const accounts = normalizeVerifiedDerivAccounts(accountsPayload);
    if (!accountsResponse.ok || !accounts.some((account) => account.account_type === "demo" && account.status === "active")) {
      console.error("Deriv account verification failed or no active DEMO account was returned.");
      return finish("error");
    }

    // Never silently choose between multiple DEMO accounts. The member must
    // select one through the authenticated DEMO-only account picker.
    const demoAccountId = selectUnambiguousAccountId(accounts, "demo");
    const realAccountId = selectUnambiguousAccountId(accounts, "real");

    stage = "token_encryption";
    const encryptedToken = encryptToken(tokenData.access_token);
    const tokenExpiresAt = new Date(Date.now() + Number(tokenData.expires_in) * 1000).toISOString();

    stage = "supabase_save";
    const supabase = createClient(
      SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY,
      {
        auth: {
          persistSession: false,
          autoRefreshToken: false
        }
      }
    );

    const demoDb = createIsolatedDemoClient();

    // Every fresh OAuth authorization is a reconnect boundary. Revoke the
    // previous session's feed and automatic-entry consent before saving the
    // new token, so expired/replaced credentials cannot silently resume a bot.
    stage = "reset_scalping_consent";
    const { error: preferenceResetError } = await demoDb
      .from("demo_scalping_preferences")
      .update(getDerivDisconnectScalpingPatch())
      .eq("user_id", session.userId);

    if (preferenceResetError) {
      console.error("Deriv reconnect preference reset failed:", preferenceResetError.message);
      return finish("error");
    }

    const { error: saveError } = await supabase
      .from("deriv_connections")
      .upsert(
        {
          user_id: session.userId,
          deriv_account_id: demoAccountId,
          demo_account_id: demoAccountId,
          real_account_id: realAccountId,
          token_expires_at: tokenExpiresAt,
          encrypted_access_token: encryptedToken,
          token_type: typeof tokenData.token_type === "string" ? tokenData.token_type : "Bearer",
          requested_scopes: ["trade", "account_manage"],
          accounts,
          connected_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        },
        {
          onConflict: "user_id"
        }
      );

    if (saveError) {
      console.error("Deriv connection save failed.");
      return finish("error");
    }

    await syncDemoWorkerIdentity({ sourceDb: supabase, demoDb, userId: session.userId });
    return finish("connected");

  } catch (error) {
    console.error("Deriv callback processing failed:", {
      stage,
      name: error?.name || null,
      message: error?.message || "unknown_error"
    });

    return finish("error");
  }
}
