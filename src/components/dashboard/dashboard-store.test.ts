import { describe, expect, it } from "@test/compat";
import { dashboardReducer, type DashboardState } from "./dashboard-store";
import type { EnrichedTransaction, TransactionPayment } from "../../lib/types";

function baseState(): DashboardState {
  return {
    registryId: "r1",
    transactions: [],
    transactionPayments: [],
    users: [
      { id: "u1", name: "Jorge", color: "#093eaa", pro: null },
      { id: "e1", name: "Old Bank", color: "#64748b" },
    ],
    currentUserId: "u1",
    balance: 0,
    balanceEntries: [],
    defaultSplit: null,
    spawnCandidates: [],
    lastModified: null,
    remainderQueue: [],
    entityIds: new Set(["e1"]),
    entities: [{ id: "e1", name: "Old Bank", color: "#64748b", kind: "account" }],
  };
}

const people: DashboardState["users"] = [
  { id: "u1", name: "Jorge", color: "#093eaa", pro: null },
  { id: "u2", name: "Ana", color: "#f97316", pro: null },
  { id: "u3", name: "Ben", color: "#14b8a6", pro: "subscribed" },
];

/** A transaction of the book u1, Ana and Ben share, split three ways unless given. */
function tx(
  fields: Pick<EnrichedTransaction, "id" | "type" | "userPaid" | "originalAmount"> & {
    description?: string;
    creatorId?: string;
    splits?: { userId: string; amount: number }[];
  },
): EnrichedTransaction {
  const splits =
    fields.splits ??
    people.map((p) => ({ userId: p.id, amount: fields.originalAmount / people.length }));
  return {
    id: fields.id,
    registry_id: "r1",
    description: fields.description ?? "Dinner",
    amount: fields.originalAmount,
    originalAmount: fields.originalAmount,
    type: fields.type,
    exerciseId: null,
    installmentCurrent: null,
    installmentTotal: null,
    recurringDisabled: false,
    recurringGroupId: fields.id,
    notes: "",
    splitJson: {
      splits: splits.map((s) => ({ userId: s.userId, percentage: 0, amount: s.amount })),
    },
    relatedTransactionId: null,
    creatorId: fields.creatorId ?? fields.userPaid,
    userPaid: fields.userPaid,
    createdAt: new Date("2026-12-07T10:00:00.000Z"),
    paidByUser: people.find((p) => p.id === fields.userPaid) ?? null,
  };
}

// Ana fronted a $30 dinner for the three of us ($10 each); I then gave Ben $4.
// I owe Ana $10 and Ben owes me $4.
const DINNER = tx({ id: "tx-dinner", type: "unico", userPaid: "u2", originalAmount: 30 });
const TO_BEN = tx({
  id: "tx-ben",
  type: "pago",
  userPaid: "u1",
  originalAmount: 4,
  splits: [{ userId: "u3", amount: 4 }],
});

/** The book with the dinner in it, as /api/dashboard hands it over (dates as JSON leaves them). */
function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    registryId: "r1",
    transactions: [{ ...DINNER, createdAt: DINNER.createdAt.toISOString() }],
    transactionPayments: [],
    users: people,
    currentUserId: "u1",
    balance: -10,
    balanceEntries: [{ userId: "u2", userName: "Ana", userColor: "#f97316", amount: -10 }],
    defaultSplit: null,
    spawnCandidates: [],
    entityIds: [],
    entities: [],
    lastModified: "2026-12-07T10:00:00.000Z",
    remainderQueue: ["u2"],
    ...overrides,
  };
}

/** The book above, loaded. */
function loaded(): DashboardState {
  return dashboardReducer(baseState(), { type: "APPLY_SNAPSHOT", snapshot: snapshot() });
}

const ids = (state: DashboardState) => state.transactions.map((t) => t.id);

describe("dashboardReducer — SET_ENTITIES", () => {
  it("syncs state.users and entityIds immediately when adding, renaming, or removing entities", () => {
    const added = dashboardReducer(baseState(), {
      type: "SET_ENTITIES",
      entities: [
        { id: "e1", name: "BBVA", color: "#14b8a6", kind: "account" },
        { id: "e2", name: "Abuela", color: "#f97316", kind: "person" },
      ],
    });
    expect(added.users.map((u) => [u.id, u.name])).toEqual([
      ["u1", "Jorge"],
      ["e1", "BBVA"],
      ["e2", "Abuela"],
    ]);
    expect([...added.entityIds]).toEqual(["e1", "e2"]);

    const removed = dashboardReducer(added, {
      type: "SET_ENTITIES",
      entities: [{ id: "e2", name: "Abuela", color: "#f97316", kind: "person" }],
    });
    expect(removed.users.map((u) => u.id)).toEqual(["u1", "e2"]);
    expect([...removed.entityIds]).toEqual(["e2"]);
  });

  it("counts a third party in the breakdown as soon as it exists", () => {
    // I fronted $20, half for a third party that is not saved yet: until it
    // is, there is nobody to owe me, and the header disagrees with the list.
    const withFee = dashboardReducer(
      { ...baseState(), users: people },
      {
        type: "SET_TRANSACTIONS",
        transactions: [
          tx({
            id: "tx-fee",
            type: "unico",
            userPaid: "u1",
            originalAmount: 20,
            splits: [
              { userId: "u1", amount: 10 },
              { userId: "e-new", amount: 10 },
            ],
          }),
        ],
      },
    );
    const before = dashboardReducer(withFee, { type: "REBALANCE" });
    expect([before.balance, before.balanceEntries]).toEqual([10, []]);

    const after = dashboardReducer(withFee, {
      type: "SET_ENTITIES",
      entities: [{ id: "e-new", name: "Notary", color: "#64748b", kind: "account" }],
    });
    expect(after.balanceEntries).toEqual([
      { userId: "e-new", userName: "Notary", userColor: "#64748b", amount: 10 },
    ]);
  });
});

describe("dashboardReducer — APPLY_SNAPSHOT", () => {
  it("takes everything a full snapshot carries, with dates and ids in their working shape", () => {
    const entity = { id: "e9", name: "Bank", color: "#111111", kind: "account" as const };
    const state = dashboardReducer(baseState(), {
      type: "APPLY_SNAPSHOT",
      snapshot: snapshot({ entityIds: ["e9"], entities: [entity] }),
    });
    expect(ids(state)).toEqual(["tx-dinner"]);
    expect(state.transactions[0].createdAt).toEqual(new Date("2026-12-07T10:00:00.000Z"));
    expect(state.entityIds).toEqual(new Set(["e9"]));
    expect(state.balance).toBe(-10);
    expect(state.balanceEntries.map((e) => e.userId)).toEqual(["u2"]);
    expect(state.users.map((u) => u.id)).toEqual(["u1", "u2", "u3"]);
    expect(state.currentUserId).toBe("u1");
    expect([state.lastModified, state.remainderQueue]).toEqual([
      "2026-12-07T10:00:00.000Z",
      ["u2"],
    ]);
  });

  it("keeps what a partial snapshot leaves out", () => {
    // A stamp refresh carries the version and nothing else.
    const before = { ...baseState(), balance: 42 };
    const state = dashboardReducer(before, {
      type: "APPLY_SNAPSHOT",
      snapshot: { registryId: "r1", lastModified: "2026-12-08T00:00:00.000Z" },
    });
    expect([state.balance, state.lastModified]).toEqual([42, "2026-12-08T00:00:00.000Z"]);
    expect(state.users).toBe(before.users);
    expect(state.transactions).toBe(before.transactions);
  });

  it("takes a null the snapshot sends as a value", () => {
    const before = {
      ...baseState(),
      lastModified: "old",
      defaultSplit: { splits: [{ userId: "u2", percentage: 100 }] },
    };
    const state = dashboardReducer(before, {
      type: "APPLY_SNAPSHOT",
      snapshot: { registryId: "r1", lastModified: null, defaultSplit: null },
    });
    expect([state.lastModified, state.defaultSplit]).toEqual([null, null]);
  });

  it("switches books with the snapshot of the book switched to", () => {
    const state = dashboardReducer(loaded(), {
      type: "APPLY_SNAPSHOT",
      snapshot: {
        registryId: "r2",
        transactions: [],
        balance: 0,
        balanceEntries: [],
        remainderQueue: [],
      },
    });
    expect([state.registryId, state.balance, state.remainderQueue]).toEqual(["r2", 0, []]);
    // People and member are the snapshot's to change; r2's said nothing about them.
    expect(state.users.map((u) => u.id)).toEqual(["u1", "u2", "u3"]);
  });
});

describe("dashboardReducer — realtime", () => {
  it("puts a new transaction on top and moves my balance with it", () => {
    const state = dashboardReducer(loaded(), { type: "REALTIME_INSERT", tx: TO_BEN });
    expect(ids(state)).toEqual(["tx-ben", "tx-dinner"]);
    expect(state.balance).toBe(-6);
    expect(state.balanceEntries.map((e) => [e.userId, e.amount])).toEqual([
      ["u3", 4],
      ["u2", -10],
    ]);
  });

  it("replaces my optimistic row with the one the server saved, instead of showing both", () => {
    // The form puts a temporary row in the list at once; the insert event is
    // that row coming back with its real id.
    const mine = tx({
      id: "tmp-1",
      type: "unico",
      userPaid: "u1",
      originalAmount: 12,
      description: "Taxi",
      splits: [
        { userId: "u1", amount: 6 },
        { userId: "u2", amount: 6 },
      ],
    });
    const state = dashboardReducer(
      dashboardReducer(loaded(), { type: "REALTIME_INSERT", tx: mine }),
      {
        type: "REALTIME_INSERT",
        tx: { ...mine, id: "srv-1" },
      },
    );
    expect(ids(state)).toEqual(["srv-1", "tx-dinner"]);
    expect(state.balance).toBe(-4);
  });

  it("leaves my optimistic row alone when the event is somebody else's", () => {
    // Ana saves an expense of her own with the same description and amount.
    const mine = tx({
      id: "tmp-1",
      type: "unico",
      userPaid: "u1",
      originalAmount: 12,
      description: "Taxi",
    });
    const hers = tx({
      id: "srv-9",
      type: "unico",
      userPaid: "u2",
      originalAmount: 12,
      description: "Taxi",
    });
    const state = dashboardReducer(
      dashboardReducer(loaded(), { type: "REALTIME_INSERT", tx: mine }),
      {
        type: "REALTIME_INSERT",
        tx: hers,
      },
    );
    expect(ids(state)).toEqual(["srv-9", "tmp-1", "tx-dinner"]);
  });

  it("does not add a transaction the list already has", () => {
    const state = loaded();
    expect(dashboardReducer(state, { type: "REALTIME_INSERT", tx: DINNER })).toBe(state);
  });

  it("drops a deleted transaction and gives me back what I owed", () => {
    const state = dashboardReducer(loaded(), { type: "REALTIME_DELETE", id: "tx-dinner" });
    expect([state.transactions, state.balance, state.balanceEntries]).toEqual([[], 0, []]);
  });

  it("ignores the deletion of a transaction the list never had", () => {
    const state = loaded();
    expect(dashboardReducer(state, { type: "REALTIME_DELETE", id: "tx-ghost" })).toBe(state);
  });

  it("shows an edit with its new figures and follows them", () => {
    // The dinner turned out to cost $60.
    const pricier = tx({ id: "tx-dinner", type: "unico", userPaid: "u2", originalAmount: 60 });
    const state = dashboardReducer(loaded(), { type: "REALTIME_UPDATE", tx: pricier });
    expect(ids(state)).toEqual(["tx-dinner"]);
    expect(state.balance).toBe(-20);
    expect(state.balanceEntries.map((e) => [e.userId, e.amount])).toEqual([["u2", -20]]);
  });

  it("keeps the list when the edit is of a transaction it never had", () => {
    const next = dashboardReducer(loaded(), {
      type: "REALTIME_UPDATE",
      tx: tx({ id: "tx-ghost", type: "unico", userPaid: "u3", originalAmount: 5 }),
    });
    expect(ids(next)).toEqual(["tx-dinner"]);
  });
});

describe("dashboardReducer — the plain setters", () => {
  /** A loaded book whose header still says something else. */
  const stale = (): DashboardState => ({ ...loaded(), balance: 7, balanceEntries: [] });

  it("SET_TRANSACTIONS swaps the list; REBALANCE works the figures out from it", () => {
    const swapped = dashboardReducer(stale(), {
      type: "SET_TRANSACTIONS",
      transactions: [DINNER, TO_BEN],
    });
    expect([ids(swapped), swapped.balance]).toEqual([["tx-dinner", "tx-ben"], 7]);

    const rebalanced = dashboardReducer(swapped, { type: "REBALANCE" });
    expect(rebalanced.balance).toBe(-6);
    expect(rebalanced.balanceEntries.map((e) => [e.userId, e.amount])).toEqual([
      ["u3", 4],
      ["u2", -10],
    ]);
  });

  it("SET_TRANSACTION_PAYMENTS replaces the linked payments and nothing else", () => {
    const payments: TransactionPayment[] = [
      {
        id: "tp-1",
        pagoId: "tx-ben",
        expenseId: "tx-dinner",
        amount: 4,
        createdAt: new Date("2026-12-07T11:00:00.000Z"),
      },
    ];
    const state = dashboardReducer(stale(), {
      type: "SET_TRANSACTION_PAYMENTS",
      transactionPayments: payments,
    });
    expect(state.transactionPayments).toEqual(payments);
    expect([state.balance, ids(state)]).toEqual([7, ["tx-dinner"]]);
  });

  it("SET_LAST_MODIFIED and SET_REMAINDER_QUEUE carry what a write reports", () => {
    let state = dashboardReducer(stale(), {
      type: "SET_LAST_MODIFIED",
      stamp: "2026-12-09T00:00:00.000Z",
    });
    state = dashboardReducer(state, { type: "SET_REMAINDER_QUEUE", queue: ["u2", "u1"] });
    expect([state.lastModified, state.remainderQueue]).toEqual([
      "2026-12-09T00:00:00.000Z",
      ["u2", "u1"],
    ]);
    expect(ids(state)).toEqual(["tx-dinner"]);

    state = dashboardReducer(state, { type: "SET_LAST_MODIFIED", stamp: null });
    state = dashboardReducer(state, { type: "SET_REMAINDER_QUEUE", queue: [] });
    expect([state.lastModified, state.remainderQueue]).toEqual([null, []]);
  });

  it("SET_ENTITY_IDS replaces the set of third parties", () => {
    const state = dashboardReducer(baseState(), {
      type: "SET_ENTITY_IDS",
      entityIds: new Set(["e7"]),
    });
    expect(state.entityIds).toEqual(new Set(["e7"]));
    // The entities themselves are another action's to change.
    expect(state.entities.map((e) => e.id)).toEqual(["e1"]);
  });
});
