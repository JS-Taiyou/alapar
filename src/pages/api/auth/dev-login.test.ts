import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { __resetDbStub, __setQueryResult, __queryLog, __writes } from "@test/fixtures/db_stub";
import { DEV_AUTH_COOKIE, devAuthActive } from "@/lib/dev-auth";
import { jsonRequest, makeCtx } from "@test/helpers";
import * as handler from "./dev-login";

// Only the switch is mocked; devLogin runs for real against the db stub.
vi.mock("@/lib/dev-auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/dev-auth")>();
  return { ...actual, devAuthActive: vi.fn() };
});

const mockActive = vi.mocked(devAuthActive);

const URL = "https://test.local/api/auth/dev-login";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function userRow(id: string, supabaseAuthId: string | null) {
  return {
    id,
    email: "ana@x.com",
    name: "Ana",
    supabase_auth_id: supabaseAuthId,
    color: "#aa0000",
    created_at: "2026-01-01T00:00:00Z",
  };
}

async function post(body: unknown): Promise<Response> {
  return await handler.POST!(makeCtx({ req: jsonRequest(URL, body) }) as never);
}

beforeEach(() => {
  __resetDbStub();
  mockActive.mockReturnValue(true);
});

describe("dev-login with the switch off (production)", () => {
  it("answers 404 on POST and issues no query and no cookie", async () => {
    mockActive.mockReturnValue(false);
    const res = await post({ email: "ana@x.com" });
    expect(res.status).toBe(404);
    expect(res.headers.get("Set-Cookie")).toBeNull();
    expect(__queryLog).toHaveLength(0);
  });

  it("answers 404 on GET without querying", async () => {
    mockActive.mockReturnValue(false);
    const res = await handler.GET!(makeCtx({ req: new Request(URL) }) as never);
    expect(res.status).toBe(404);
    expect(res.headers.get("Set-Cookie")).toBeNull();
    expect(__queryLog).toHaveLength(0);
  });
});

describe("dev-login POST with the switch on", () => {
  it("rejects a missing or email-less body with 400 and no query", async () => {
    expect((await post({})).status).toBe(400);
    expect((await post({ email: "nope" })).status).toBe(400);
    expect(__queryLog).toHaveLength(0);
  });

  it("rejects an invalid JSON body with 400", async () => {
    const req = new Request(URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "not-json",
    });
    const res = await handler.POST!(makeCtx({ req }) as never);
    expect(res.status).toBe(400);
  });

  it("logs an existing user in with a cookie carrying their stored supabase_auth_id", async () => {
    // Param-sensitive spec: the lookup must run against the lowercased email.
    __setQueryResult((text, params) =>
      text.includes("SELECT * FROM users") && params[0] === "ana@x.com"
        ? { rows: [userRow("u1", "auth-1")] }
        : { rows: [] },
    );
    const res = await post({ email: "ANA@X.com" });
    expect(res.status).toBe(200);
    const cookie = res.headers.get("Set-Cookie");
    expect(cookie).toContain(`${DEV_AUTH_COOKIE}=auth-1`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("Max-Age=604800"); // 7 days
    expect(await res.json()).toEqual({ ok: true, email: "ana@x.com" });
    expect(__writes()).toHaveLength(0);
  });

  it("stores a generated UUID for a seeded user with null supabase_auth_id", async () => {
    __setQueryResult((text, params) =>
      text.includes("SELECT * FROM users") && params[0] === "ana@x.com"
        ? { rows: [userRow("u1", null)] }
        : { rows: [] },
    );
    const res = await post({ email: "ana@x.com" });
    expect(res.status).toBe(200);
    const writes = __writes();
    expect(writes).toHaveLength(1);
    expect(writes[0].text).toContain("UPDATE users SET supabase_auth_id");
    expect(writes[0].params[1]).toBe("u1");
    const authId = writes[0].params[0] as string;
    expect(authId).toMatch(UUID_RE);
    expect(res.headers.get("Set-Cookie")).toContain(`${DEV_AUTH_COOKIE}=${authId}`);
  });

  it("creates the account on first sight (INSERT) and cookies the new auth id", async () => {
    __setQueryResult((text, params) => {
      if (text.includes("INSERT INTO users")) {
        return {
          rows: [
            {
              id: "u-new",
              email: params[0],
              name: params[1],
              supabase_auth_id: params[2],
              color: params[3],
              created_at: "2026-01-01T00:00:00Z",
            },
          ],
        };
      }
      return { rows: [] };
    });
    const res = await post({ email: "nueva@x.com" });
    expect(res.status).toBe(200);
    const writes = __writes();
    expect(writes).toHaveLength(1);
    expect(writes[0].text).toContain("INSERT INTO users");
    const authId = writes[0].params[2] as string;
    expect(authId).toMatch(UUID_RE);
    expect(res.headers.get("Set-Cookie")).toContain(`${DEV_AUTH_COOKIE}=${authId}`);
    expect(await res.json()).toEqual({ ok: true, email: "nueva@x.com" });
  });
});

describe("dev-login GET with the switch on", () => {
  it("returns the user resolved by the cookie's auth id", async () => {
    __setQueryResult((text, params) =>
      text.includes("FROM users") && params[0] === "auth-9"
        ? { rows: [{ email: "ana@x.com", name: "Ana" }] }
        : { rows: [] },
    );
    const req = new Request(URL, { headers: { cookie: `${DEV_AUTH_COOKIE}=auth-9` } });
    const res = await handler.GET!(makeCtx({ req }) as never);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: { email: "ana@x.com", name: "Ana" } });
    expect(__queryLog).toHaveLength(1);
    expect(__queryLog[0].params[0]).toBe("auth-9");
  });

  it("returns { user: null } without a cookie and without querying", async () => {
    const res = await handler.GET!(makeCtx({ req: new Request(URL) }) as never);
    expect(await res.json()).toEqual({ user: null });
    expect(__queryLog).toHaveLength(0);
  });

  it("returns { user: null } for an auth id with no account", async () => {
    const req = new Request(URL, { headers: { cookie: `${DEV_AUTH_COOKIE}=ghost` } });
    const res = await handler.GET!(makeCtx({ req }) as never);
    expect(await res.json()).toEqual({ user: null });
    expect(__queryLog).toHaveLength(1);
  });
});
