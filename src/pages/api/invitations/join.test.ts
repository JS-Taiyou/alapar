/**
 * Tests for POST /api/invitations/join: the member cap answered as a 402 the
 * client can act on, in the caller's language; a successful join; and the
 * refusals that must never write a member row.
 */
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as handler from "./join";
import { FREE_LIMITS } from "@/lib/entitlements";
import { t, type Locale } from "@/lib/i18n";
import { setVersionNamespace } from "@/lib/registry-version";
import { asApiContext, jsonBody, jsonRequest, makeCtx, mkKv, mkUser } from "@test/helpers";
import { __queryLog, __resetDbStub, __setQueryResult, __writes } from "@test/fixtures/db_stub";

const URL = "https://test.local/api/invitations/join";

function joinCtx(body: unknown, opts: { userId?: string | null; locale?: Locale } = {}) {
  const user = opts.userId === null ? null : { ...mkUser(opts.userId ?? "u3"), pro: null };
  return asApiContext(
    makeCtx({ req: jsonRequest(URL, body), locals: { user, locale: opts.locale ?? "es" } }),
  );
}

const FREE = [{ plan: "free", sub_status: null, grace_until: null, current_period_end: null }];

/** A book on the free plan with `members` members; its invitation is `invitation`, or none. */
function book(members: number, invitation: Record<string, unknown> | null) {
  __setQueryResult((text) => {
    if (text.includes("FROM invitations i")) return { rows: invitation ? [invitation] : [] };
    if (text.includes("SELECT registry_id FROM registry_members")) return { rows: [] };
    if (text.includes("registry_subscriptions")) return { rows: FREE };
    if (text.includes("FROM registry_members") && text.includes("count(*)")) {
      return { rows: [{ cnt: members }] };
    }
    if (text.includes("UPDATE invitations SET current_uses")) {
      return { rows: [{ id: "inv-1" }], rowCount: 1 };
    }
    if (text.includes("SELECT last_modified FROM registries")) {
      return { rows: [{ last_modified: "2026-12-09T20:00:00.000Z" }] };
    }
    return { rows: [], rowCount: 1 };
  });
}

const invitation = (overrides: Record<string, unknown> = {}) => ({
  id: "inv-1",
  registry_id: "r1",
  registry_name: "Casa",
  code: "ABCD1234",
  expires_at: "2099-01-01T00:00:00.000Z",
  max_uses: 5,
  current_uses: 0,
  revoked_at: null,
  ...overrides,
});

beforeEach(() => __resetDbStub());

describe("POST /api/invitations/join — a full free book", () => {
  it("is answered with a 402 that says to upgrade, in the caller's language", async () => {
    book(FREE_LIMITS.maxMembers, invitation());
    for (const locale of ["es", "en"] as const) {
      const res = await handler.POST(joinCtx({ code: "ABCD1234" }, { locale }));
      expect([res.status, await jsonBody(res)]).toEqual([
        402,
        { code: "upgrade_required", reason: "members", error: t(locale, "billing.group_full") },
      ]);
    }
    expect(__writes()).toEqual([]);
  });

  it("goes through one member below the cap", async () => {
    book(FREE_LIMITS.maxMembers - 1, invitation());
    const res = await handler.POST(joinCtx({ code: "ABCD1234" }, { userId: "u2" }));
    expect([res.status, await jsonBody(res)]).toEqual([200, { registryId: "r1" }]);
    expect(
      __writes()
        .find((w) => w.text.includes("INSERT INTO registry_members"))
        ?.params.includes("u2"),
    ).toBe(true);
  });

  it("hands the joined book's new version to waitUntil, so its other members learn of the newcomer", async () => {
    // The version poll answers from the KV mirror: a stamp change that is
    // never mirrored is one the book's other members never hear about.
    book(FREE_LIMITS.maxMembers - 1, invitation());
    const kv = mkKv();
    setVersionNamespace(kv);
    const waitUntil = vi.fn();
    const ctx = asApiContext(
      makeCtx({
        req: jsonRequest(URL, { code: "ABCD1234" }),
        locals: {
          user: { ...mkUser("u3"), pro: null },
          locale: "es",
          cfContext: { waitUntil } as never,
        },
      }),
    );
    expect((await handler.POST(ctx)).status).toBe(200);
    expect(waitUntil).toHaveBeenCalledTimes(1);
    await waitUntil.mock.calls[0][0];
    expect(kv.put).toHaveBeenCalledExactlyOnceWith("alapar-ver:r1", "2026-12-09T20:00:00.000Z");
  });
});

describe("POST /api/invitations/join — what never joins", () => {
  it("a request without a code, or from nobody signed in, never reaches the database", async () => {
    book(FREE_LIMITS.maxMembers - 1, invitation());
    for (const [body, userId] of [
      [{}, "u3"],
      [{ code: "ABCD1234" }, null],
    ] as const) {
      const res = await handler.POST(joinCtx(body, { userId }));
      expect([res.status, res.ok]).toEqual([400, false]);
    }
    expect(__queryLog).toEqual([]);
  });

  it("an unknown, revoked or expired invitation is refused and writes nothing", async () => {
    const unusable = [
      null,
      invitation({ revoked_at: "2026-01-01T00:00:00.000Z" }),
      invitation({ expires_at: "2020-01-01T00:00:00.000Z" }),
    ];
    for (const row of unusable) {
      book(FREE_LIMITS.maxMembers - 1, row);
      const res = await handler.POST(joinCtx({ code: "ABCD1234" }));
      const body = (await jsonBody(res)) as Record<string, unknown>;
      expect([res.status, typeof body.error]).toEqual([400, "string"]);
      expect(__writes()).toEqual([]);
    }
  });
});
