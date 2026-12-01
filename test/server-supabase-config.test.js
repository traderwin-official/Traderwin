import test from "node:test";
import assert from "node:assert/strict";
import { getServerSupabaseConfig } from "../lib/server-supabase-config.js";

test("prefers the private server URL when configured", () => {
  const result = getServerSupabaseConfig({
    SUPABASE_URL: "https://private-project.supabase.co",
    NEXT_PUBLIC_SUPABASE_URL: "https://public-project.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "x".repeat(40)
  });
  assert.equal(result.ok, true);
  assert.equal(result.url, "https://private-project.supabase.co");
});

test("uses the configured public project URL as a non-secret endpoint fallback", () => {
  const result = getServerSupabaseConfig({
    NEXT_PUBLIC_SUPABASE_URL: "https://traderwin.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "x".repeat(40)
  });
  assert.equal(result.ok, true);
  assert.equal(result.url, "https://traderwin.supabase.co");
});

test("does not permit arbitrary hosts, HTTP, malformed project URLs or missing service credentials", () => {
  for (const env of [
    { SUPABASE_URL: "http://traderwin.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "x".repeat(40) },
    { SUPABASE_URL: "https://evil.example", SUPABASE_SERVICE_ROLE_KEY: "x".repeat(40) },
    { SUPABASE_URL: "https://traderwin.supabase.co/path", SUPABASE_SERVICE_ROLE_KEY: "x".repeat(40) },
    { SUPABASE_URL: "https://traderwin.supabase.co" }
  ]) assert.equal(getServerSupabaseConfig(env).ok, false);
});
