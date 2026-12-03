import { cookies } from "next/headers";
import {
  SESSION_COOKIE,
  isAdminTier,
  isSuperAdmin,
  verifySession,
  type SessionPayload,
  type UserRole,
} from "@/lib/session";
import { loadAccountAccess } from "@/lib/adminAccount";

export type AdminTier = "admin" | "super_admin";

function meetsTier(role: UserRole | null | undefined, minTier: AdminTier): boolean {
  return minTier === "super_admin" ? isSuperAdmin(role) : isAdminTier(role);
}

/**
 * Reads the session cookie and checks the user meets the given tier. Lives
 * outside session.ts on purpose: session.ts is imported by the Edge
 * middleware too and must stay framework-free (and DB-free), while this
 * helper needs `next/headers` and the service-role client (Route Handler /
 * Server Component only).
 *
 * The signed cookie lives up to 14 days, so its `role` can be stale. After
 * the cheap cookie pre-check we re-read `role` and `is_active` from
 * `feedbackgb.users`: a deleted, deactivated or demoted user loses access
 * on the next request, not when the cookie expires. The returned payload
 * carries the role from the DB, so callers branching on `sess.role`
 * (admin vs super_admin) see the current value. A promotion still needs a
 * fresh login: the cookie must already meet the tier.
 *
 * "admin" (default) allows both admin and super_admin. "super_admin"
 * requires exactly that role. Returns null — never throws, fails closed
 * (DB unavailable / query error → null) — so callers turn a null into
 * their own 403 response.
 */
export async function requireAdminSession(
  minTier: AdminTier = "admin",
): Promise<SessionPayload | null> {
  const sess = await verifySession(cookies().get(SESSION_COOKIE)?.value);
  if (!sess || !meetsTier(sess.role, minTier)) return null;

  let account;
  try {
    account = await loadAccountAccess(sess.uid);
  } catch (err) {
    console.error("requireAdminSession: account lookup failed", {
      message: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
  if (!account || !account.is_active || !meetsTier(account.role, minTier)) return null;
  return { ...sess, role: account.role };
}
