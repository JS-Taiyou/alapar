/**
 * Tests for the registry version mirror — the cheap outer gate of the polling
 * sync. The namespace is a fake; the stamp comes from the stubbed query.
 */
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { __resetDbStub, __setQueryResult } from "@test/fixtures/db_stub";
import { mkKv } from "@test/helpers";
import { bumpRegistryVersion, getRegistryVersion, setVersionNamespace } from "./registry-version";

const BOOK = "b0000001-0000-0000-0000-000000000001";
const STAMP = "2026-12-09T18:11:10.843Z";

describe("bumpRegistryVersion", () => {
  let kv: ReturnType<typeof mkKv>;

  beforeEach(() => {
    __resetDbStub();
    kv = mkKv();
    setVersionNamespace(kv);
  });

  it("mirrors the stamp Postgres reports under the book's key", async () => {
    __setQueryResult({ rows: [{ last_modified: STAMP }] });
    await bumpRegistryVersion(BOOK);
    expect(kv.put).toHaveBeenCalledTimes(1);
    expect(kv.put).toHaveBeenCalledWith("alapar-ver:" + BOOK, STAMP);
  });

  it("writes nothing for a book that has no stamp", async () => {
    __setQueryResult({ rows: [] });
    await bumpRegistryVersion(BOOK);
    expect(kv.put).not.toHaveBeenCalled();
  });

  it("writes nothing while no namespace is registered", async () => {
    setVersionNamespace(null);
    __setQueryResult({ rows: [{ last_modified: STAMP }] });
    await bumpRegistryVersion(BOOK);
    expect(kv.put).not.toHaveBeenCalled();
  });

  it("swallows a failed write: the mutation already committed", async () => {
    __setQueryResult({ rows: [{ last_modified: STAMP }] });
    kv.put.mockRejectedValue(new Error("KV is down"));
    await expect(bumpRegistryVersion(BOOK)).resolves.toBeUndefined();
  });

  it("swallows a failed stamp read", async () => {
    __setQueryResult(() => {
      throw new Error("Postgres is down");
    });
    await expect(bumpRegistryVersion(BOOK)).resolves.toBeUndefined();
    expect(kv.put).not.toHaveBeenCalled();
  });
});

describe("getRegistryVersion", () => {
  let kv: ReturnType<typeof mkKv>;

  beforeEach(() => {
    __resetDbStub();
    kv = mkKv();
    setVersionNamespace(kv);
  });

  it("reads back what was mirrored", async () => {
    __setQueryResult({ rows: [{ last_modified: STAMP }] });
    await bumpRegistryVersion(BOOK);
    expect(await getRegistryVersion(BOOK)).toBe(STAMP);
  });

  it("is null for a book that was never mirrored", async () => {
    expect(await getRegistryVersion(BOOK)).toBeNull();
  });

  it("is null while no namespace is registered", async () => {
    setVersionNamespace(null);
    expect(await getRegistryVersion(BOOK)).toBeNull();
  });

  it("is null when the read fails", async () => {
    kv.get.mockRejectedValue(new Error("KV is down"));
    expect(await getRegistryVersion(BOOK)).toBeNull();
  });
});
