/**
 * Tests for the invitation rules in `lib/store.ts`: the free plan's cap on
 * members when an invitation is used, and the expiry a new invitation gets.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createInvitation, useInvitation } from "./store";
import { FREE_LIMITS, GroupFullError } from "./entitlements";
import { __queryLog, __resetDbStub, __setQueryResult, __writes } from "@test/fixtures/db_stub";

beforeEach(() => __resetDbStub());

const FREE = [{ plan: "free", sub_status: null, grace_until: null, current_period_end: null }];
const PRO = [{ plan: "pro", sub_status: "active", grace_until: null, current_period_end: null }];

/** A usable invitation to r1, a book on `planRows` that already has `members` members. */
function invitationTo(planRows: Record<string, unknown>[], members: number) {
  __setQueryResult((text) => {
    if (text.includes("FROM invitations i")) {
      return {
        rows: [
          {
            id: "inv-1",
            registry_id: "r1",
            registry_name: "Casa",
            code: "ABCD1234",
            expires_at: "2099-01-01T00:00:00.000Z",
            max_uses: 5,
            current_uses: 0,
            revoked_at: null,
          },
        ],
      };
    }
    if (text.includes("SELECT registry_id FROM registry_members")) return { rows: [] };
    if (text.includes("registry_subscriptions")) return { rows: planRows };
    if (text.includes("FROM registry_members") && text.includes("count(*)")) {
      return { rows: [{ cnt: members }] };
    }
    if (text.includes("UPDATE invitations SET current_uses")) {
      return { rows: [{ id: "inv-1" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  });
}

describe("useInvitation — the free plan's cap on members", () => {
  it("refuses the join of a free book that is already full, before anything is written", async () => {
    invitationTo(FREE, FREE_LIMITS.maxMembers);
    await expect(useInvitation("ABCD1234", "u3")).rejects.toBeInstanceOf(GroupFullError);
    // No use consumed and no member row: the invitation is still good once
    // the owner upgrades the book.
    expect(__writes()).toEqual([]);
  });

  it("lets the join through one member below the cap, as a member", async () => {
    invitationTo(FREE, FREE_LIMITS.maxMembers - 1);
    expect(await useInvitation("ABCD1234", "u3")).toBe("r1");
    const joined = __writes().find((w) => w.text.includes("INSERT INTO registry_members"));
    expect([joined?.params, joined?.text.includes("VALUES ($1, $2, 'member')")]).toEqual([
      ["r1", "u3"],
      true,
    ]);
  });

  it("caps by the book's own plan, never the joiner's: a Pro book is never full", async () => {
    invitationTo(PRO, FREE_LIMITS.maxMembers + 3);
    expect(await useInvitation("ABCD1234", "u3")).toBe("r1");
  });
});

describe("createInvitation — how long an invitation lasts", () => {
  const NOW = new Date("2026-06-01T12:00:00.000Z");

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** The INSERT answers with the invitation it was given, under the id `id`. */
  function answering(id: string) {
    __setQueryResult((text, params) => {
      if (text.includes("INSERT INTO invitations")) return { rows: [{ id, code: params[1] }] };
      return { rows: [], rowCount: 1 };
    });
  }

  const invitationInsert = () => __queryLog.find((c) => c.text.includes("INSERT INTO invitations"));

  it("one made without an expiry lasts seven days", async () => {
    answering("inv-1");
    const created = await createInvitation("r1", "u1");
    const weekLater = new Date("2026-06-08T12:00:00.000Z").toISOString();
    expect([invitationInsert()?.params[3], created.expiresAt?.toISOString()]).toEqual([
      weekLater,
      weekLater,
    ]);
  });

  it("one made with an expiry keeps it, and its number of uses", async () => {
    answering("inv-2");
    const until = new Date("2026-06-02T08:30:00.000Z");
    const created = await createInvitation("r1", "u1", until, 3);
    expect([invitationInsert()?.params[3], invitationInsert()?.params[4]]).toEqual([
      until.toISOString(),
      3,
    ]);
    expect(created.expiresAt).toEqual(until);
  });

  it("is recorded in the audit log as made by its creator", async () => {
    answering("inv-3");
    const created = await createInvitation("r1", "u1");
    const audit = __queryLog.find((c) => c.text.includes("INSERT INTO audit_log"));
    expect(audit?.params).toEqual([
      "u1",
      "invite_created",
      "invitation",
      "inv-3",
      JSON.stringify({ code: created.code }),
    ]);
  });
});
