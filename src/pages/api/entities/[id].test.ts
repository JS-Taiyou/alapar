/**
 * Tests for the single-entity route handler (PUT rename, DELETE with the
 * active-transaction guard).
 *
 * Note: both "entity not found" and "entity has active transactions" cause
 * store functions to return a falsy result, so the handler maps both to the
 * same status in some cases (DELETE → 409; PUT → 404). These tests lock that.
 */
import { assertEquals } from "@test/compat";
import { beforeEach, describe, it } from "@test/compat";
import * as handler from "./[id]";
import { jsonDelete, jsonRequest, makeCtx } from "@test/helpers";
import { __resetDbStub, __setQueryResult } from "@test/fixtures/db_stub";

const URL = "https://test.local/api/entities/e-1";
const user = { id: "u1" } as never;

beforeEach(() => __resetDbStub());

describe("entity PUT (rename)", () => {
  it("rejects an anonymous request with 401", async () => {
    const ctx = makeCtx({
      req: jsonRequest(URL, { name: "X" }),
      params: { id: "e-1" },
      locals: { user: null },
    });
    const res = await handler.PUT!(ctx as never);
    assertEquals(res.status, 401);
  });

  it("rejects a missing name with 400", async () => {
    const ctx = makeCtx({
      req: jsonRequest(URL, { name: "" }),
      params: { id: "e-1" },
      locals: { user, activeRegistry: { id: "r1" } as never },
    });
    const res = await handler.PUT!(ctx as never);
    assertEquals(res.status, 400);
  });

  it("returns 400 when there is no active registry", async () => {
    const ctx = makeCtx({
      req: jsonRequest(URL, { name: "X" }),
      params: { id: "e-1" },
      locals: { user, activeRegistry: null },
    });
    const res = await handler.PUT!(ctx as never);
    assertEquals(res.status, 400);
  });

  it("returns 404 when the entity does not exist", async () => {
    // updateEntity → getEntities returns [], findIndex → -1 → undefined.
    __setQueryResult(() => ({ rows: [] }));
    const ctx = makeCtx({
      req: jsonRequest(URL, { name: "New Name" }),
      params: { id: "e-1" },
      locals: { user, activeRegistry: { id: "r1" } as never },
    });
    const res = await handler.PUT!(ctx as never);
    assertEquals(res.status, 404);
  });

  it("renames, updates kind, and honors explicit registryId for another member book", async () => {
    const stamp = "2026-12-03T12:00:00.000Z";
    __setQueryResult((text) =>
      text.includes("UPDATE registries")
        ? { rows: [{ last_modified: stamp }], rowCount: 1 }
        : { rows: [{ entities_json: [{ id: "e-1", name: "Old", color: "#000" }] }] },
    );
    const ctx = makeCtx({
      req: jsonRequest(URL, {
        name: "Abuela",
        color: "#f97316",
        kind: "person",
        registryId: "r2",
      }),
      params: { id: "e-1" },
      locals: {
        user,
        activeRegistry: { id: "r1" } as never,
        registries: [{ id: "r1" } as never, { id: "r2" } as never],
      },
    });
    const res = await handler.PUT!(ctx as never);
    assertEquals(res.status, 200);
    const body = (await res.json()) as { name: string; kind?: string; lastModified: string | null };
    assertEquals(body.name, "Abuela");
    assertEquals(body.kind, "person");
    assertEquals(body.lastModified, stamp);
  });

  it("rejects PUT targeting a registry the user does not belong to with 403", async () => {
    const ctx = makeCtx({
      req: jsonRequest(URL, { name: "X", registryId: "r-stranger" }),
      params: { id: "e-1" },
      locals: {
        user,
        activeRegistry: { id: "r1" } as never,
        registries: [{ id: "r1" } as never],
      },
    });
    const res = await handler.PUT!(ctx as never);
    assertEquals(res.status, 403);
  });
});

describe("entity DELETE", () => {
  it("rejects an anonymous request with 401", async () => {
    const ctx = makeCtx({
      req: jsonDelete(URL, {}),
      params: { id: "e-1" },
      locals: { user: null },
    });
    const res = await handler.DELETE!(ctx as never);
    assertEquals(res.status, 401);
  });

  it("returns 400 when there is no active registry", async () => {
    const ctx = makeCtx({
      req: jsonDelete(URL, {}),
      params: { id: "e-1" },
      locals: { user, activeRegistry: null },
    });
    const res = await handler.DELETE!(ctx as never);
    assertEquals(res.status, 400);
  });

  it("returns 409 when the entity has active transactions", async () => {
    // deleteEntity's pre-check query finds a referencing transaction → false.
    __setQueryResult(() => ({ rows: [{ id: "tx-1" }] }));
    const ctx = makeCtx({
      req: jsonDelete(URL, {}),
      params: { id: "e-1" },
      locals: { user, activeRegistry: { id: "r1" } as never },
    });
    const res = await handler.DELETE!(ctx as never);
    assertEquals(res.status, 409);
  });

  it("returns 204 with X-Registry-Stamp when the entity is deleted successfully", async () => {
    const stamp = "2026-12-03T12:30:00.000Z";
    __setQueryResult((text) => {
      if (text.includes("SELECT 1 FROM transactions")) return { rows: [] };
      if (text.includes("SELECT entities_json")) {
        return {
          rows: [{ entities_json: [{ id: "e-1", name: "X", color: "#000" }] }],
        };
      }
      return { rows: [{ last_modified: stamp }], rowCount: 1 };
    });
    const ctx = makeCtx({
      req: jsonDelete(`${URL}?registryId=r2`, {}),
      params: { id: "e-1" },
      locals: {
        user,
        activeRegistry: { id: "r1" } as never,
        registries: [{ id: "r1" } as never, { id: "r2" } as never],
      },
    });
    const res = await handler.DELETE!(ctx as never);
    assertEquals(res.status, 204);
    assertEquals(res.headers.get("X-Registry-Stamp"), stamp);
  });

  it("rejects DELETE targeting a registry the user does not belong to with 403", async () => {
    const ctx = makeCtx({
      req: jsonDelete(`${URL}?registryId=r-stranger`, {}),
      params: { id: "e-1" },
      locals: {
        user,
        activeRegistry: { id: "r1" } as never,
        registries: [{ id: "r1" } as never],
      },
    });
    const res = await handler.DELETE!(ctx as never);
    assertEquals(res.status, 403);
  });
});
