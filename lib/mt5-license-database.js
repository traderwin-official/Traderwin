const PROJECT_REF_PATTERN = /^[a-z0-9]{20}$/;

export function resolveMt5LicenseDatabaseConfig(env = process.env) {
  const demoUrl = String(env.DEMO_SUPABASE_URL || "").trim();
  const demoKey = String(env.DEMO_SUPABASE_SERVICE_ROLE_KEY || env.YOUNG_TIGER_DEMO_DATABASE_SECRET || "").trim();
  const expectedRef = String(env.DEMO_SUPABASE_EXPECTED_PROJECT_REF || "").trim();
  const preview = String(env.VERCEL_ENV || "").toLowerCase() === "preview";
  const demoConfigRequested = Boolean(demoUrl || demoKey || expectedRef);

  // Preview deployments must never silently inherit production service-role
  // credentials. A partially configured isolated database also fails closed.
  if (preview || demoConfigRequested) {
    if (!demoUrl || !demoKey || !PROJECT_REF_PATTERN.test(expectedRef)) {
      return { ok: false, reason: "DEMO_DATABASE_ISOLATION_INCOMPLETE" };
    }
    try {
      const parsed = new URL(demoUrl);
      if (parsed.protocol !== "https:" || parsed.hostname !== expectedRef + ".supabase.co" ||
          parsed.username || parsed.password || parsed.port || parsed.search || parsed.hash) {
        return { ok: false, reason: "DEMO_DATABASE_PROJECT_REF_MISMATCH" };
      }
    } catch {
      return { ok: false, reason: "DEMO_DATABASE_URL_INVALID" };
    }
    return { ok: true, url: demoUrl, serviceRoleKey: demoKey, projectRef: expectedRef, isolated: true };
  }

  const url = String(env.SUPABASE_URL || "").trim();
  const serviceRoleKey = String(env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!url || !serviceRoleKey) return { ok: false, reason: "LICENSE_DATABASE_UNAVAILABLE" };
  return { ok: true, url, serviceRoleKey, projectRef: null, isolated: false };
}
