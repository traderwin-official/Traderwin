import test from "node:test";
import assert from "node:assert/strict";
import { resolveMt5LicenseDatabaseConfig } from "../lib/mt5-license-database.js";

const ref = "mexyezwhojjjzojvdfzl";
const demo = {
  VERCEL_ENV: "preview",
  DEMO_SUPABASE_URL: `https://${ref}.supabase.co`,
  DEMO_SUPABASE_SERVICE_ROLE_KEY: "isolated-demo-service-role",
  DEMO_SUPABASE_EXPECTED_PROJECT_REF: ref,
  SUPABASE_URL: "https://production-project.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "production-service-role"
};

test("preview license database uses only the explicitly isolated DEMO project", () => {
  const result = resolveMt5LicenseDatabaseConfig(demo);
  assert.equal(result.ok, true);
  assert.equal(result.url, demo.DEMO_SUPABASE_URL);
  assert.equal(result.serviceRoleKey, demo.DEMO_SUPABASE_SERVICE_ROLE_KEY);
  assert.equal(result.projectRef, ref);
  assert.equal(result.isolated, true);
});

test("preview refuses to fall back to production when isolated DEMO credentials are missing", () => {
  for (const patch of [
    { DEMO_SUPABASE_URL: "", DEMO_SUPABASE_SERVICE_ROLE_KEY: "", DEMO_SUPABASE_EXPECTED_PROJECT_REF: "" },
    { DEMO_SUPABASE_SERVICE_ROLE_KEY: "" },
    { DEMO_SUPABASE_EXPECTED_PROJECT_REF: "abcdefghijklmnopqrst" },
    { DEMO_SUPABASE_URL: "https://production-project.supabase.co" }
  ]) {
    const result = resolveMt5LicenseDatabaseConfig({ ...demo, ...patch });
    assert.equal(result.ok, false);
    assert.match(result.reason, /^DEMO_DATABASE_/);
  }
});

test("production continues using its configured database when no DEMO override is present", () => {
  const result = resolveMt5LicenseDatabaseConfig({
    VERCEL_ENV: "production",
    SUPABASE_URL: "https://production-project.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "production-service-role"
  });
  assert.equal(result.ok, true);
  assert.equal(result.isolated, false);
  assert.equal(result.url, "https://production-project.supabase.co");
});

test("non-preview DEMO overrides must also match the expected Supabase project ref", () => {
  const result = resolveMt5LicenseDatabaseConfig({ ...demo, VERCEL_ENV: "development",
    DEMO_SUPABASE_URL: "https://another-project.supabase.co" });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "DEMO_DATABASE_PROJECT_REF_MISMATCH");
});

test("all standalone license database handlers use the shared isolation resolver", async () => {
  const paths = [
    "../handlers/bot-license/activate.js",
    "../handlers/bot-license/market-gate.js",
    "../handlers/bot-license/scalping-decision.js",
    "../handlers/admin/bot-license-transfer.js",
    "../handlers/admin/bot-license-fulfill.js"
  ];
  const sources = await Promise.all(paths.map(path =>
    import("node:fs/promises").then(fs => fs.readFile(new URL(path, import.meta.url), "utf8"))
  ));
  for (const source of sources) {
    assert.match(source, /resolveMt5LicenseDatabaseConfig/);
    assert.match(source, /database\.url/);
    assert.match(source, /database\.serviceRoleKey/);
  }
});
