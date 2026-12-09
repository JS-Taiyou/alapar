/**
 * Tests for the transactions collection route handler.
 *
 * Focuses on the POST field-validation matrix (all the 400/401 paths that run
 * before createTransaction) and the GET ETag 304 short-circuit. The store
 * calls run against the stubbed query.
 */
import { assertEquals } from "@test/compat";
import { beforeEach, describe, expect, it, vi } from "@test/compat";
import * as handler from "./index";
import { formRequest, makeCtx, mkKv, mkParticipant } from "@test/helpers";
import { __queryLog, __resetDbStub, __setQueryResult, __writes } from "@test/fixtures/db_stub";
import { FREE_LIMITS } from "@/lib/entitlements";
import { setVersionNamespace } from "@/lib/registry-version";

const URL = "https://test.local/api/transactions";
const participants = [mkParticipant("u1"), mkParticipant("u2")];

function userCtx(req: Request) {
  return makeCtx({
    req,
    locals: {
      user: { id: "u1" } as never,
      activeRegistry: { id: "r1", name: "R" } as never,
      participants,
    },
  });
}

function anonCtx(req: Request) {
  return makeCtx({ req, locals: { user: null } });
}

function validFields(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    description: "Dinner",
    amount: "100",
    userPaid: "u1",
    registryId: "r1",
    splitJson: JSON.stringify({
      splits: [{ userId: "u1", percentage: 100, amount: 100 }],
    }),
    ...overrides,
  };
}

beforeEach(() => __resetDbStub());

describe("transactions POST — auth", () => {
  it("returns 401 when there is no user", async () => {
    const ctx = anonCtx(formRequest(URL, validFields()));
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 401);
  });
});

describe("transactions POST — field validation", () => {
  it("rejects a missing description with 400", async () => {
    const ctx = userCtx(formRequest(URL, validFields({ description: "" })));
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 400);
  });

  it("rejects a whitespace-only description with 400", async () => {
    const ctx = userCtx(formRequest(URL, validFields({ description: "   " })));
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 400);
  });

  it("rejects a missing amount with 400", async () => {
    const ctx = userCtx(formRequest(URL, validFields({ amount: "" })));
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 400);
  });

  it("rejects a non-numeric amount with 400", async () => {
    const ctx = userCtx(formRequest(URL, validFields({ amount: "abc" })));
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 400);
  });

  it("rejects Infinity from a huge amount with 400", async () => {
    const ctx = userCtx(formRequest(URL, validFields({ amount: "Infinity" })));
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 400);
  });

  it("rejects a missing userPaid with 400", async () => {
    const ctx = userCtx(formRequest(URL, validFields({ userPaid: "" })));
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 400);
  });

  it("rejects a missing registryId with 400", async () => {
    const ctx = userCtx(formRequest(URL, validFields({ registryId: "" })));
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 400);
  });

  it("rejects an invalid transactionPayments JSON with 400", async () => {
    const ctx = userCtx(formRequest(URL, validFields({ transactionPayments: "not-json" })));
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 400);
  });

  it("rejects an invalid splitJson with 400", async () => {
    const ctx = userCtx(formRequest(URL, validFields({ splitJson: "not-json" })));
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 400);
  });

  it("rejects an expense whose shares don't add up to its total, and writes nothing", async () => {
    // $50 and $20 for a $100 expense: $30 of the book's money would go
    // missing from the balances. The stub would let the INSERT through.
    __setQueryResult(() => ({ rows: [{ id: "tx-new", registry_id: "r1" }] }));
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
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 400);
    assertEquals(await res.json(), { error: "El split debe sumar el monto total" });
    assertEquals(__writes(), []);
  });
});

describe("transactions POST — happy path", () => {
  it("creates a transaction and returns 200 when membership check passes", async () => {
    __setQueryResult((text) => {
      if (text.includes("SELECT 1 FROM registry_members")) return { rows: [{ exists: true }] };
      if (text.includes("INSERT INTO transactions")) {
        return { rows: [{ id: "tx-new", registry_id: "r1" }] };
      }
      if (text.includes("SELECT last_modified FROM registries")) {
        return { rows: [{ last_modified: "2024-06-01T00:00:00Z" }] };
      }
      return { rows: [] };
    });
    const ctx = userCtx(formRequest(URL, validFields()));
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 200);
    const body = await res.json();
    assertEquals(body.lastModified, "2024-06-01T00:00:00.000Z");
    const insert = __queryLog.find((c) => c.text.includes("INSERT INTO transactions"));
    assertEquals(insert!.params[0], "r1");
    assertEquals(insert!.params[1], "Dinner");
    assertEquals(insert!.params[2], 100);
    assertEquals(insert!.params[3], 100);
    assertEquals(insert!.params[4], "unico");
    assertEquals(JSON.parse(String(insert!.params[11])), {
      splits: [{ userId: "u1", percentage: 100, amount: 100 }],
    });
    assertEquals(insert!.params[13], "u1");
  });

  it("hands the version mirror to waitUntil, so the write outlives the response", async () => {
    // Workers cancels whatever is still pending when the response leaves: a
    // mirror write the handler merely fires is lost before it reaches KV.
    __setQueryResult((text) => {
      if (text.includes("SELECT 1 FROM registry_members")) return { rows: [{ exists: true }] };
      if (text.includes("INSERT INTO transactions")) {
        return { rows: [{ id: "tx-new", registry_id: "r1" }] };
      }
      if (text.includes("SELECT last_modified FROM registries")) {
        return { rows: [{ last_modified: "2024-06-01T00:00:00Z" }] };
      }
      return { rows: [] };
    });
    const kv = mkKv();
    setVersionNamespace(kv);
    const waitUntil = vi.fn();
    const ctx = makeCtx({
      req: formRequest(URL, validFields()),
      locals: {
        user: { id: "u1" } as never,
        activeRegistry: { id: "r1", name: "R" } as never,
        participants,
        cfContext: { waitUntil } as never,
      },
    });
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 200);

    // Exactly one piece of background work, and it is the mirror.
    expect(waitUntil).toHaveBeenCalledTimes(1);
    await waitUntil.mock.calls[0][0];
    expect(kv.put).toHaveBeenCalledExactlyOnceWith("alapar-ver:r1", "2024-06-01T00:00:00.000Z");
  });

  it("returns 403 when the user is not a member of the registry", async () => {
    // isMemberOfRegistry returns 0 rows → createTransaction returns null → 403.
    __setQueryResult({ rows: [] });
    const ctx = userCtx(formRequest(URL, validFields()));
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 403);
  });
});

describe("transactions POST — a payment moves money between two people", () => {
  // Everything else about these forms is valid and the payer is a participant
  // of the book, so nothing but the recipient can refuse them. The stub lets
  // every write through: the request would succeed if the rule let it.
  const payment = (type: string, splits: unknown[]) =>
    validFields({ type, splitJson: JSON.stringify({ splits }) });
  const refused = { error: "El destinatario debe ser distinto del pagador" };

  async function refusedByServer(fields: Record<string, string>) {
    __setQueryResult(() => ({ rows: [{ id: "tx-new", registry_id: "r1" }] }));
    const res = await handler.POST!(userCtx(formRequest(URL, fields)) as never);
    assertEquals(res.status, 400);
    assertEquals(await res.json(), refused);
    assertEquals(__writes(), []);
  }

  it("refuses a payment to the payer themselves, which would mint the amount", async () => {
    // The payer is credited and nobody is debited: the book gains money.
    await refusedByServer(payment("pago", [{ userId: "u1", percentage: 100, amount: 100 }]));
  });

  it("refuses a payment with no recipient", async () => {
    await refusedByServer(payment("pago", []));
  });

  it("refuses an adjustment to the payer themselves", async () => {
    await refusedByServer(payment("ajuste", [{ userId: "u1", percentage: 100, amount: 100 }]));
  });

  it("creates a payment from one participant to another", async () => {
    __setQueryResult(() => ({ rows: [{ id: "tx-new", registry_id: "r1" }] }));
    const res = await handler.POST!(
      userCtx(
        formRequest(URL, payment("pago", [{ userId: "u2", percentage: 100, amount: 100 }])),
      ) as never,
    );
    assertEquals(res.status, 200);
  });
});

describe("transactions POST — cross-reference validation (S7)", () => {
  it("rejects a userPaid that isn't a participant of the registry with 400", async () => {
    const ctx = userCtx(formRequest(URL, validFields({ userPaid: "u-x" })));
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 400);
  });

  it("rejects a split userId that isn't a participant of the registry with 400", async () => {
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
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 400);
  });

  it("rejects a relatedTransactionId from another registry with 400", async () => {
    __setQueryResult((text) => {
      if (text.includes("id = ANY")) {
        return { rows: [{ id: "tx-2", registry_id: "r2" }] };
      }
      return { rows: [{ id: "tx-new" }] };
    });
    const ctx = userCtx(formRequest(URL, validFields({ relatedTransactionId: "tx-2" })));
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 400);
  });

  it("rejects an unknown relatedTransactionId with 400", async () => {
    __setQueryResult(() => ({ rows: [] }));
    const ctx = userCtx(formRequest(URL, validFields({ relatedTransactionId: "tx-ghost" })));
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 400);
  });

  it("rejects a transactionPayments expenseId from another registry with 400", async () => {
    __setQueryResult((text) => {
      if (text.includes("id = ANY")) {
        return { rows: [{ id: "tx-9", registry_id: "r2" }] };
      }
      return { rows: [{ id: "tx-new" }] };
    });
    const ctx = userCtx(
      formRequest(
        URL,
        validFields({
          transactionPayments: JSON.stringify([{ expenseId: "tx-9", amount: 50 }]),
        }),
      ),
    );
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 400);
  });

  it("rejects a non-array transactionPayments JSON with 400", async () => {
    const ctx = userCtx(formRequest(URL, validFields({ transactionPayments: '{"a":1}' })));
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 400);
  });

  it("accepts references inside the same registry", async () => {
    __setQueryResult((text) => {
      if (text.includes("id = ANY")) {
        return { rows: [{ id: "tx-2", registry_id: "r1" }] };
      }
      return { rows: [{ id: "tx-new" }] };
    });
    const ctx = userCtx(formRequest(URL, validFields({ relatedTransactionId: "tx-2" })));
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 200);
  });
});

describe("transactions GET", () => {
  it("returns an empty list when there is no active registry", async () => {
    const ctx = makeCtx({
      req: new Request(URL),
      locals: { activeRegistry: null },
    });
    const res = await handler.GET!(ctx as never);
    assertEquals(res.status, 200);
    assertEquals(await res.json(), { transactions: [] });
  });

  it("returns 304 when If-None-Match matches the generated ETag", async () => {
    // First request to capture the ETag, then replay it.
    __setQueryResult(() => ({ rows: [] }));
    const ctx1 = makeCtx({
      req: new Request(URL),
      locals: {
        user: { id: "u1" } as never,
        activeRegistry: { id: "r1" } as never,
        participants,
      },
    });
    const res1 = await handler.GET!(ctx1 as never);
    const etag = res1.headers.get("ETag")!;

    const ctx2 = makeCtx({
      req: new Request(URL, { headers: { "If-None-Match": etag } }),
      locals: {
        user: { id: "u1" } as never,
        activeRegistry: { id: "r1" } as never,
        participants,
      },
    });
    const res2 = await handler.GET!(ctx2 as never);
    assertEquals(res2.status, 304);
  });
});

describe("transactions POST — the book's line for leftover cents", () => {
  // $10.11 between two members: the form had the cent on u2.
  const twoWay = JSON.stringify({
    splits: [
      { userId: "u1", percentage: 50, amount: 5.05 },
      { userId: "u2", percentage: 50, amount: 5.06 },
    ],
  });
  const fields = (overrides: Record<string, string> = {}) =>
    validFields({ amount: "10.11", splitJson: twoWay, ...overrides });

  /** The two-member book with the line `line`; the INSERT returns `row`. */
  function stubLine(
    line: string[],
    row: Record<string, unknown> = { id: "tx-new", registry_id: "r1" },
  ) {
    __setQueryResult((text) => {
      if (text.includes("SELECT 1 FROM registry_members")) return { rows: [{ exists: true }] };
      if (text.includes("remainder_queue = remainder_queue")) {
        return { rows: [{ remainder_queue: line }] };
      }
      return { rows: [row] };
    });
  }
  const lineWrites = () =>
    __queryLog.filter((c) => c.text.includes("UPDATE registries SET remainder_queue = $2"));
  const storedSplit = () =>
    JSON.parse(
      String(__queryLog.find((c) => c.text.includes("INSERT INTO transactions"))?.params[11]),
    );

  it("rejects a split mode the server does not know", async () => {
    stubLine([]);
    const ctx = userCtx(formRequest(URL, fields({ splitMode: "coin-toss" })));
    const res = await handler.POST!(ctx as never);
    const body = await res.json();
    assertEquals(body.error, "Modo de división inválido");
    assertEquals(res.status, 400);
  });

  it("deals an Auto split by the line, not by the cents the form sent, and returns the line", async () => {
    stubLine([]);
    const ctx = userCtx(formRequest(URL, fields({ splitMode: "auto" })));
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 200);
    assertEquals(storedSplit(), {
      mode: "auto",
      splits: [
        { userId: "u1", percentage: 50, amount: 5.06 },
        { userId: "u2", percentage: 50, amount: 5.05 },
      ],
    });
    assertEquals(lineWrites()[0]?.params, ["r1", '["u1"]']);
    assertEquals((await res.json()).remainderQueue, ["u1"]);
  });

  it("finds that member at the back on the next save", async () => {
    stubLine(["u1"]);
    const ctx = userCtx(formRequest(URL, fields({ splitMode: "auto" })));
    const res = await handler.POST!(ctx as never);
    assertEquals(
      storedSplit().splits.map((s: { amount: number }) => s.amount),
      [5.05, 5.06],
    );
    assertEquals((await res.json()).remainderQueue, ["u1", "u2"]);
  });

  it("leaves the line alone when the form sends no mode", async () => {
    stubLine(["u2", "u1"]);
    const ctx = userCtx(formRequest(URL, fields()));
    const res = await handler.POST!(ctx as never);
    assertEquals(res.status, 200);
    assertEquals(
      __queryLog.some((c) => c.text.includes("remainder_queue")),
      false,
    );
    assertEquals(storedSplit(), JSON.parse(twoWay));
    assertEquals("remainderQueue" in (await res.json()), false);
  });
});

describe("transactions POST — the free plan's cap on templates", () => {
  const FREE = [{ plan: "free", sub_status: null, grace_until: null, current_period_end: null }];
  const PRO = [{ plan: "pro", sub_status: "active", grace_until: null, current_period_end: null }];

  /** The book's plan and its template count; everything else lets a create through. */
  function templates(planRows: Record<string, unknown>[], activeTemplates: number) {
    __setQueryResult((text) => {
      if (text.includes("registry_subscriptions")) return { rows: planRows };
      if (text.includes("count(DISTINCT recurring_group_id)")) {
        return { rows: [{ cnt: activeTemplates }] };
      }
      if (text.includes("SELECT 1 FROM registry_members")) return { rows: [{ exists: 1 }] };
      if (text.includes("INSERT INTO transactions"))
        return { rows: [{ id: "tx-new", registry_id: "r1" }] };
      if (text.includes("SELECT last_modified FROM registries")) {
        return { rows: [{ last_modified: "2026-06-01T00:00:00.000Z" }] };
      }
      return { rows: [], rowCount: 1 };
    });
  }

  const post = (fields: Record<string, string>) =>
    handler.POST!(userCtx(formRequest(URL, validFields(fields))) as never);

  const toSomeoneElse = {
    type: "pago",
    splitJson: JSON.stringify({ splits: [{ userId: "u2", percentage: 100, amount: 100 }] }),
  };

  it("refuses a new template at the cap, and writes nothing", async () => {
    templates(FREE, FREE_LIMITS.maxActiveTemplates);
    const newTemplates: Record<string, string>[] = [
      { type: "recurrente" },
      { type: "parcialidad", installmentCurrent: "1", installmentTotal: "6" },
    ];
    for (const fields of newTemplates) {
      const res = await post(fields);
      assertEquals(
        [res.status, await res.json()],
        [402, { code: "upgrade_required", reason: "templates" }],
      );
    }
    assertEquals(__writes(), []);
  });

  it("allows the one below the cap", async () => {
    templates(FREE, FREE_LIMITS.maxActiveTemplates - 1);
    assertEquals((await post({ type: "recurrente" })).status, 200);
  });

  it("does not limit a Pro book", async () => {
    templates(PRO, FREE_LIMITS.maxActiveTemplates);
    assertEquals((await post({ type: "recurrente" })).status, 200);
  });

  it("never counts a one-off expense or a payment as a template", async () => {
    templates(FREE, FREE_LIMITS.maxActiveTemplates);
    for (const fields of [{ type: "unico" }, toSomeoneElse]) {
      assertEquals((await post(fields)).status, 200);
    }
  });
});
