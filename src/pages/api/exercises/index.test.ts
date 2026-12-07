/**
 * Tests for the exercises collection route handler.
 *
 * The POST handler delegates to the perform_corte() PL/pgSQL function
 * (db/perform_corte.sql) — ONE query instead of the JS loop. These tests
 * cover the pre-DB validation/branching (auth, ownership, body parsing)
 * and the perform_corte call + response formatting.
 */
import { assertEquals } from "@test/compat";
import { beforeEach, describe, it } from "@test/compat";
import * as handler from "./index";
import { jsonRequest, makeCtx } from "@test/helpers";
import { __queryLog, __resetDbStub, __setQueryResult } from "@test/fixtures/db_stub";
import { FREE_LIMITS } from "@/lib/entitlements";
import { clearAll as clearServerCache } from "@/lib/server-cache";

const URL = "https://test.local/api/exercises";

beforeEach(() => __resetDbStub());

describe("exercises POST — auth & body parsing", () => {
  it("redirects to /dashboard when there is no user and the client doesn't accept JSON", async () => {
    const ctx = makeCtx({
      req: new Request(URL, { method: "POST" }),
      locals: { user: null, activeRegistry: null },
    });
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 302);
    assertEquals(res.headers.get("location"), "https://test.local/dashboard");
  });

  it("returns 401 JSON when there is no user and the client accepts JSON", async () => {
    const ctx = makeCtx({
      req: new Request(URL, {
        method: "POST",
        headers: { Accept: "application/json" },
      }),
      locals: { user: null, activeRegistry: null },
    });
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 401);
  });

  it("returns a 400 JSON error when the body is declared JSON but fails to parse", async () => {
    const ctx = makeCtx({
      req: new Request(URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: "not valid json",
      }),
      locals: {
        user: { id: "u1" } as never,
        activeRegistry: { id: "r1" } as never,
      },
    });
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 400);
  });

  it("redirects to /dashboard when JSON parsing fails and the client doesn't accept JSON", async () => {
    const ctx = makeCtx({
      req: new Request(URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "not valid json",
      }),
      locals: {
        user: { id: "u1" } as never,
        activeRegistry: { id: "r1" } as never,
      },
    });
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 302);
  });
});

describe("exercises POST — ownership gate (S8)", () => {
  it("returns 403 JSON when the requested registry isn't owned by the user", async () => {
    const ctx = makeCtx({
      req: jsonRequest(URL, { registryId: "r-other" }, { Accept: "application/json" }),
      locals: {
        user: { id: "u1" } as never,
        activeRegistry: { id: "r1" } as never,
        registries: [{ id: "r1" } as never],
        ownerRegistryIds: new Set(["r1"]),
      },
    });
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 403);
  });

  it("returns 403 JSON when the user is a member of the ACTIVE registry but not its owner", async () => {
    const ctx = makeCtx({
      req: jsonRequest(URL, {}, { Accept: "application/json" }),
      locals: {
        user: { id: "u1" } as never,
        activeRegistry: { id: "r1" } as never,
        registries: [{ id: "r1" } as never],
        isOwner: false,
        ownerRegistryIds: new Set<string>(),
      },
    });
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 403);
  });

  it("redirects when the ownership check fails and the client doesn't accept JSON", async () => {
    const ctx = makeCtx({
      req: jsonRequest(URL, { registryId: "r-other" }),
      locals: {
        user: { id: "u1" } as never,
        activeRegistry: { id: "r1" } as never,
        registries: [{ id: "r1" } as never],
        ownerRegistryIds: new Set(["r1"]),
      },
    });
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 302);
  });
});

describe("exercises POST — perform_corte delegation", () => {
  const corteResult = {
    out_exercise_id: "ex-1",
    out_exercise_start: "2024-01-15T00:00:00Z",
    out_exercise_end: "2024-01-20T00:00:00Z",
    out_tx_count: "3",
    out_total_amount: "120.00",
    out_adjustments: 2,
  };

  it("returns JSON with exercise and adjustment count when perform_corte succeeds", async () => {
    __setQueryResult({ rows: [corteResult] });
    const ctx = makeCtx({
      req: jsonRequest(URL, {}, { Accept: "application/json" }),
      locals: {
        user: { id: "u1" } as never,
        activeRegistry: { id: "r1" } as never,
        registries: [{ id: "r1" } as never],
        ownerRegistryIds: new Set(["r1"]),
      },
    });
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 200);
    const body = await res.json();
    assertEquals(body.exercise.id, "ex-1");
    assertEquals(body.exercise.transaction_count, 3);
    assertEquals(body.adjustments, 2);
  });

  it("redirects after a successful corte when the client doesn't accept JSON", async () => {
    __setQueryResult({ rows: [corteResult] });
    const ctx = makeCtx({
      req: jsonRequest(URL, {}),
      locals: {
        user: { id: "u1" } as never,
        activeRegistry: { id: "r1" } as never,
        registries: [{ id: "r1" } as never],
        ownerRegistryIds: new Set(["r1"]),
      },
    });
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 302);
  });

  it("returns null exercise JSON when perform_corte raises no_active_transactions", async () => {
    __setQueryResult(() => {
      throw new Error("ERROR: no_active_transactions");
    });
    const ctx = makeCtx({
      req: jsonRequest(URL, {}, { Accept: "application/json" }),
      locals: {
        user: { id: "u1" } as never,
        activeRegistry: { id: "r1" } as never,
        registries: [{ id: "r1" } as never],
        ownerRegistryIds: new Set(["r1"]),
      },
    });
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 200);
    assertEquals(await res.json(), { exercise: null, transactions: [] });
  });

  it("returns 403 when perform_corte raises not_owner", async () => {
    __setQueryResult(() => {
      throw new Error("ERROR: not_owner");
    });
    const ctx = makeCtx({
      req: jsonRequest(URL, {}, { Accept: "application/json" }),
      locals: {
        user: { id: "u1" } as never,
        activeRegistry: { id: "r1" } as never,
        registries: [{ id: "r1" } as never],
        ownerRegistryIds: new Set(["r1"]), // JS guard passes; DB guard rejects
      },
    });
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 403);
  });

  it("passes the correct registryId and userId to perform_corte", async () => {
    let capturedParams: unknown[] = [];
    __setQueryResult((text, params) => {
      if (text.includes("perform_corte")) {
        capturedParams = params ?? [];
      }
      return { rows: [corteResult] };
    });
    const ctx = makeCtx({
      req: jsonRequest(URL, { registryId: "r-custom" }, {}),
      locals: {
        user: { id: "u9" } as never,
        activeRegistry: { id: "r1" } as never,
        registries: [{ id: "r1" } as never, { id: "r-custom" } as never],
        ownerRegistryIds: new Set(["r1", "r-custom"]),
      },
    });
    await handler.POST!(ctx as never);
    assertEquals(capturedParams[0], "r-custom");
    assertEquals(capturedParams[1], "u9");
  });
});

describe("exercises GET — history summary, totals, and plan gating", () => {
  it("returns empty history shape when there is no active registry", async () => {
    const ctx = makeCtx({
      req: new Request(URL),
      locals: { user: { id: "u1" } as never, activeRegistry: null, registries: [] },
    });
    const res = await handler.GET!(ctx as never);
    assertEquals(res.status, 200);
    assertEquals(await res.json(), {
      registryId: null,
      lastModified: null,
      isPro: false,
      exercises: [],
      personalTotals: {},
      lockedCount: null,
    });
  });

  it("gates older cuts on free plan and computes personalTotals in one batched query", async () => {
    __setQueryResult((text) => {
      if (text.includes("FROM exercises")) {
        return {
          rows: [
            {
              id: "ex-new",
              registry_id: "r1",
              start_date: "2026-11-01T00:00:00Z",
              end_date: "2026-11-30T00:00:00Z",
              transaction_count: 1,
              total_amount: "100.00",
            },
            {
              id: "ex-old",
              registry_id: "r1",
              start_date: "2026-10-01T00:00:00Z",
              end_date: "2026-10-31T00:00:00Z",
              transaction_count: 2,
              total_amount: "200.00",
            },
          ],
        };
      }
      if (text.includes("FROM transactions")) {
        return {
          rows: [
            {
              exercise_id: "ex-new",
              type: "unico",
              user_paid: "u1",
              original_amount: "100.00",
              installment_total: null,
              split_json: {
                splits: [
                  { userId: "u1", percentage: 50, amount: 50 },
                  { userId: "u2", percentage: 50, amount: 50 },
                ],
              },
            },
          ],
        };
      }
      return { rows: [] };
    });

    const stamp = new Date("2026-12-01T12:00:00.000Z");
    const ctx = makeCtx({
      req: new Request(`${URL}?registryId=r1`),
      locals: {
        user: { id: "u1" } as never,
        activeRegistry: { id: "r1", lastModified: stamp } as never,
        registries: [{ id: "r1", lastModified: stamp } as never],
        activeRegistryPlan: {
          plan: "free",
          isPro: false,
          limits: {
            maxOwnedRegistries: 2,
            maxMembers: 2,
            maxActiveTemplates: 3,
            maxClosedExercisesVisible: 1,
          },
        },
      },
    });
    const res = await handler.GET!(ctx as never);
    assertEquals(res.status, 200);
    const body = (await res.json()) as {
      registryId: string;
      lastModified: string | null;
      isPro: boolean;
      exercises: { id: string }[];
      personalTotals: Record<string, number>;
      lockedCount: number | null;
    };
    assertEquals(body.registryId, "r1");
    assertEquals(body.lastModified, stamp.toISOString());
    assertEquals(body.isPro, false);
    assertEquals(body.lockedCount, 1);
    assertEquals(body.exercises.length, 1);
    assertEquals(body.exercises[0].id, "ex-new");
    assertEquals(body.personalTotals["ex-new"], 50);
  });
});

describe("exercises GET — how many closed cuts a plan can see", () => {
  beforeEach(() => clearServerCache());

  const cut = (id: string) => ({
    id,
    registry_id: "r2",
    start_date: "2026-09-01T00:00:00Z",
    end_date: "2026-09-30T00:00:00Z",
    transaction_count: 1,
    total_amount: "100.00",
  });
  const threeCuts = [cut("ex-3"), cut("ex-2"), cut("ex-1")];
  const FREE = [{ plan: "free", sub_status: null, grace_until: null, current_period_end: null }];
  const PRO = [{ plan: "pro", sub_status: "active", grace_until: null, current_period_end: null }];

  // r2 is the member's but not the one they have open, so the route reads
  // its plan from the database instead of the request's state.
  function otherBookCtx() {
    const stamp = new Date("2026-12-01T12:00:00.000Z");
    return makeCtx({
      req: new Request(`${URL}?registryId=r2`),
      locals: {
        user: { id: "u1" } as never,
        activeRegistry: { id: "r1", lastModified: stamp } as never,
        registries: [
          { id: "r1", lastModified: stamp } as never,
          { id: "r2", lastModified: stamp } as never,
        ],
      },
    });
  }

  /** What the member is shown: the plan, the cuts, and how many are held back. */
  async function shown(cuts: Record<string, unknown>[], planRows: Record<string, unknown>[]) {
    __setQueryResult((text) => {
      if (text.includes("FROM exercises")) return { rows: cuts };
      if (text.includes("registry_subscriptions")) return { rows: planRows };
      return { rows: [] };
    });
    const res = await handler.GET!(otherBookCtx() as never);
    assertEquals(res.status, 200);
    const body = await res.json();
    return {
      isPro: body.isPro as boolean,
      cuts: (body.exercises as { id: string }[]).map((e) => e.id),
      locked: body.lockedCount as number | null,
    };
  }

  it("on the free plan, only the latest cut, and how many more there are", async () => {
    assertEquals(await shown(threeCuts, FREE), {
      isPro: false,
      cuts: ["ex-3"],
      locked: 2,
    });
    // The held-back cuts are not added up either: nothing of them is read.
    assertEquals(__queryLog.find((q) => q.text.includes("FROM transactions"))?.params, [["ex-3"]]);
  });

  it("on Pro, every cut and nothing held back", async () => {
    assertEquals(await shown(threeCuts, PRO), {
      isPro: true,
      cuts: ["ex-3", "ex-2", "ex-1"],
      locked: null,
    });
  });

  it("on the free plan at exactly its limit, all of them and nothing held back", async () => {
    assertEquals(await shown(threeCuts.slice(0, FREE_LIMITS.maxClosedExercisesVisible), FREE), {
      isPro: false,
      cuts: ["ex-3"],
      locked: null,
    });
  });
});
