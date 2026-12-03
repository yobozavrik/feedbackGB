import type { UserRole } from "@/lib/session";
import { getServerSupabase } from "@/lib/supabase";

export interface AccountAccess {
  role: UserRole;
  is_active: boolean;
}

/**
 * Current `role` / `is_active` of a user straight from `feedbackgb.users`
 * (service-role client). The session cookie's role can be up to 14 days
 * old; this is the source of truth for authorization decisions.
 *
 * Returns null when the user row does not exist. Throws when the database
 * is unavailable or the query fails, so the caller can fail closed.
 *
 * Kept separate from adminAuth.ts so route tests that exercise the real
 * cookie check can stub just this lookup without re-mocking the `users`
 * table they use for target rows.
 */
export async function loadAccountAccess(uid: string): Promise<AccountAccess | null> {
  const db = getServerSupabase();
  if (!db) throw new Error("backend_unavailable");
  const { data, error } = await db
    .from("users")
    .select("id,role,is_active")
    .eq("id", uid)
    .maybeSingle();
  if (error) throw new Error(`users lookup failed: ${error.code ?? "unknown"}`);
  if (!data) return null;
  return { role: data.role as UserRole, is_active: data.is_active === true };
}
