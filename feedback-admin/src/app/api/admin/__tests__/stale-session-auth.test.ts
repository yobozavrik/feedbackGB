import { beforeEach, describe, expect, it, vi } from "vitest";
import { signSession, type UserRole } from "@/lib/session";
import type { AccountAccess } from "@/lib/adminAccount";

// End-to-end through the real requireAdminSession: a validly signed cookie
// that still says "admin"/"super_admin", while the DB account says
// otherwise. Only the DB lookup and the route's own client are stubbed.

let cookie: string | undefined;
let account: AccountAccess | null = null;
const getServerSupabase = vi.fn();

vi.mock("next/headers", () => ({
  cookies: () => ({ get: (name: string) => (name === "fbgb_session" && cookie ? { value: cookie } : undefined) }),
}));
vi.mock("@/lib/adminAccount", () => ({ loadAccountAccess: vi.fn(async () => account) }));
vi.mock("@/lib/supabase", () => ({ getServerSupabase }));

async function signedAs(role: UserRole) {
  return signSession({ uid: "u-1", full_name: "Test", role, store_id: null, iat: Date.now() });
}

const galleryUrl = "http://localhost/api/admin/photo-report/gallery?store_id=1&date=2026-09-15";

describe("admin API rejects stale sessions", () => {
  beforeEach(() => {
    getServerSupabase.mockReset();
    cookie = undefined;
    account = null;
  });

  it("photo gallery: admin cookie, user deleted → 403 before the route touches the DB", async () => {
    cookie = await signedAs("admin");
    account = null;
    const { GET } = await import("@/app/api/admin/photo-report/gallery/route");
    expect((await GET(new Request(galleryUrl))).status).toBe(403);
    expect(getServerSupabase).not.toHaveBeenCalled();
  });

  it("photo gallery: admin cookie, user deactivated → 403", async () => {
    cookie = await signedAs("admin");
    account = { role: "admin", is_active: false };
    const { GET } = await import("@/app/api/admin/photo-report/gallery/route");
    expect((await GET(new Request(galleryUrl))).status).toBe(403);
    expect(getServerSupabase).not.toHaveBeenCalled();
  });

  it("photo gallery: admin cookie, role demoted to seller → 403", async () => {
    cookie = await signedAs("admin");
    account = { role: "seller", is_active: true };
    const { GET } = await import("@/app/api/admin/photo-report/gallery/route");
    expect((await GET(new Request(galleryUrl))).status).toBe(403);
    expect(getServerSupabase).not.toHaveBeenCalled();
  });

  it("photo gallery: active admin passes auth (reaches param validation)", async () => {
    cookie = await signedAs("admin");
    account = { role: "admin", is_active: true };
    const { GET } = await import("@/app/api/admin/photo-report/gallery/route");
    const res = await GET(new Request("http://localhost/api/admin/photo-report/gallery?store_id=bad&date=today"));
    expect(res.status).toBe(400);
  });

  it("super_admin-only funnel: super_admin cookie demoted to admin → 403", async () => {
    cookie = await signedAs("super_admin");
    account = { role: "admin", is_active: true };
    const { GET } = await import("@/app/api/admin/funnel/route");
    expect((await GET(new Request("http://localhost/api/admin/funnel"))).status).toBe(403);
    expect(getServerSupabase).not.toHaveBeenCalled();
  });
});
