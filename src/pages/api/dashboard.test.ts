/**
 * Tests for the dashboard snapshot route: what it returns when there is
 * nothing to show, that it carries the book's line for leftover cents, and
 * the balance it reports, which is the number the whole page hangs on.
 */
import { assertEquals } from "@test/compat";
import { beforeEach, describe, it } from "@test/compat";
import type { Registry } from "@/lib/types";
import { clearAll } from "@/lib/server-cache";
import * as handler from "./dashboard";
import { makeCtx, mkParticipant } from "@test/helpers";
import { __queryLog, __resetDbStub, __setQueryResult } from "@test/fixtures/db_stub";

const URL = "https://test.local/api/dashboard?registryId=r1";
const STAMP = new Date("2026-12-07T10:00:00.000Z");

function registry(overrides: Partial<Registry> = {}): Registry {
  return {
    id: "r1",
    name: "Housemates",
    isDefault: false,
    latestAccessed: new Date(),
    defaultSplit: null,
    defaultSplitMemberCount: null,
    lastModified: null,
    remainderQueue: [],
    ...overrides,
  };
}

beforeEach(() => {
  clearAll();
  __resetDbStub();
});

describe("dashboard GET", () => {
  it("returns an empty snapshot, line included, when nobody is signed in", async () => {
    const res = await handler.GET!(makeCtx({ req: new Request(URL) }) as never);
    assertEquals(res.status, 200);
    assertEquals(await res.json(), {
      transactions: [],
      transactionPayments: [],
      users: [],
      balance: 0,
      balanceEntries: [],
      spawnCandidates: [],
      defaultSplit: null,
      entityIds: [],
      entities: [],
      currentUserId: null,
      lastModified: null,
      remainderQueue: [],
    });
  });

  it("carries the book's line for leftover cents", async () => {
    // No cached rows and no balance rows: both fall back to empty results.
    __setQueryResult(() => ({ rows: [] }));
    const ctx = makeCtx({
      req: new Request(URL),
      locals: {
        user: { id: "u1" } as never,
        activeRegistry: registry({ remainderQueue: ["u2", "u1"] }),
        registries: [registry({ remainderQueue: ["u2", "u1"] })],
        participants: [],
        entities: [],
      },
    });
    const res = await handler.GET!(ctx as never);
    assertEquals(res.status, 200);
    assertEquals((await res.json()).remainderQueue, ["u2", "u1"]);
  });

  it("returns the line of the book asked for, even when it is not the active one", async () => {
    // A signed-in user whose active book is not the one asked for still gets
    // the line of the book asked for.
    __setQueryResult(() => ({ rows: [] }));
    const ctx = makeCtx({
      req: new Request(URL),
      locals: {
        user: { id: "u1" } as never,
        activeRegistry: null,
        registries: [registry({ remainderQueue: ["u3"] })],
        participants: [],
        entities: [],
      },
    });
    const res = await handler.GET!(ctx as never);
    assertEquals(res.status, 200);
    assertEquals((await res.json()).remainderQueue, ["u3"]);
  });
});

describe("dashboard GET — the balance", () => {
  // u1 fronted a $100 expense split evenly with u2, then u2 gave u1 $20:
  // u2 owes u1 $30.
  const expense = {
    id: "t1",
    registry_id: "r1",
    description: "Groceries",
    amount: "100.00",
    original_amount: "100.00",
    type: "unico",
    exercise_id: null,
    installment_current: null,
    installment_total: null,
    recurring_disabled: false,
    recurring_group_id: "t1",
    notes: "",
    split_json: {
      splits: [
        { userId: "u1", percentage: 50, amount: 50 },
        { userId: "u2", percentage: 50, amount: 50 },
      ],
    },
    related_transaction_id: null,
    creator_id: "u1",
    user_paid: "u1",
    created_at: "2026-12-01T10:00:00Z",
  };
  const payment = {
    ...expense,
    id: "t2",
    description: "Settling up",
    amount: "20.00",
    original_amount: "20.00",
    type: "pago",
    split_json: { splits: [{ userId: "u1", percentage: 100, amount: 20 }] },
    user_paid: "u2",
    created_at: "2026-12-02T10:00:00Z",
  };

  /** The book above, whose balance rows add up to `balance`. */
  function stubBook(balance: string) {
    __setQueryResult((text) => {
      if (text.includes("FROM transaction_balances tb")) return { rows: [{ balance }] };
      if (text.includes("FROM transactions WHERE exercise_id IS NULL")) {
        return { rows: [payment, expense] };
      }
      return { rows: [] };
    });
  }

  /** u1 in their active book, at version `stamp`, sending `headers`. */
  function memberCtx(stamp: Date = STAMP, headers: Record<string, string> = {}) {
    return makeCtx({
      req: new Request(URL, { headers }),
      locals: {
        user: { id: "u1" } as never,
        activeRegistry: registry({ lastModified: stamp }),
        registries: [registry({ lastModified: stamp })],
        participants: [mkParticipant("u1", "Ana"), mkParticipant("u2", "Ben")],
        entities: [],
      },
    });
  }

  it("reports what the balance rows add up to, positive when it is owed to the member", async () => {
    stubBook("30.00");
    const data = await (await handler.GET!(memberCtx() as never)).json();
    assertEquals(data.balance, 30);
    // The same $30, person by person.
    assertEquals(
      data.balanceEntries.map((e: { userId: string; amount: number }) => [e.userId, e.amount]),
      [["u2", 30]],
    );
    assertEquals(data.currentUserId, "u1");
  });

  it("works the balance out from the transactions when the balance rows cannot be read", async () => {
    // Before the balance table existed — or while it is unreadable — the
    // figure still has to be the ledger's, with the ledger's sign.
    __setQueryResult((text) => {
      if (text.includes("FROM transaction_balances tb")) {
        throw new Error("relation does not exist");
      }
      if (text.includes("FROM transactions WHERE exercise_id IS NULL")) {
        return { rows: [payment, expense] };
      }
      return { rows: [] };
    });
    const res = await handler.GET!(memberCtx() as never);
    assertEquals((await res.json()).balance, 30);
  });

  it("names the payer on every transaction", async () => {
    stubBook("30.00");
    const data = await (await handler.GET!(memberCtx() as never)).json();
    assertEquals(
      data.transactions.map((t: { id: string; paidByUser: { name: string } | null }) => [
        t.id,
        t.paidByUser?.name ?? null,
      ]),
      [
        ["t2", "Ben"],
        ["t1", "Ana"],
      ],
    );
  });

  it("carries the book's version, and answers 304 to a snapshot already in hand", async () => {
    stubBook("30.00");
    const first = await handler.GET!(memberCtx() as never);
    assertEquals((await first.json()).lastModified, STAMP.toISOString());
    const etag = first.headers.get("ETag")!;

    const replay = await handler.GET!(memberCtx(STAMP, { "If-None-Match": etag }) as never);
    assertEquals(replay.status, 304);

    // u2 paid $10 more and the book's version moved with it: a new snapshot.
    stubBook("40.00");
    const later = new Date(STAMP.getTime() + 60_000);
    const changed = await handler.GET!(memberCtx(later, { "If-None-Match": etag }) as never);
    assertEquals(changed.status, 200);
    assertEquals(changed.headers.get("ETag") !== etag, true);
    assertEquals((await changed.json()).balance, 40);
  });
});

describe("dashboard GET — whose book it answers for", () => {
  it("answers an empty snapshot, without reading anything, for a book the visitor is not in", async () => {
    // The id is anyone's guess; the books in `locals` are the visitor's.
    __setQueryResult(() => ({ rows: [{ balance: "99.00" }] }));
    const ctx = makeCtx({
      req: new Request("https://test.local/api/dashboard?registryId=r-foreign"),
      locals: { user: { id: "u1" } as never, activeRegistry: null, registries: [] },
    });
    const res = await handler.GET!(ctx as never);
    assertEquals(res.status, 200);
    const data = await res.json();
    assertEquals(data.balance, 0);
    assertEquals(data.transactions, []);
    assertEquals(__queryLog, []);
  });

  it("serves another of the visitor's books when asked for it by id", async () => {
    __setQueryResult(() => ({ rows: [] }));
    const other = registry({ id: "r2", name: "Trip", remainderQueue: ["u3"] });
    const ctx = makeCtx({
      req: new Request("https://test.local/api/dashboard?registryId=r2"),
      locals: {
        user: { id: "u1" } as never,
        activeRegistry: registry({ remainderQueue: ["u2"] }),
        registries: [registry(), other],
        participants: [mkParticipant("u2")],
        entities: [],
      },
    });
    const data = await (await handler.GET!(ctx as never)).json();
    assertEquals(data.remainderQueue, ["u3"]);
    assertEquals(
      __queryLog.some((c) => c.params.includes("r1")),
      false,
    );
  });

  it("falls back to the active book when the id asked for is nobody's", async () => {
    __setQueryResult(() => ({ rows: [] }));
    const book = registry({ remainderQueue: ["u2"] });
    const ctx = makeCtx({
      req: new Request("https://test.local/api/dashboard?registryId=r-foreign"),
      locals: {
        user: { id: "u1" } as never,
        activeRegistry: book,
        registries: [book],
        participants: [],
        entities: [],
      },
    });
    const data = await (await handler.GET!(ctx as never)).json();
    assertEquals(data.remainderQueue, ["u2"]);
    assertEquals(
      __queryLog.some((c) => c.params.includes("r-foreign")),
      false,
    );
  });
});
