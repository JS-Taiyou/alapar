import { assertEquals } from "@test/compat";
import { describe, it } from "@test/compat";
import { dashboardReducer, type DashboardState } from "./dashboard-store";

function baseState(): DashboardState {
  return {
    registryId: "r1",
    transactions: [],
    transactionPayments: [],
    users: [
      { id: "u1", name: "Jorge", color: "#093eaa", pro: null },
      { id: "e1", name: "Old Bank", color: "#64748b" },
    ],
    currentUserId: "u1",
    balance: 0,
    balanceEntries: [],
    defaultSplit: null,
    spawnCandidates: [],
    lastModified: null,
    remainderQueue: [],
    entityIds: new Set(["e1"]),
    entities: [{ id: "e1", name: "Old Bank", color: "#64748b", kind: "account" }],
  };
}

describe("dashboardReducer — SET_ENTITIES", () => {
  it("syncs state.users and entityIds immediately when adding, renaming, or removing entities", () => {
    const added = dashboardReducer(baseState(), {
      type: "SET_ENTITIES",
      entities: [
        { id: "e1", name: "BBVA", color: "#14b8a6", kind: "account" },
        { id: "e2", name: "Abuela", color: "#f97316", kind: "person" },
      ],
    });
    assertEquals(
      added.users.map((u) => [u.id, u.name]),
      [
        ["u1", "Jorge"],
        ["e1", "BBVA"],
        ["e2", "Abuela"],
      ],
    );
    assertEquals([...added.entityIds], ["e1", "e2"]);

    const removed = dashboardReducer(added, {
      type: "SET_ENTITIES",
      entities: [{ id: "e2", name: "Abuela", color: "#f97316", kind: "person" }],
    });
    assertEquals(
      removed.users.map((u) => u.id),
      ["u1", "e2"],
    );
    assertEquals([...removed.entityIds], ["e2"]);
  });
});
