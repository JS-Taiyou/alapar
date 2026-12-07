/**
 * Tests for the shared transaction-form parser. These rules are the balance
 * integrity boundary: whatever passes here gets persisted and summed into
 * balances verbatim.
 */
import { assertEquals } from "@test/compat";
import { describe, it } from "@test/compat";
import { parseTransactionForm } from "./transaction-validation";

function form(overrides: Record<string, string> = {}): FormData {
  const fd = new FormData();
  const defaults: Record<string, string> = {
    description: "Dinner",
    amount: "100",
    originalAmount: "100",
    type: "unico",
    userPaid: "u1",
    registryId: "r1",
    splitJson: JSON.stringify({
      splits: [
        { userId: "u1", percentage: 50, amount: 50 },
        { userId: "u2", percentage: 50, amount: 50 },
      ],
    }),
  };
  for (const [k, v] of Object.entries({ ...defaults, ...overrides })) {
    fd.append(k, v);
  }
  return fd;
}

describe("parseTransactionForm — accepted", () => {
  it("parses a valid expense form", () => {
    const result = parseTransactionForm(form());
    assertEquals(result.ok, true);
  });

  it("accepts a split within rounding tolerance of the total", () => {
    const result = parseTransactionForm(
      form({
        splitJson: JSON.stringify({
          splits: [
            { userId: "u1", percentage: 33.33, amount: 33.33 },
            { userId: "u2", percentage: 33.33, amount: 33.33 },
            { userId: "u3", percentage: 33.34, amount: 33.34 },
          ],
        }),
      }),
    );
    assertEquals(result.ok, true);
  });

  it("accepts pagos whose single split is the recipient", () => {
    const result = parseTransactionForm(
      form({
        type: "pago",
        splitJson: JSON.stringify({
          splits: [{ userId: "u2", percentage: 100, amount: 100 }],
        }),
      }),
    );
    assertEquals(result.ok, true);
  });

  it("accepts linked payments that sum to at most the pago amount", () => {
    const result = parseTransactionForm(
      form({
        type: "pago",
        transactionPayments: JSON.stringify([
          { expenseId: "tx-1", amount: 60 },
          { expenseId: "tx-2", amount: 40 },
        ]),
        splitJson: JSON.stringify({
          splits: [{ userId: "u2", percentage: 100, amount: 100 }],
        }),
      }),
    );
    assertEquals(result.ok, true);
  });

  it("accepts an empty transactionPayments array (clearing links on edit)", () => {
    const result = parseTransactionForm(
      form({
        type: "pago",
        transactionPayments: "[]",
        splitJson: JSON.stringify({
          splits: [{ userId: "u2", percentage: 100, amount: 100 }],
        }),
      }),
    );
    assertEquals(result.ok, true);
  });
});

describe("parseTransactionForm — rejected", () => {
  it("rejects splits that don't sum to the expense total", () => {
    const result = parseTransactionForm(
      form({
        splitJson: JSON.stringify({
          splits: [
            { userId: "u1", percentage: 50, amount: 50 },
            { userId: "u2", percentage: 50, amount: 20 },
          ],
        }),
      }),
    );
    assertEquals(result.ok, false);
  });

  it("rejects negative split amounts", () => {
    // The shares add up to the total and carry valid percentages: only the
    // sign of the amount can refuse this split.
    const result = parseTransactionForm(
      form({
        splitJson: JSON.stringify({
          splits: [
            { userId: "u1", percentage: 50, amount: -5 },
            { userId: "u2", percentage: 50, amount: 105 },
          ],
        }),
      }),
    );
    assertEquals(result, { ok: false, error: "Monto inválido en el split" });
  });

  it("rejects a non-numeric split amount", () => {
    const result = parseTransactionForm(
      form({
        splitJson: JSON.stringify({
          splits: [{ userId: "u1", percentage: 100, amount: "100" }],
        }),
      }),
    );
    assertEquals(result.ok, false);
  });

  it("rejects an unknown transaction type", () => {
    const result = parseTransactionForm(form({ type: "heist" }));
    assertEquals(result.ok, false);
  });

  it("rejects a zero or negative amount", () => {
    assertEquals(parseTransactionForm(form({ amount: "0" })).ok, false);
    assertEquals(parseTransactionForm(form({ amount: "-5" })).ok, false);
  });

  it("rejects an absurdly large amount", () => {
    const result = parseTransactionForm(form({ amount: "1e12" }));
    assertEquals(result.ok, false);
  });

  it("rejects linked payments exceeding the pago amount", () => {
    const result = parseTransactionForm(
      form({
        type: "pago",
        transactionPayments: JSON.stringify([
          { expenseId: "tx-1", amount: 90 },
          { expenseId: "tx-2", amount: 90 },
        ]),
        splitJson: JSON.stringify({
          splits: [{ userId: "u2", percentage: 100, amount: 100 }],
        }),
      }),
    );
    assertEquals(result.ok, false);
  });

  it("rejects a linked payment entry with a non-numeric amount", () => {
    const result = parseTransactionForm(
      form({
        type: "pago",
        transactionPayments: JSON.stringify([{ expenseId: "tx-1" }]),
        splitJson: JSON.stringify({
          splits: [{ userId: "u2", percentage: 100, amount: 100 }],
        }),
      }),
    );
    assertEquals(result.ok, false);
  });

  it("rejects installments out of range", () => {
    assertEquals(
      parseTransactionForm(form({ type: "parcialidad", installmentTotal: "0" })).ok,
      false,
    );
    assertEquals(
      parseTransactionForm(
        form({
          type: "parcialidad",
          installmentTotal: "6",
          installmentCurrent: "9",
        }),
      ).ok,
      false,
    );
  });
});

describe("parseTransactionForm — who a payment moves money between", () => {
  const selfPayment = { ok: false, error: "El destinatario debe ser distinto del pagador" };

  // Everything else about these forms is valid: a description, an amount, a
  // payer. Only the recipient can refuse them.
  const paymentForm = (type: string, splits: unknown[]) =>
    form({ type, splitJson: JSON.stringify({ splits }) });

  for (const type of ["pago", "ajuste"]) {
    it(`rejects a ${type} to the payer themselves`, () => {
      // The payer would be credited with nobody debited across: the amount
      // would be minted.
      const result = parseTransactionForm(
        paymentForm(type, [{ userId: "u1", percentage: 100, amount: 100 }]),
      );
      assertEquals(result, selfPayment);
    });

    it(`rejects a ${type} with no recipient`, () => {
      assertEquals(parseTransactionForm(paymentForm(type, [])), selfPayment);
    });

    it(`rejects a ${type} with more than one recipient`, () => {
      // Only the first entry is debited; a second one is money that looks
      // moved and is not.
      const result = parseTransactionForm(
        paymentForm(type, [
          { userId: "u2", percentage: 100, amount: 100 },
          { userId: "u3", percentage: 0, amount: 0 },
        ]),
      );
      assertEquals(result, selfPayment);
    });
  }

  it("accepts an ajuste from one person to another", () => {
    const result = parseTransactionForm(
      paymentForm("ajuste", [{ userId: "u2", percentage: 100, amount: 100 }]),
    );
    assertEquals(result.ok, true);
  });
});

describe("parseTransactionForm — split mode", () => {
  it("reads the mode the form sends", () => {
    for (const splitMode of ["auto", "percentage", "fixed"]) {
      const parsed = parseTransactionForm(form({ splitMode }));
      assertEquals(parsed.ok && parsed.data.splitMode, splitMode);
    }
  });

  it("reads no mode from a form that sends none, or an empty one", () => {
    const plain = parseTransactionForm(form());
    assertEquals(plain.ok && plain.data.splitMode, undefined);
    const empty = parseTransactionForm(form({ splitMode: "" }));
    assertEquals(empty.ok && empty.data.splitMode, undefined);
  });

  it("rejects a mode the server does not know", () => {
    assertEquals(parseTransactionForm(form({ splitMode: "coin-toss" })).ok, false);
  });
});
