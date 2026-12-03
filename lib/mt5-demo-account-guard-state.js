const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH_RE = /^[0-9a-f]{64}$/;
const positive = value => typeof value === "number" && Number.isFinite(value) && value > 0;
const finite = value => typeof value === "number" && Number.isFinite(value);
const validDate = value => typeof value === "string" && Number.isFinite(Date.parse(value));

/**
 * Persists MT5 DEMO guard state using the service-role-only atomic RPC.
 * The caller must provide broker-history evidence for the broker-day opening
 * balance; current balance alone is deliberately insufficient.
 */
export function createMt5DemoAccountGuardStateRepository({ db, now = () => Date.now() } = {}) {
  if (!db || typeof db.rpc !== "function" || typeof now !== "function") {
    throw new TypeError("A service-role Supabase client and clock are required.");
  }

  return Object.freeze({
    async recordVerifiedSnapshot({ userId, scope, dayKey, brokerLogin, brokerServer,
      baseline, snapshot } = {}) {
      if (!UUID_RE.test(String(userId || "")) ||
          !UUID_RE.test(String(scope?.accountRef || "")) ||
          scope?.broker !== "MT5" || scope?.accountMode !== "DEMO" ||
          !/^\\d{4}-\\d{2}-\\d{2}$/.test(String(dayKey || "")) ||
          typeof brokerLogin !== "string" || !/^\\d{3,24}$/.test(brokerLogin) ||
          typeof brokerServer !== "string" || brokerServer.trim().length < 2 ||
          brokerServer.length > 128 || /[\\x00-\\x1f\\x7f]/.test(brokerServer)) {
        throw new TypeError("Exact owner-matched MT5 DEMO account identity is required.");
      }
      if (!baseline || baseline.source !== "MT5_ACCOUNT_HISTORY" ||
          baseline.historyComplete !== true || !validDate(baseline.dayStartAt) ||
          !positive(baseline.dayStartBalance) || !validDate(baseline.historyFrom) ||
          !validDate(baseline.historyThrough) ||
          Date.parse(baseline.historyFrom) > Date.parse(baseline.dayStartAt) ||
          Date.parse(baseline.historyThrough) < Date.parse(snapshot?.asOf || "") ||
          !HASH_RE.test(String(baseline.evidenceSha256 || ""))) {
        throw new TypeError("A complete broker account-history proof of the day-start balance is required.");
      }
      if (!snapshot || !validDate(snapshot.asOf) ||
          !finite(snapshot.botFloatingProfitUsd) ||
          !HASH_RE.test(String(snapshot.evidenceSha256 || ""))) {
        throw new TypeError("A timestamped, hashed MT5 DEMO bot-position snapshot is required.");
      }
      const observedNow = now();
      const snapshotMs = Date.parse(snapshot.asOf);
      if (!finite(observedNow) || snapshotMs > observedNow + 1000 ||
          observedNow - snapshotMs > 5000) {
        throw new TypeError("MT5 DEMO guard snapshot is stale or future-dated.");
      }
      const args = {
        p_user_id: userId,
        p_account_ref: scope.accountRef,
        p_day_key: dayKey,
        p_broker_login: brokerLogin,
        p_broker_server: brokerServer,
        p_day_start_at: baseline.dayStartAt,
        p_day_start_balance: baseline.dayStartBalance,
        p_baseline_source: baseline.source,
        p_baseline_history_complete: baseline.historyComplete,
        p_baseline_history_from: baseline.historyFrom,
        p_baseline_history_through: baseline.historyThrough,
        p_baseline_evidence_sha256: baseline.evidenceSha256,
        p_bot_floating_profit_usd: snapshot.botFloatingProfitUsd,
        p_snapshot_at: snapshot.asOf,
        p_snapshot_evidence_sha256: snapshot.evidenceSha256
      };
      const { data, error } = await db.rpc("mt5_update_demo_account_guard_state", args);
      if (error || !Array.isArray(data) || data.length !== 1) {
        throw new Error("MT5_DEMO_GUARD_STATE_PERSISTENCE_FAILED");
      }
      const row = data[0];
      if (row.account_ref !== scope.accountRef || row.user_id !== userId ||
          row.day_key !== dayKey || row.broker_login !== brokerLogin ||
          row.broker_server !== brokerServer ||
          Number(row.day_start_balance) !== baseline.dayStartBalance ||
          row.baseline_evidence_sha256 !== baseline.evidenceSha256 ||
          !finite(Number(row.peak_bot_floating_profit_usd)) ||
          !validDate(row.last_snapshot_at) ||
          row.last_snapshot_evidence_sha256 !== snapshot.evidenceSha256) {
        throw new Error("MT5_DEMO_GUARD_STATE_RETURNED_IDENTITY_MISMATCH");
      }
      return Object.freeze({
        accountRef: row.account_ref,
        dayKey: row.day_key,
        expectedDayKey: dayKey,
        dayStartBalance: Number(row.day_start_balance),
        peakBotFloatingProfitUsd: Number(row.peak_bot_floating_profit_usd),
        baselineEvidenceSha256: row.baseline_evidence_sha256,
        lastSnapshotAt: row.last_snapshot_at,
        lastSnapshotEvidenceSha256: row.last_snapshot_evidence_sha256
      });
    }
  });
}
