import { describe, expect, it } from "vitest";
import { FOOTPRINT, intPortBase, PORT_RANGE_END, PORT_RANGE_START } from "./mongo-ports";

const local = {};

describe("intPortBase", () => {
  it("is deterministic for a path", () => {
    expect(intPortBase("/a/b/ports", local)).toBe(intPortBase("/a/b/ports", local));
  });

  it("differs between paths", () => {
    const bases = new Set(
      ["/w/ports", "/w/orders", "/w/store", "/w/rx", "/w/ui"].map((p) => intPortBase(p, local)),
    );
    expect(bases.size).toBeGreaterThan(1);
    expect(intPortBase("/w/ports", local)).not.toBe(intPortBase("/w/orders", local));
  });

  it("stays in range with room for a whole run", () => {
    for (let i = 0; i < 500; i++) {
      const base = intPortBase(`/work/tree-${i}`, local);
      expect(base).toBeGreaterThanOrEqual(PORT_RANGE_START);
      expect(base + FOOTPRINT).toBeLessThanOrEqual(PORT_RANGE_END);
    }
  });

  it("keeps 27100 in CI", () => {
    expect(intPortBase("/anything", { CI: "true" })).toBe(27_100);
  });

  it("lets INT_MONGO_PORT_BASE win, and rejects bad values", () => {
    expect(intPortBase("/x", { CI: "true", INT_MONGO_PORT_BASE: "40000" })).toBe(40_000);
    expect(() => intPortBase("/x", { INT_MONGO_PORT_BASE: "abc" })).toThrow(/INT_MONGO_PORT_BASE/);
    expect(() => intPortBase("/x", { INT_MONGO_PORT_BASE: "65000" })).toThrow(
      /INT_MONGO_PORT_BASE/,
    );
  });
});
