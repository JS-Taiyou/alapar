import { assertEquals } from "@test/compat";
import { describe, it } from "@test/compat";
import { isHistoryCacheFresh, type CachedHistoryList } from "./cache";

const BASE_ENTRY: CachedHistoryList = {
  registryId: "r1",
  lastModified: "2026-12-01T12:00:00.000Z",
  isPro: false,
  exercises: [],
  personalTotals: {},
  lockedCount: null,
  cachedAt: 1_700_000_000_000,
};

describe("isHistoryCacheFresh", () => {
  it("returns true when lastModified and plan match", () => {
    assertEquals(isHistoryCacheFresh(BASE_ENTRY, "2026-12-01T12:00:00.000Z", false), true);
  });

  it("returns false when entry is missing", () => {
    assertEquals(isHistoryCacheFresh(undefined, "2026-12-01T12:00:00.000Z", false), false);
  });

  it("returns false when the book stamp moved", () => {
    assertEquals(isHistoryCacheFresh(BASE_ENTRY, "2026-12-02T00:00:00.000Z", false), false);
  });

  it("returns false when either stamp is null (version unknown)", () => {
    assertEquals(isHistoryCacheFresh(BASE_ENTRY, null, false), false);
    assertEquals(
      isHistoryCacheFresh({ ...BASE_ENTRY, lastModified: null }, "2026-12-01T12:00:00.000Z", false),
      false,
    );
  });

  it("returns false when the plan changed (Free→Pro unlocks older cuts without bumping lastModified)", () => {
    assertEquals(isHistoryCacheFresh(BASE_ENTRY, "2026-12-01T12:00:00.000Z", true), false);
  });
});
