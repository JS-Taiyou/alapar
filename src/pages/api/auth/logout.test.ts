import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createClient } from "@supabase/supabase-js";
import { makeCtx } from "@test/helpers";
import * as handler from "./logout";

// signOut is the only Supabase call the route makes; mocking the client
// factory keeps the whole route network-free and lets us assert the
// best-effort revocation contract.
const signOut = vi.hoisted(() => vi.fn());

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ auth: { admin: { signOut } } })),
}));

function logoutReq(headers: Record<string, string> = {}): Request {
  return new Request("https://test.local/api/auth/logout", { method: "POST", headers });
}

beforeEach(() => {
  signOut.mockReset();
  vi.mocked(createClient).mockClear();
});

describe("logout POST", () => {
  it("revokes the access token server-side and expires all three cookies on redirect", async () => {
    signOut.mockResolvedValue({ error: null });
    const res = await handler.POST!(
      makeCtx({
        req: logoutReq({ cookie: "sb-access-token=acc-1; sb-refresh-token=ref-1" }),
      }) as never,
    );
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(signOut).toHaveBeenCalledWith("acc-1");
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/login");
    const cookies = res.headers.getSetCookie();
    expect(cookies).toHaveLength(3);
    expect(cookies.map((c) => c.split("=")[0])).toEqual([
      "sb-access-token",
      "sb-refresh-token",
      "alapar-dev-auth",
    ]);
    for (const cookie of cookies) {
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("Max-Age=0");
    }
  });

  it("still expires the cookies and redirects when GoTrue revocation throws", async () => {
    // Revocation is best-effort: a dead Supabase must not trap the user in a
    // session (or 500 the logout).
    signOut.mockRejectedValue(new Error("network down"));
    const res = await handler.POST!(
      makeCtx({ req: logoutReq({ cookie: "sb-access-token=acc-1" }) }) as never,
    );
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/login");
    expect(res.headers.getSetCookie()).toHaveLength(3);
  });

  it("clears cookies without contacting Supabase when no access token cookie is present", async () => {
    const res = await handler.POST!(makeCtx({ req: logoutReq() }) as never);
    expect(signOut).not.toHaveBeenCalled();
    expect(vi.mocked(createClient)).not.toHaveBeenCalled();
    expect(res.status).toBe(302);
    expect(res.headers.getSetCookie()).toHaveLength(3);
  });

  it("answers JSON { ok: true } with the expired cookies when Accept requests JSON", async () => {
    const res = await handler.POST!(
      makeCtx({ req: logoutReq({ Accept: "application/json" }) }) as never,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.getSetCookie()).toHaveLength(3);
  });
});
