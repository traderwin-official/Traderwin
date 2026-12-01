/**
 * Resolve the server-side Supabase endpoint. NEXT_PUBLIC_SUPABASE_URL is a
 * public project URL, not a secret; service-role credentials remain server-only.
 */
export function getServerSupabaseConfig(env = process.env) {
  const url = env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || "";
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url)) {
    return { ok: false, reason: "INVALID_SUPABASE_URL" };
  }
  if (!serviceRoleKey || serviceRoleKey.length < 20) {
    return { ok: false, reason: "MISSING_SERVICE_ROLE_KEY" };
  }
  return { ok: true, url, serviceRoleKey };
}
