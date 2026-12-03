import { beforeEach, describe, expect, it, vi } from "vitest";

type Role = "seller" | "admin" | "super_admin";

let cookieSession: { uid: string; role: Role } | null = null;
let dbResult: { data: unknown; error: unknown } = { data: null, error: null };

const maybeSingle = vi.fn(async () => dbResult);
const eq = vi.fn(() => ({ maybeSingle }));
const select = vi.fn(() => ({ eq }));
const from = vi.fn(() => ({ select }));
const getServerSupabase = vi.fn<() => unknown>(() => ({ from }));

vi.mock("next/headers", () => ({
  cookies: () => ({ get: () => (cookieSession ? { value: "signed-cookie" } : undefined) }),
}));

vi.mock("@/lib/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/session")>();
  return {
    ...actual,
    verifySession: vi.fn(async (token?: string) =>
      token && cookieSession
        ? { uid: cookieSession.uid, full_name: "Test", role: cookieSession.role, store_id: null, iat: 0 }
        : null,
    ),
  };
});

vi.mock("@/lib/supabase", () => ({ getServerSupabase }));

const { requireAdminSession } = await import("@/lib/adminAuth");

function dbUser(role: Role, is_active = true) {
  dbResult = { data: { id: "u-1", role, is_active }, error: null };
}

describe("requireAdminSession", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    getServerSupabase.mockImplementation(() => ({ from }));
    cookieSession = { uid: "u-1", role: "admin" };
    dbUser("admin");
  });

  it("returns the session for an active admin and looks the user up by uid", async () => {
    const sess = await requireAdminSession();
    expect(sess).toMatchObject({ uid: "u-1", role: "admin" });
    expect(from).toHaveBeenCalledWith("users");
    expect(select).toHaveBeenCalledWith("id,role,is_active");
    expect(eq).toHaveBeenCalledWith("id", "u-1");
  });

  it("rejects without a cookie and never touches the database", async () => {
    cookieSession = null;
    expect(await requireAdminSession()).toBeNull();
    expect(getServerSupabase).not.toHaveBeenCalled();
  });

  it("rejects a seller cookie before touching the database", async () => {
    cookieSession = { uid: "u-1", role: "seller" };
    expect(await requireAdminSession()).toBeNull();
    expect(getServerSupabase).not.toHaveBeenCalled();
  });

  it("rejects when the user no longer exists", async () => {
    dbResult = { data: null, error: null };
    expect(await requireAdminSession()).toBeNull();
  });

  it("rejects a deactivated user (is_active=false)", async () => {
    dbUser("admin", false);
    expect(await requireAdminSession()).toBeNull();
  });

  it("rejects an admin cookie whose DB role was demoted to seller", async () => {
    dbUser("seller");
    expect(await requireAdminSession()).toBeNull();
  });

  it("rejects an admin for minTier super_admin", async () => {
    dbUser("admin");
    expect(await requireAdminSession("super_admin")).toBeNull();
  });

  it("rejects a super_admin cookie demoted to admin in the DB for minTier super_admin", async () => {
    cookieSession = { uid: "u-1", role: "super_admin" };
    dbUser("admin");
    expect(await requireAdminSession("super_admin")).toBeNull();
  });

  it("returns the DB role, not the stale cookie role", async () => {
    cookieSession = { uid: "u-1", role: "super_admin" };
    dbUser("admin");
    expect(await requireAdminSession()).toMatchObject({ uid: "u-1", role: "admin" });
  });

  it("allows an active super_admin for minTier super_admin", async () => {
    cookieSession = { uid: "u-1", role: "super_admin" };
    dbUser("super_admin");
    expect(await requireAdminSession("super_admin")).toMatchObject({ role: "super_admin" });
  });

  it("does not grant a tier the cookie lacks even if the DB role is higher", async () => {
    cookieSession = { uid: "u-1", role: "admin" };
    dbUser("super_admin");
    expect(await requireAdminSession("super_admin")).toBeNull();
    expect(getServerSupabase).not.toHaveBeenCalled();
  });

  it("fails closed on a query error", async () => {
    dbResult = { data: null, error: { code: "57014", message: "timeout" } };
    expect(await requireAdminSession()).toBeNull();
  });

  it("fails closed when the database client is unavailable", async () => {
    getServerSupabase.mockImplementation(() => null);
    expect(await requireAdminSession()).toBeNull();
  });

  it("fails closed when creating the client throws", async () => {
    getServerSupabase.mockImplementation(() => {
      throw new Error("SUPABASE_SERVICE_ROLE_KEY is required");
    });
    expect(await requireAdminSession()).toBeNull();
  });
});
