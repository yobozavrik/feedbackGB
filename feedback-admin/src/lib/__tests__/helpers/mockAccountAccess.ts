import { verifySession } from "@/lib/session";
import type { AccountAccess } from "@/lib/adminAccount";

/**
 * Stand-in for `loadAccountAccess` in route tests that sign their own
 * session cookie into `globalThis.__mockCookie`: the "DB" account is an
 * active user whose role equals the cookie's role. Use as
 *
 *   vi.mock("@/lib/adminAccount", async () =>
 *     (await import("./helpers/mockAccountAccess")).adminAccountMock());
 */
export function adminAccountMock() {
  return {
    loadAccountAccess: async (uid: string): Promise<AccountAccess | null> => {
      const sess = await verifySession(
        (globalThis as { __mockCookie?: string }).__mockCookie,
      );
      return sess && sess.uid === uid ? { role: sess.role, is_active: true } : null;
    },
  };
}
