/**
 * Tests for the collapsed `resolveUserState` (one CTE query for user +
 * registries, then a parallel hop for members / entities / plan) and the
 * batched, immutable-cached `getExercisePersonalTotals` helper.
 */
import { assertEquals } from "@test/compat";
import { beforeEach, describe, it } from "@test/compat";
import { clearAll } from "./server-cache";
import { computePersonalTotal, getExercisePersonalTotals, resolveUserState } from "./store";
import { __queryLog, __resetDbStub, __setQueryResult } from "@test/fixtures/db_stub";

const STAMP = "2024-01-15T10:00:00Z";

const COMBINED_ROW = {
  u_id: "u-1",
  u_name: "Jorge",
  u_color: "#093eaa",
  u_email: "j@example.com",
  u_supabase_auth_id: "auth-1",
  u_created_at: STAMP,
  u_pro: null,
  r_id: "reg-1",
  r_name: "Housemates",
  r_is_default: false,
  r_latest_accessed: STAMP,
  r_default_split_json: null,
  r_default_split_member_count: null,
  r_last_modified: STAMP,
  r_remainder_queue: [],
  membership_role: "owner",
};

beforeEach(() => {
  __resetDbStub();
  clearAll();
});

describe("resolveUserState — collapsed round trips", () => {
  it("returns empty state in 1 query when the auth id is unknown", async () => {
    __setQueryResult(() => ({ rows: [] }));
    const state = await resolveUserState("auth-unknown");
    assertEquals(state.user, null);
    assertEquals(state.activeRegistry, null);
    assertEquals(state.activeRegistryPlan, null);
    assertEquals(__queryLog.length, 1);
  });

  it("handles a user with zero registries in 1 query", async () => {
    __setQueryResult(() => ({
      rows: [{ ...COMBINED_ROW, r_id: null, membership_role: null }],
    }));
    const state = await resolveUserState("auth-1");
    assertEquals(state.user?.id, "u-1");
    assertEquals(state.registries.length, 0);
    assertEquals(state.activeRegistry, null);
    assertEquals(state.activeRegistryPlan, null);
    assertEquals(__queryLog.length, 1);
  });

  it("maps user, registries, members, entities, and plan across 4 total queries (2 hops)", async () => {
    __setQueryResult((text) => {
      if (text.includes("WITH me AS")) {
        return { rows: [COMBINED_ROW] };
      }
      if (text.includes("FROM users u")) {
        return {
          rows: [
            {
              id: "u-1",
              name: "Jorge",
              color: "#093eaa",
              email: "j@example.com",
              supabase_auth_id: "auth-1",
              created_at: STAMP,
              pro: null,
            },
          ],
        };
      }
      if (text.includes("entities_json")) {
        return {
          rows: [
            {
              entities_json: [{ id: "e-1", name: "Landlord", color: "#64748b", kind: "person" }],
            },
          ],
        };
      }
      if (text.includes("LEFT JOIN registry_subscriptions")) {
        return {
          rows: [{ plan: "free", sub_status: null, grace_until: null, current_period_end: null }],
        };
      }
      return { rows: [] };
    });

    const state = await resolveUserState("auth-1");
    assertEquals(state.user?.id, "u-1");
    assertEquals(state.user?.name, "Jorge");
    assertEquals(state.registries.length, 1);
    assertEquals(state.activeRegistry?.id, "reg-1");
    assertEquals(state.isOwner, true);
    assertEquals(state.activeRegistryPlan?.plan, "free");
    assertEquals(state.activeRegistryPlan?.isPro, false);
    assertEquals(state.entities, [
      { id: "e-1", name: "Landlord", color: "#64748b", kind: "person" },
    ]);
    assertEquals(__queryLog.length, 4);
  });
});

describe("computePersonalTotal & getExercisePersonalTotals", () => {
  it("computes signed personal balance across expenses, installments, and payments", () => {
    const total = computePersonalTotal(
      [
        {
          type: "unico",
          userPaid: "u-1",
          originalAmount: 100,
          installmentTotal: null,
          splitJson: {
            splits: [
              { userId: "u-1", percentage: 50, amount: 50 },
              { userId: "u-2", percentage: 50, amount: 50 },
            ],
          },
        },
        {
          type: "parcialidad",
          userPaid: "u-2",
          originalAmount: 120,
          installmentTotal: 12,
          splitJson: {
            splits: [
              { userId: "u-1", percentage: 50, amount: 60 },
              { userId: "u-2", percentage: 50, amount: 60 },
            ],
          },
        },
        {
          type: "pago",
          userPaid: "u-2",
          originalAmount: 20,
          installmentTotal: null,
          splitJson: { splits: [{ userId: "u-1", percentage: 100, amount: 20 }] },
        },
      ],
      "u-1",
    );
    // +50 from unico, -5 from 1/12 installment, -20 received pago = +25
    assertEquals(total, 25);
  });

  it("batches multiple exercises into 1 SQL query and serves cached results with 0 queries afterwards", async () => {
    __setQueryResult(() => ({
      rows: [
        {
          exercise_id: "ex-1",
          type: "unico",
          user_paid: "u-1",
          original_amount: "80.00",
          installment_total: null,
          split_json: JSON.stringify({
            splits: [
              { userId: "u-1", percentage: 50, amount: 40 },
              { userId: "u-2", percentage: 50, amount: 40 },
            ],
          }),
        },
      ],
    }));

    const first = await getExercisePersonalTotals(["ex-1", "ex-2"], "u-1");
    assertEquals(__queryLog.length, 1);
    assertEquals(first.get("ex-1"), 40);
    assertEquals(first.get("ex-2"), 0);

    // Closed exercises are immutable — second call must hit cache with 0 queries.
    const second = await getExercisePersonalTotals(["ex-1", "ex-2"], "u-1");
    assertEquals(__queryLog.length, 1);
    assertEquals(second.get("ex-1"), 40);
    assertEquals(second.get("ex-2"), 0);
  });
});
