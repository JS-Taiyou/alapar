/**
 * Tests for the access contract of the store functions that take the caller's
 * user id: they act for a member of the book, never for anyone else, and a
 * few of them only for its owner.
 *
 * The predicate that scopes a statement is all that stands between an
 * outsider and somebody else's data, and a dropped predicate still looks
 * like working code. So each function is called here as an outsider against a
 * stub that lets every unscoped statement through: one that answers, or
 * writes, has lost its scope.
 *
 * What the stub cannot tell: whether a predicate that is still there compares
 * the right columns. That needs a real database.
 */
import { assertEquals } from "@test/compat";
import { beforeEach, describe, expect, it } from "@test/compat";
import type { Transaction } from "./types";
import {
  batchCloneTransactions,
  clearDefaultSplitForOwner,
  createEntity,
  createTransaction,
  deleteEntity,
  deleteRegistry,
  deleteTransaction,
  getEntities,
  getExerciseByIdForUser,
  getTransactionsByExerciseForUser,
  getUserRole,
  isMemberOfRegistry,
  renameRegistry,
  revokeInvitation,
  setDefaultSplit,
  updateEntity,
  updateTransaction,
} from "./store";
import { __queryLog, __resetDbStub, __stubAccess, __unscopedWrites } from "@test/fixtures/db_stub";

/**
 * One row that answers every read in these files as `pg` would: a payment
 * from u-1 to u-2 in reg-1, the cut it belongs to, the book itself, and a
 * book with one third party in it and no transactions to keep it from being
 * deleted. Every read shares it, so they all hand back the same id; the
 * positive cases are told apart by other fields.
 */
const ROW = {
  id: "tx-1",
  registry_id: "reg-1",
  description: "Dinner",
  amount: "45.00",
  original_amount: "45.00",
  type: "pago",
  exercise_id: "ex-1",
  installment_current: null,
  installment_total: null,
  recurring_disabled: false,
  recurring_group_id: "grp-1",
  notes: "",
  split_json: '{"splits":[{"userId":"u-2","percentage":100,"amount":45}]}',
  related_transaction_id: null,
  creator_id: "u-1",
  user_paid: "u-1",
  created_at: "2026-12-07T00:00:00.000Z",
  start_date: "2026-12-01T00:00:00.000Z",
  end_date: "2026-12-07T00:00:00.000Z",
  transaction_count: 1,
  total_amount: "45.00",
  name: "Housemates",
  is_default: false,
  latest_accessed: "2026-12-07T00:00:00.000Z",
  last_modified: "2026-12-07T00:00:00.000Z",
  remainder_queue: [],
  entities_json: '[{"id":"e1","name":"Old Bank","color":"#64748b"}]',
  role: "owner",
  cnt: "0",
};

const ROWS = [ROW];

const newPayment: Omit<Transaction, "id" | "createdAt"> = {
  registry_id: "reg-1",
  description: "Dinner",
  amount: 45,
  originalAmount: 45,
  type: "pago",
  exerciseId: null,
  installmentCurrent: null,
  installmentTotal: null,
  recurringDisabled: false,
  recurringGroupId: "grp-1",
  notes: "",
  splitJson: { splits: [{ userId: "u-2", percentage: 100, amount: 45 }] },
  relatedTransactionId: null,
  creatorId: "u-1",
  userPaid: "u-1",
};

interface Scoped {
  what: string;
  run: (caller: string) => Promise<unknown>;
  /** What an outsider gets: nothing happened. */
  outsider: unknown;
  /** What a member gets. Absent where the positive case needs a stub of its own. */
  member?: unknown;
}

const memberScoped: Scoped[] = [
  {
    what: "createTransaction",
    run: (caller) => createTransaction(newPayment, caller),
    outsider: null,
    member: expect.objectContaining({ id: "tx-1" }),
  },
  {
    what: "updateTransaction, changing the split",
    run: (caller) =>
      updateTransaction(
        "tx-1",
        {
          originalAmount: 60,
          amount: 60,
          splitJson: { splits: [{ userId: "u-2", percentage: 100, amount: 60 }] },
          splitMode: "fixed",
        },
        caller,
      ),
    outsider: undefined,
    member: expect.objectContaining({ id: "tx-1" }),
  },
  {
    what: "updateTransaction, description only",
    run: (caller) => updateTransaction("tx-1", { description: "Edited" }, caller),
    outsider: undefined,
    member: expect.objectContaining({ id: "tx-1" }),
  },
  {
    what: "deleteTransaction",
    run: (caller) => deleteTransaction("tx-1", caller),
    outsider: false,
    member: true,
  },
  {
    what: "batchCloneTransactions",
    run: (caller) => batchCloneTransactions([{ id: "tx-1", quantity: 1 }], caller),
    outsider: [],
    member: [expect.objectContaining({ id: "tx-1" })],
  },
  {
    what: "renameRegistry",
    run: (caller) => renameRegistry("reg-1", "New name", caller),
    outsider: undefined,
    member: expect.objectContaining({ name: "Housemates" }),
  },
  {
    what: "createEntity",
    run: (caller) => createEntity("reg-1", "Bank", undefined, caller),
    outsider: null,
    member: expect.objectContaining({ entity: expect.objectContaining({ name: "Bank" }) }),
  },
  {
    what: "updateEntity",
    run: (caller) => updateEntity("reg-1", "e1", "Bank", undefined, caller),
    outsider: undefined,
    member: expect.objectContaining({ entity: expect.objectContaining({ name: "Bank" }) }),
  },
  // Its reference check is a plain read, which answers for everyone: the
  // entity counts as in use before the book is ever looked at.
  {
    what: "deleteEntity",
    run: (caller) => deleteEntity("reg-1", "e1", caller),
    outsider: { deleted: false, lastModified: null },
  },
  {
    what: "getExerciseByIdForUser",
    run: (caller) => getExerciseByIdForUser("ex-1", caller),
    outsider: undefined,
    member: expect.objectContaining({ transactionCount: 1 }),
  },
  {
    what: "getTransactionsByExerciseForUser",
    run: (caller) => getTransactionsByExerciseForUser("ex-1", caller),
    outsider: [],
    member: [expect.objectContaining({ id: "tx-1" })],
  },
  {
    what: "getEntities",
    run: (caller) => getEntities("reg-1", caller),
    outsider: [],
    member: [expect.objectContaining({ id: "e1" })],
  },
  {
    what: "getUserRole",
    run: (caller) => getUserRole(caller, "reg-1"),
    outsider: null,
    member: "owner",
  },
  {
    what: "isMemberOfRegistry",
    run: (caller) => isMemberOfRegistry(caller, "reg-1"),
    outsider: false,
    member: true,
  },
];

interface OwnerOnly {
  what: string;
  run: (caller: string) => Promise<unknown>;
  /** What a member who is not the owner gets. */
  member: unknown;
  owner: unknown;
}

const ownerOnly: OwnerOnly[] = [
  {
    what: "deleteRegistry",
    run: (caller) => deleteRegistry("reg-1", caller),
    member: false,
    owner: true,
  },
  {
    what: "setDefaultSplit",
    run: (caller) =>
      setDefaultSplit(
        "reg-1",
        [
          { userId: "u-1", percentage: 50 },
          { userId: "u-2", percentage: 50 },
        ],
        caller,
      ),
    member: false,
    owner: true,
  },
  {
    what: "clearDefaultSplitForOwner",
    run: (caller) => clearDefaultSplitForOwner("reg-1", caller),
    member: false,
    owner: true,
  },
  {
    what: "revokeInvitation",
    run: (caller) => revokeInvitation("inv-1", caller),
    member: false,
    owner: true,
  },
];

beforeEach(() => __resetDbStub());

describe("a store function that takes the caller's id", () => {
  for (const { what, run, outsider, member } of memberScoped) {
    it(`${what}: does nothing for someone outside the book`, async () => {
      __stubAccess("outsider", ROWS);
      assertEquals(await run("stranger"), outsider);
      // No statement that nothing ties to the caller may have run: that is
      // what a dropped predicate looks like from here.
      assertEquals(__unscopedWrites(), []);
    });

    if (member !== undefined) {
      it(`${what}: does it for a member`, async () => {
        __stubAccess("member", ROWS);
        assertEquals(await run("u-1"), member);
      });
    }
  }

  for (const { what, run, member, owner } of ownerOnly) {
    it(`${what}: does nothing for a member who is not the owner`, async () => {
      __stubAccess("member", ROWS);
      assertEquals(await run("u-2"), member);
      assertEquals(__unscopedWrites(), []);
    });

    it(`${what}: does it for the owner`, async () => {
      __stubAccess("owner", ROWS);
      assertEquals(await run("u-1"), owner);
    });
  }
});

describe("the history lookups scope their statement in SQL", () => {
  const lastQuery = () => __queryLog.at(-1)?.text.replace(/\s+/g, " ") ?? "";

  it("a cut is read only through a membership of its book", async () => {
    __stubAccess("member", ROWS);
    await getExerciseByIdForUser("ex-1", "u-1");
    assertEquals(
      lastQuery().includes("WHERE rm.registry_id = e.registry_id AND rm.user_id = $2"),
      true,
    );
  });

  it("a cut's transactions are read only through a membership of its book", async () => {
    __stubAccess("member", ROWS);
    await getTransactionsByExerciseForUser("ex-1", "u-1");
    assertEquals(
      lastQuery().includes("WHERE rm.registry_id = t.registry_id AND rm.user_id = $2"),
      true,
    );
  });

  it("a transaction is deleted only out of a book the caller is in", async () => {
    __stubAccess("member", ROWS);
    await deleteTransaction("tx-1", "u-1");
    const del = __queryLog.find((c) => c.text.startsWith("DELETE FROM transactions"));
    assertEquals(del?.params, ["tx-1", "u-1"]);
    assertEquals(
      (del?.text ?? "").includes(
        "AND registry_id IN (SELECT rm.registry_id FROM registry_members rm WHERE rm.user_id = $2",
      ),
      true,
    );
  });
});
