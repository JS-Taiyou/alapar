import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createClient } from "@supabase/supabase-js";
import { getUserFromRequest, setAuthCookies } from "./supabase";

// The GoTrue client: getUser/refreshSession are fakes we assert on — no network.
const goTrue = vi.hoisted(() => ({
  getUser: vi.fn(),
  refreshSession: vi.fn(),
}));

// supabase.ts reads SUPABASE_URL at module scope; the mock pins it (and lets
// the dev-Secure variant flip isDev for a fresh module instance).
const envState = vi.hoisted(() => ({ isDev: false }));

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ auth: goTrue })),
}));

vi.mock("@/lib/env", () => ({
  env: (name: string) => (name === "SUPABASE_URL" ? "https://supa.test" : undefined),
  get isDev() {
    return envState.isDev;
  },
}));

function b64urlJson(obj: unknown): string {
  return btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function tokenUrl(
  payload: Record<string, unknown>,
  header: Record<string, unknown> = { alg: "ES256", kid: "k1" },
): string {
  return `${b64urlJson(header)}.${b64urlJson(payload)}.sig`;
}

const FUTURE = Math.floor(Date.now() / 1000) + 3600;
const PAST = Math.floor(Date.now() / 1000) - 3600;

function reqWithToken(token: string): Request {
  return new Request("https://app.test/", { headers: { cookie: `sb-access-token=${token}` } });
}

beforeEach(() => {
  goTrue.getUser.mockReset();
  goTrue.refreshSession.mockReset();
  goTrue.getUser.mockResolvedValue({ data: { user: null }, error: { message: "rejected" } });
  vi.mocked(createClient).mockClear();
});

afterEach(() => {
  envState.isDev = false;
});

describe("getUserFromRequest", () => {
  it("never asks GoTrue about a token the local verifier rejects as invalid", async () => {
    // Wrong audience: rejected locally before any JWKS fetch. If an invalid
    // token were punted to GoTrue "to see if it works", getUser fires.
    const token = tokenUrl({
      sub: "u1",
      iss: "https://supa.test/auth/v1",
      aud: "other-app",
      exp: FUTURE,
    });
    const result = await getUserFromRequest(reqWithToken(token));
    expect(goTrue.getUser).not.toHaveBeenCalled();
    expect(result).toBeNull();
  });

  it("treats an expired token as a guest without a doomed getUser call", async () => {
    const token = tokenUrl({
      sub: "u1",
      iss: "https://supa.test/auth/v1",
      aud: "authenticated",
      exp: PAST,
    });
    const result = await getUserFromRequest(reqWithToken(token));
    expect(goTrue.getUser).not.toHaveBeenCalled();
    expect(result).toBeNull();
  });

  it("defers a locally unverifiable (HS256) token to GoTrue getUser exactly once", async () => {
    goTrue.getUser.mockResolvedValue({
      data: { user: { id: "u-go", email: "go@x.com", user_metadata: { name: "Go" } } },
      error: null,
    });
    // alg HS256 returns "fallback" before any claim check (no local key for it).
    const token = tokenUrl(
      { sub: "u-go", iss: "https://supa.test/auth/v1", aud: "authenticated", exp: FUTURE },
      { alg: "HS256", typ: "JWT" },
    );
    const result = await getUserFromRequest(reqWithToken(token));
    expect(goTrue.getUser).toHaveBeenCalledTimes(1);
    expect(goTrue.getUser).toHaveBeenCalledWith(token);
    expect(result).toEqual({ user: { id: "u-go", email: "go@x.com", name: "Go" } });
  });

  it("returns null without touching Supabase when no access cookie is present", async () => {
    const result = await getUserFromRequest(new Request("https://app.test/"));
    expect(result).toBeNull();
    expect(goTrue.getUser).not.toHaveBeenCalled();
    expect(vi.mocked(createClient)).not.toHaveBeenCalled();
  });
});

describe("setAuthCookies", () => {
  it("writes both session cookies HttpOnly, Secure, SameSite=Lax, Path=/ with 7d/30d max-ages", () => {
    const headers = new Headers();
    setAuthCookies(headers, "acc-1", "ref-1");
    const cookies = headers.getSetCookie();
    expect(cookies).toHaveLength(2);
    expect(cookies[0]).toContain("sb-access-token=acc-1");
    expect(cookies[0]).toContain("HttpOnly");
    expect(cookies[0]).toContain("Secure");
    expect(cookies[0]).toContain("SameSite=Lax");
    expect(cookies[0]).toContain("Path=/");
    expect(cookies[0]).toContain("Max-Age=604800"); // 7 days
    expect(cookies[1]).toContain("sb-refresh-token=ref-1");
    expect(cookies[1]).toContain("HttpOnly");
    expect(cookies[1]).toContain("Secure");
    expect(cookies[1]).toContain("SameSite=Lax");
    expect(cookies[1]).toContain("Path=/");
    expect(cookies[1]).toContain("Max-Age=2592000"); // 30 days
  });

  it("omits Secure in dev so plain-HTTP localhost browsers accept the cookies", async () => {
    // cookieSecure is computed at module scope: re-import with isDev mocked on.
    envState.isDev = true;
    vi.resetModules();
    const fresh = (await import("./supabase")) as typeof import("./supabase");
    const headers = new Headers();
    fresh.setAuthCookies(headers, "a", "r");
    const cookies = headers.getSetCookie();
    expect(cookies).toHaveLength(2);
    expect(cookies[0]).toContain("HttpOnly");
    expect(cookies[0]).not.toContain("Secure");
    expect(cookies[1]).toContain("HttpOnly");
    expect(cookies[1]).not.toContain("Secure");
  });
});
