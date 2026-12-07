/**
 * Tests for the balance a write persists in `transaction_balances`.
 *
 * Balances are summed from that table (`getBalanceFromDeltas`), so a write
 * that skips it, or stores other figures than the transaction it belongs to,
 * silently changes what people owe each other. The arithmetic is covered in
 * `balances.test.ts`; these tests pin that every path that stores a
 * transaction stores its balance rows too, taken from the row as stored, and
 * that the sums are read back with the ledger's sign (positive = owed to you).
 */
import { assertEquals } from "@test/compat";
import { beforeEach, describe, it } from "@test/compat";
import type { Transaction, TransactionSplit } from "./types";
import { clearAll } from "./server-cache";
import {
  batchCloneTransactions,
  computePersonalTotal,
  createTransaction,
  getBalanceFromDeltas,
  getExercisePersonalTotals,
  updateTransaction,
} from "./store";
import { __queryLog, __resetDbStub, __setQueryResult } from "@test/fixtures/db_stub";

type NewTransaction = Omit<Transaction, "id" | "createdAt">;

const CREATED_AT = "2026-12-07T00:00:00.000Z";

const share = (userId: string, amount: number) => ({ userId, percentage: 0, amount });

function transaction(
  type: Transaction["type"],
  userPaid: string,
  amount: number,
  splits: unknown[],
) {
  const splitJson: TransactionSplit = { splits: splits as TransactionSplit["splits"] };
  return {
    registry_id: "reg-1",
    description: "Dinner",
    amount,
    originalAmount: amount,
    type,
    exerciseId: null,
    installmentCurrent: null,
    installmentTotal: null,
    recurringDisabled: false,
    recurringGroupId: "grp-1",
    notes: "",
    splitJson,
    relatedTransactionId: null,
    creatorId: userPaid,
    userPaid,
  } satisfies NewTransaction;
}

/**
 * The row `INSERT INTO transactions` gives back: its own parameters, as `pg`
 * returns them. `offset` skips the parameters of rows before it in a batch.
 */
function rowFromInsert(params: unknown[], id = "tx-new"): Record<string, unknown> {
  const [registry_id, description, amount, original_amount, type] = params;
  return {
    id,
    registry_id,
    description,
    amount: String(amount),
    original_amount: String(original_amount),
    type,
    exercise_id: params[5],
    installment_current: params[6],
    installment_total: params[7],
    recurring_disabled: params[8],
    recurring_group_id: params[9],
    notes: params[10],
    split_json: params[11],
    related_transaction_id: params[14] ?? null,
    creator_id: params[12],
    user_paid: params[13],
    created_at: CREATED_AT,
  };
}

/** A two-member book where the caller is a member; each INSERT answers with its own row. */
function stubWrites(ids = ["tx-new"]) {
  __setQueryResult((text, params) => {
    if (text.includes("SELECT 1 FROM registry_members")) return { rows: [{ exists: true }] };
    if (text.includes("INSERT INTO transactions")) {
      // 15 parameters per row; a batch insert leaves out the related transaction.
      const width = ids.length > 1 ? 14 : 15;
      return {
        rows: ids.map((id, i) => rowFromInsert(params.slice(i * width, (i + 1) * width), id)),
      };
    }
    return { rows: [] };
  });
}

/** Statements that touched the balance table, in order. */
const balanceWrites = () => __queryLog.filter((c) => c.text.includes("transaction_balances"));

/** The balance rows written so far: `[transaction id, user id, amount]`, in statement order. */
function deltaRows(): unknown[][] {
  return balanceWrites()
    .filter((c) => c.text.includes("INSERT"))
    .flatMap((c) =>
      Array.from({ length: c.params.length / 3 }, (_, i) => c.params.slice(i * 3, i * 3 + 3)),
    );
}

/** A statement as one line of text, however it was wrapped in the source. */
const oneLine = (call: { text: string }) => call.text.replace(/\s+/g, " ");

beforeEach(() => {
  clearAll();
  __resetDbStub();
});

describe("createTransaction — the balance a new transaction persists", () => {
  it("a payment credits the payer and debits the recipient", async () => {
    stubWrites();
    await createTransaction(transaction("pago", "u-1", 30, [share("u-2", 30)]), "u-1");
    assertEquals(deltaRows(), [
      ["tx-new", "u-1", 30],
      ["tx-new", "u-2", -30],
    ]);
  });

  it("an expense credits the payer for what they fronted and debits each share", async () => {
    stubWrites();
    await createTransaction(
      transaction("unico", "u-1", 100, [
        share("u-1", 25),
        share("u-2", 25),
        share("u-3", 25),
        share("u-4", 25),
      ]),
      "u-1",
    );
    assertEquals(deltaRows(), [
      ["tx-new", "u-1", 75],
      ["tx-new", "u-2", -25],
      ["tx-new", "u-3", -25],
      ["tx-new", "u-4", -25],
    ]);
  });

  it("credits the payer the whole amount when they take no share", async () => {
    stubWrites();
    await createTransaction(
      transaction("unico", "u-1", 30, [share("u-2", 15), share("u-3", 15)]),
      "u-1",
    );
    assertEquals(deltaRows(), [
      ["tx-new", "u-2", -15],
      ["tx-new", "u-3", -15],
      ["tx-new", "u-1", 30],
    ]);
  });

  it("stores the cents the book's line dealt, not the ones the form sent", async () => {
    // $10.10 between three cannot be split evenly. The form, guessing, put
    // the odd cent on u-2; an empty line gives the turn to u-1. The balance
    // has to follow what was stored, or the payer is credited a cent that
    // went to someone else.
    __setQueryResult((text, params) => {
      if (text.includes("SELECT 1 FROM registry_members")) return { rows: [{ exists: true }] };
      if (text.includes("remainder_queue = remainder_queue"))
        return { rows: [{ remainder_queue: [] }] };
      if (text.includes("INSERT INTO transactions")) return { rows: [rowFromInsert(params)] };
      return { rows: [] };
    });
    await createTransaction(
      {
        ...transaction("unico", "u-1", 10.1, [
          share("u-1", 3.36),
          share("u-2", 3.37),
          share("u-3", 3.37),
        ]),
        splitMode: "auto",
      },
      "u-1",
    );
    assertEquals(deltaRows(), [
      ["tx-new", "u-1", 6.73],
      ["tx-new", "u-2", -3.37],
      ["tx-new", "u-3", -3.36],
    ]);
  });

  it("an instalment counts per instalment, not the whole series", async () => {
    stubWrites();
    await createTransaction(
      {
        ...transaction("parcialidad", "u-2", 1200, [share("u-1", 600), share("u-2", 600)]),
        installmentCurrent: 1,
        installmentTotal: 12,
      },
      "u-2",
    );
    assertEquals(deltaRows(), [
      ["tx-new", "u-1", -50],
      ["tx-new", "u-2", 50],
    ]);
  });

  it("writes the balance rows after the transaction and before its stamp", async () => {
    stubWrites();
    await createTransaction(transaction("pago", "u-1", 30, [share("u-2", 30)]), "u-1");
    const texts = __queryLog.map((c) => c.text);
    const insert = texts.findIndex((t) => t.includes("INSERT INTO transactions ("));
    const balance = texts.findIndex((t) => t.includes("INSERT INTO transaction_balances"));
    const stamp = texts.findIndex((t) => t.includes("UPDATE registries SET last_modified"));
    assertEquals(insert !== -1 && insert < balance && balance < stamp, true);
  });
});

describe("updateTransaction — the balance an edit persists", () => {
  /** The stored row is `stored`; the UPDATE answers with `edited`. */
  function stubEdit(stored: Record<string, unknown>, edited: Record<string, unknown>) {
    __setQueryResult((text) => {
      if (text.includes("FOR UPDATE")) return { rows: [stored] };
      if (text.startsWith("UPDATE transactions")) return { rows: [edited] };
      return { rows: [] };
    });
  }

  /** A $30 payment from u-1 to u-2, as stored. */
  function paymentRow(amount: string) {
    return {
      id: "tx-1",
      registry_id: "reg-1",
      description: "Lunch",
      amount,
      original_amount: amount,
      type: "pago",
      exercise_id: null,
      installment_current: null,
      installment_total: null,
      recurring_disabled: false,
      recurring_group_id: "grp-1",
      notes: "",
      split_json: { splits: [{ userId: "u-2", percentage: 100, amount: Number(amount) }] },
      related_transaction_id: null,
      creator_id: "u-1",
      user_paid: "u-1",
      created_at: CREATED_AT,
    };
  }

  it("an edit to the amount replaces the balance rows with the edited figures", async () => {
    stubEdit(paymentRow("30.00"), paymentRow("45.00"));
    await updateTransaction("tx-1", { originalAmount: 45, amount: 45 }, "u-1");
    // The old rows go first: the same keys are written again.
    assertEquals(
      balanceWrites().map((c) => [oneLine(c).split(" ON CONFLICT")[0], c.params]),
      [
        ["DELETE FROM transaction_balances WHERE transaction_id = $1", ["tx-1"]],
        [
          "INSERT INTO transaction_balances (transaction_id, user_id, amount) VALUES ($1, $2, $3), ($4, $5, $6)",
          ["tx-1", "u-1", 45, "tx-1", "u-2", -45],
        ],
      ],
    );
  });

  it("drops the rows of whoever left the split, instead of leaving a stale debt", async () => {
    // u-1 paid $30 for u-2 and u-3; the expense is re-split between u-2 only.
    const split = (userIds: string[]) => ({
      splits: userIds.map((userId) => ({ userId, percentage: 0, amount: 30 / userIds.length })),
    });
    const stored = { ...paymentRow("30.00"), type: "unico", split_json: split(["u-2", "u-3"]) };
    stubEdit(stored, { ...stored, split_json: split(["u-2"]) });
    await updateTransaction("tx-1", { splitJson: split(["u-2"]) as TransactionSplit }, "u-1");
    // u-3 owed $15 before the edit and nothing after: no row of theirs may survive.
    assertEquals(
      balanceWrites()[0]?.text.startsWith("DELETE FROM transaction_balances WHERE transaction_id"),
      true,
    );
    assertEquals(deltaRows(), [
      ["tx-1", "u-2", -30],
      ["tx-1", "u-1", 30],
    ]);
  });

  it("an edit that leaves the money alone touches no balance row", async () => {
    stubEdit(paymentRow("30.00"), { ...paymentRow("30.00"), description: "Dinner" });
    await updateTransaction("tx-1", { description: "Dinner" }, "u-1");
    assertEquals(balanceWrites(), []);
  });
});

describe("batchCloneTransactions — the balance each clone persists", () => {
  it("writes every clone's balance rows in one statement, each under its own id", async () => {
    // Two more instalments of a $1,200 series over 12 months, split evenly.
    const source = {
      id: "tx-1",
      registry_id: "reg-1",
      description: "Rent",
      amount: "1200",
      original_amount: "1200",
      type: "parcialidad",
      exercise_id: "ex-1",
      installment_current: 3,
      installment_total: 12,
      recurring_disabled: false,
      recurring_group_id: "grp-1",
      notes: "",
      split_json: {
        splits: [
          { userId: "u-1", percentage: 50, amount: 600 },
          { userId: "u-2", percentage: 50, amount: 600 },
        ],
      },
      related_transaction_id: null,
      creator_id: "u-1",
      user_paid: "u-1",
      created_at: CREATED_AT,
    };
    __setQueryResult((text, params) => {
      if (text.includes("id = ANY")) return { rows: [source] };
      if (text.includes("INSERT INTO transactions")) {
        return {
          rows: [
            rowFromInsert(params.slice(0, 14), "clone-1"),
            rowFromInsert(params.slice(14, 28), "clone-2"),
          ],
        };
      }
      return { rows: [] };
    });
    const cloned = await batchCloneTransactions([{ id: "tx-1", quantity: 2 }], "u-1");
    assertEquals(
      cloned.map((t) => t.id),
      ["clone-1", "clone-2"],
    );
    assertEquals(deltaRows(), [
      ["clone-1", "u-1", 50],
      ["clone-1", "u-2", -50],
      ["clone-2", "u-1", 50],
      ["clone-2", "u-2", -50],
    ]);
    assertEquals(balanceWrites().length, 1);
  });
});

describe("getBalanceFromDeltas", () => {
  const balanceQuery = () =>
    __queryLog.find((c) => c.text.includes("FROM transaction_balances tb"));

  it("is the sum of the member's balance rows, with the ledger's sign", async () => {
    __setQueryResult(() => ({ rows: [{ balance: "33.33" }] }));
    assertEquals(await getBalanceFromDeltas("u-1", "reg-1"), 33.33);
    assertEquals(balanceQuery()?.params, ["u-1", "reg-1"]);
  });

  it("sums the active period only: a closed cut's rows are history", async () => {
    __setQueryResult(() => ({ rows: [{ balance: "0" }] }));
    await getBalanceFromDeltas("u-1", "reg-1");
    const sql = oneLine(balanceQuery()!);
    assertEquals(
      sql.includes("tb.user_id = $1 AND t.registry_id = $2 AND t.exercise_id IS NULL"),
      true,
    );
  });

  it("is 0 for a member with no balance rows", async () => {
    __setQueryResult(() => ({ rows: [{ balance: "0" }] }));
    assertEquals(await getBalanceFromDeltas("u-1", "reg-1"), 0);
  });
});

describe("computePersonalTotal", () => {
  // A paid a $100 expense four ways; B then paid C $10.
  const expense = transaction(
    "unico",
    "A",
    100,
    [25, 25, 25, 25].map((n, i) => share("ABCD"[i], n)),
  );
  const payment = transaction("pago", "B", 10, [share("C", 10)]);

  it("adds what the member fronted and paid out, and subtracts what they owe", () => {
    assertEquals(computePersonalTotal([expense, payment], "A"), 75);
    assertEquals(computePersonalTotal([expense, payment], "B"), -15);
    assertEquals(computePersonalTotal([expense, payment], "C"), -35);
    assertEquals(computePersonalTotal([expense, payment], "D"), -25);
  });

  it("leaves out whoever took no part", () => {
    assertEquals(computePersonalTotal([expense, payment], "E"), 0);
    assertEquals(computePersonalTotal([], "A"), 0);
  });

  it("counts an adjustment like a payment", () => {
    const ajuste = transaction("ajuste", "A", 15, [share("D", 15)]);
    assertEquals(computePersonalTotal([ajuste], "A"), 15);
    assertEquals(computePersonalTotal([ajuste], "D"), -15);
  });

  it("counts an instalment series per instalment", () => {
    const instalments = {
      ...transaction("parcialidad", "B", 1200, [share("A", 600), share("B", 600)]),
      installmentCurrent: 1,
      installmentTotal: 12,
    };
    assertEquals(computePersonalTotal([instalments], "B"), 50);
    assertEquals(computePersonalTotal([instalments], "A"), -50);
  });

  it("adds up to nothing across everyone in the book", () => {
    const totals = "ABCD".split("").map((id) => computePersonalTotal([expense, payment], id));
    assertEquals(Math.round(totals.reduce((s, t) => s + t, 0) * 100), 0);
  });
});

describe("getExercisePersonalTotals", () => {
  const totalsQueries = () => __queryLog.filter((c) => c.text.includes("exercise_id = ANY"));

  it("asks for the cuts it has not added up yet, and never twice", async () => {
    __setQueryResult(() => ({ rows: [] }));
    const first = await getExercisePersonalTotals(["ex-1", "ex-2"], "u-1");
    assertEquals(
      [...first],
      [
        ["ex-1", 0],
        ["ex-2", 0],
      ],
    );
    assertEquals(
      totalsQueries().map((c) => c.params),
      [[["ex-1", "ex-2"]]],
    );

    const second = await getExercisePersonalTotals(["ex-1", "ex-2", "ex-3"], "u-1");
    assertEquals([...second.keys()].sort(), ["ex-1", "ex-2", "ex-3"]);
    assertEquals(
      totalsQueries().map((c) => c.params),
      [[["ex-1", "ex-2"]], [["ex-3"]]],
    );
  });

  it("adds each cut up from its rows as the database returns them", async () => {
    // ex-1: A fronted $30 for B alone. ex-2: B gave A $10.
    const row = (
      exercise_id: string,
      type: string,
      user_paid: string,
      original_amount: string,
      userId: string,
    ) => ({
      exercise_id,
      type,
      user_paid,
      original_amount,
      installment_total: null,
      split_json: JSON.stringify({
        splits: [{ userId, amount: Number(original_amount), percentage: 100 }],
      }),
    });
    __setQueryResult(() => ({
      rows: [row("ex-1", "unico", "A", "30.00", "B"), row("ex-2", "pago", "B", "10.00", "A")],
    }));
    const totals = await getExercisePersonalTotals(["ex-1", "ex-2"], "A");
    assertEquals(totals.get("ex-1"), 30);
    assertEquals(totals.get("ex-2"), -10);
  });

  it("asks nothing without a cut to add up, or without a member", async () => {
    assertEquals((await getExercisePersonalTotals([], "u-1")).size, 0);
    assertEquals((await getExercisePersonalTotals(["ex-1"], "")).size, 0);
    assertEquals(__queryLog, []);
  });
});
