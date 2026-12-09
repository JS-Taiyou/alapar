/**
 * Tests for the single-transaction route handler (PUT), focused on the S7
 * cross-reference validation: payer/split users must be participants of the
 * transaction's registry, and related/payment transaction ids must resolve
 * inside the same registry.
 */
import { assertEquals } from "@test/compat";
import { beforeEach, describe, expect, it, vi } from "@test/compat";
import * as handler from "./[id]";
import { formRequest, makeCtx, mkParticipant } from "@test/helpers";
import {
  __queryLog,
  __resetDbStub,
  __setQueryResult,
  __stubAccess,
  __unscopedWrites,
  __writes,
} from "@test/fixtures/db_stub";

const URL = "https://test.local/api/transactions/tx-1";
const participants = [mkParticipant("u1"), mkParticipant("u2")];

function userCtx(req: Request) {
  return makeCtx({
    req,
    params: { id: "tx-1" },
    locals: {
      user: { id: "u1" } as never,
      activeRegistry: { id: "r1", name: "R" } as never,
      participants,
    },
  });
}

function txRow(id: string, registryId: string) {
  return {
    id,
    registry_id: registryId,
    description: "Dinner",
    amount: "100",
    original_amount: "100",
    type: "unico",
    exercise_id: null,
    installment_current: null,
    installment_total: null,
    recurring_disabled: false,
    recurring_group_id: "g1",
    notes: "",
    split_json: { splits: [{ userId: "u1", percentage: 100, amount: 100 }] },
    related_transaction_id: null,
    creator_id: "u1",
    user_paid: "u1",
    created_at: "2024-01-01",
  };
}

function validFields(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    description: "Dinner",
    amount: "100",
    userPaid: "u1",
    splitJson: JSON.stringify({
      splits: [{ userId: "u1", percentage: 100, amount: 100 }],
    }),
    ...overrides,
  };
}

/** Stub getTransactionById (SELECT) + updateTransaction (lock, UPDATE RETURNING). */
function stubTxFound() {
  __setQueryResult((text) => {
    if (text.includes("SELECT * FROM transactions WHERE id = $1")) {
      return { rows: [txRow("tx-1", "r1")] };
    }
    if (text.includes("FOR UPDATE")) {
      return { rows: [txRow("tx-1", "r1")] };
    }
    if (text.includes("id = ANY")) {
      return { rows: [txRow("tx-2", "r1")] };
    }
    if (text.includes("UPDATE transactions")) {
      return { rows: [txRow("tx-1", "r1")] };
    }
    return { rows: [] };
  });
}

beforeEach(() => __resetDbStub());

describe("transaction PUT — basics", () => {
  it("returns 401 when there is no user", async () => {
    const ctx = makeCtx({
      req: formRequest(URL, validFields()),
      params: { id: "tx-1" },
      locals: { user: null },
    });
    const res = await handler.PUT!(ctx as never);
    assertEquals(res.status, 401);
  });

  it("returns 404 when the transaction doesn't exist", async () => {
    __setQueryResult(() => ({ rows: [] }));
    const ctx = userCtx(formRequest(URL, validFields()));
    const res = await handler.PUT!(ctx as never);
    assertEquals(res.status, 404);
  });

  it("hands the push and the version mirror to waitUntil, so both outlive the response", async () => {
    // Workers cancels whatever is still pending when the response leaves, so
    // the push service's answer (and the mirror write) would never arrive.
    stubTxFound();
    const waitUntil = vi.fn();
    const ctx = makeCtx({
      req: formRequest(URL, validFields()),
      params: { id: "tx-1" },
      locals: {
        user: { id: "u1" } as never,
        activeRegistry: { id: "r1", name: "R" } as never,
        participants,
        cfContext: { waitUntil } as never,
      },
    });
    const res = await handler.PUT!(ctx as never);
    assertEquals(res.status, 200);
    expect(waitUntil).toHaveBeenCalledTimes(2);
    // Neither piece of background work fails (no VAPID keys: the push no-ops).
    await Promise.all(waitUntil.mock.calls.map(([work]) => work));
  });
});

describe("transaction PUT — cross-reference validation (S7)", () => {
  it("rejects a userPaid that isn't a participant of the registry with 400", async () => {
    stubTxFound();
    const ctx = userCtx(formRequest(URL, validFields({ userPaid: "u-x" })));
    const res = await handler.PUT!(ctx as never);
    assertEquals(res.status, 400);
  });

  it("rejects a split userId that isn't a participant of the registry with 400", async () => {
    stubTxFound();
    const ctx = userCtx(
      formRequest(
        URL,
        validFields({
          splitJson: JSON.stringify({
            splits: [{ userId: "u-x", percentage: 100, amount: 100 }],
          }),
        }),
      ),
    );
    const res = await handler.PUT!(ctx as never);
    assertEquals(res.status, 400);
  });

  it("rejects a relatedTransactionId from another registry with 400", async () => {
    __setQueryResult((text) => {
      if (text.includes("SELECT * FROM transactions WHERE id = $1")) {
        return { rows: [txRow("tx-1", "r1")] };
      }
      if (text.includes("id = ANY")) {
        return { rows: [txRow("tx-2", "r-foreign")] };
      }
      return { rows: [] };
    });
    const ctx = userCtx(formRequest(URL, validFields({ relatedTransactionId: "tx-2" })));
    const res = await handler.PUT!(ctx as never);
    assertEquals(res.status, 400);
  });

  it("rejects a transactionPayments expenseId from another registry with 400", async () => {
    __setQueryResult((text) => {
      if (text.includes("SELECT * FROM transactions WHERE id = $1")) {
        return { rows: [txRow("tx-1", "r1")] };
      }
      if (text.includes("id = ANY")) {
        return { rows: [txRow("tx-9", "r-foreign")] };
      }
      return { rows: [] };
    });
    const ctx = userCtx(
      formRequest(
        URL,
        validFields({
          transactionPayments: JSON.stringify([{ expenseId: "tx-9", amount: 50 }]),
        }),
      ),
    );
    const res = await handler.PUT!(ctx as never);
    assertEquals(res.status, 400);
  });

  it("updates and returns 200 when all references stay inside the registry", async () => {
    stubTxFound();
    const ctx = userCtx(formRequest(URL, validFields({ relatedTransactionId: "tx-2" })));
    const res = await handler.PUT!(ctx as never);
    assertEquals(res.status, 200);
    assertEquals((await res.json()).lastModified, null);
    const update = __queryLog.find((c) => c.text.startsWith("UPDATE transactions SET"));
    assertEquals(update!.params[0], "Dinner");
    assertEquals(update!.params.includes("tx-2"), true);
  });
});

describe("transaction PUT — the money rules of POST run on edits too", () => {
  it("refuses an expense whose shares don't add up to its total, and writes nothing", async () => {
    // $50 and $20 for a $100 expense would drop $30 of the book's money. The
    // transaction is found and the stub lets the UPDATE through: only the
    // sum rule can refuse it.
    stubTxFound();
    const ctx = userCtx(
      formRequest(
        URL,
        validFields({
          splitJson: JSON.stringify({
            splits: [
              { userId: "u1", percentage: 50, amount: 50 },
              { userId: "u2", percentage: 50, amount: 20 },
            ],
          }),
        }),
      ),
    );
    const res = await handler.PUT!(ctx as never);
    assertEquals(res.status, 400);
    assertEquals(await res.json(), { error: "El split debe sumar el monto total" });
    assertEquals(__writes(), []);
  });
});

describe("transaction PUT — a payment moves money between two people", () => {
  // The transaction is found and the payer is a participant of its book; the
  // stub lets the UPDATE through, so only the recipient can refuse the edit.
  const payment = (splits: unknown[]) =>
    validFields({ type: "pago", splitJson: JSON.stringify({ splits }) });

  it("refuses to edit a transaction into a payment to its own payer, and writes nothing", async () => {
    stubTxFound();
    const ctx = userCtx(
      formRequest(URL, payment([{ userId: "u1", percentage: 100, amount: 100 }])),
    );
    const res = await handler.PUT!(ctx as never);
    assertEquals(res.status, 400);
    assertEquals(await res.json(), { error: "El destinatario debe ser distinto del pagador" });
    assertEquals(__writes(), []);
  });

  it("refuses a payment with no recipient", async () => {
    stubTxFound();
    const res = await handler.PUT!(userCtx(formRequest(URL, payment([]))) as never);
    assertEquals(res.status, 400);
    assertEquals(__writes(), []);
  });

  it("edits a payment from one participant to another", async () => {
    stubTxFound();
    const ctx = userCtx(
      formRequest(URL, payment([{ userId: "u2", percentage: 100, amount: 100 }])),
    );
    const res = await handler.PUT!(ctx as never);
    assertEquals(res.status, 200);
  });
});

describe("transaction PUT — the book's line for leftover cents", () => {
  const even = (first: number, second: number) =>
    JSON.stringify({
      splits: [
        { userId: "u1", percentage: 50, amount: first },
        { userId: "u2", percentage: 50, amount: second },
      ],
    });

  /** A $10.11 expense saved with `stored`, in a book whose line is `line`. */
  function stubSaved(stored: unknown, line: string[]) {
    const row: Record<string, unknown> = {
      ...txRow("tx-1", "r1"),
      amount: "10.11",
      original_amount: "10.11",
      split_json: stored,
    };
    __setQueryResult((text) => {
      if (text.includes("remainder_queue = remainder_queue")) {
        return { rows: [{ remainder_queue: line }] };
      }
      if (text.includes("id = ANY")) return { rows: [] };
      return { rows: [row] };
    });
  }
  const lineWrites = () =>
    __queryLog.filter((c) => c.text.includes("UPDATE registries SET remainder_queue = $2"));

  it("an edit that leaves the split alone returns the line untouched", async () => {
    stubSaved(even(5.06, 5.05), ["u1", "u2"]);
    const ctx = userCtx(
      formRequest(
        URL,
        validFields({ amount: "10.11", splitJson: even(5.06, 5.05), splitMode: "auto" }),
      ),
    );
    const res = await handler.PUT!(ctx as never);
    assertEquals(res.status, 200);
    assertEquals(lineWrites().length, 0);
    assertEquals("remainderQueue" in (await res.json()), false);
  });

  it("an edit that moves the cent is dealt against the line and reports it", async () => {
    // The amount became $10.21 and the form, predicting from the line, put the
    // cent on u2; u1 is first in line, so the server moves it to u1.
    stubSaved(
      JSON.stringify({
        splits: [
          { userId: "u1", percentage: 50, amount: 5.06 },
          { userId: "u2", percentage: 50, amount: 5.05 },
        ],
        mode: "auto",
      }),
      ["u1", "u2"],
    );
    const ctx = userCtx(
      formRequest(
        URL,
        validFields({ amount: "10.21", splitJson: even(5.1, 5.11), splitMode: "auto" }),
      ),
    );
    const res = await handler.PUT!(ctx as never);
    assertEquals(res.status, 200);
    const body = await res.json();
    const update = __queryLog.find((c) => c.text.startsWith("UPDATE transactions SET"));
    const splitIndex = Number(update!.text.match(/split_json = \$(\d+)/)![1]);
    assertEquals(JSON.parse(String(update!.params[splitIndex - 1])), {
      mode: "auto",
      splits: [
        { userId: "u1", percentage: 50, amount: 5.11 },
        { userId: "u2", percentage: 50, amount: 5.1 },
      ],
    });
    assertEquals(body.remainderQueue, ["u2", "u1"]);
    assertEquals(lineWrites()[0]?.params, ["r1", '["u2","u1"]']);
  });
});

describe("transaction PUT — a transaction that is not the caller's", () => {
  it("is refused, and nothing is written, when the caller is not in its book", async () => {
    // The participants check passes because the book is the active one in
    // the request; the store's own scope is what refuses the edit. The stub
    // lets an unscoped write through.
    __stubAccess("outsider", [txRow("tx-1", "r1")]);
    const res = await handler.PUT!(userCtx(formRequest(URL, validFields())) as never);
    assertEquals(res.status, 403);
    assertEquals(__unscopedWrites(), []);
  });
});

describe("transaction DELETE", () => {
  const STAMP = "2026-12-07T10:00:00.000Z";
  const deleteCtx = () => userCtx(new Request(URL, { method: "DELETE" }));
  const deletes = () => __queryLog.filter((c) => c.text.startsWith("DELETE FROM transactions"));

  it("returns 401 when there is no user, without touching the database", async () => {
    const ctx = makeCtx({
      req: new Request(URL, { method: "DELETE" }),
      params: { id: "tx-1" },
      locals: { user: null },
    });
    assertEquals((await handler.DELETE!(ctx as never)).status, 401);
    assertEquals(__queryLog, []);
  });

  it("answers 404 when there is no such transaction, and leaves no trace", async () => {
    // The DELETE matched nothing: the book's version must not move either.
    __setQueryResult(() => ({ rows: [], rowCount: 0 }));
    const res = await handler.DELETE!(deleteCtx() as never);
    assertEquals(res.status, 404);
    assertEquals(__unscopedWrites(), []);
  });

  it("answers 404 for a transaction in a book the user is not in, and writes nothing", async () => {
    // The transaction is there for anyone to find; only the membership in
    // the DELETE keeps it. The stub lets an unscoped statement through.
    __stubAccess("outsider", [txRow("tx-1", "r-foreign")]);
    const res = await handler.DELETE!(deleteCtx() as never);
    assertEquals(res.status, 404);
    assertEquals(__unscopedWrites(), []);
  });

  it("deletes for a member and returns the book's new version", async () => {
    __stubAccess("member", [{ ...txRow("tx-1", "r1"), last_modified: STAMP }]);
    const res = await handler.DELETE!(deleteCtx() as never);
    assertEquals(res.status, 200);
    assertEquals(await res.json(), { lastModified: STAMP });
    assertEquals(deletes()[0]?.params, ["tx-1", "u1"]);
  });
});
