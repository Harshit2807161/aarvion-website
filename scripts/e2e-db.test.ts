import { describe, expect, it } from "vitest";
import { e2eDbName } from "../e2e/helpers/db";

// Lives in scripts/ for the same reason as e2e-console.test.ts: Vitest's `unit` project does not
// include e2e/, and Playwright would try to run a *.test.ts under e2e/.
describe("e2eDbName", () => {
  it("is aarvion_e2e unless E2E_MONGODB_DB names another", () => {
    expect(e2eDbName({})).toBe("aarvion_e2e");
    expect(e2eDbName({ E2E_MONGODB_DB: "aarvion_mine_e2e" })).toBe("aarvion_mine_e2e");
  });

  it("ignores MONGODB_DB, which a shell may point at a real database", () => {
    expect(e2eDbName({ MONGODB_DB: "aarvion_prod" })).toBe("aarvion_e2e");
  });

  it("refuses a name without e2e in it, since the specs write orders, users and prices", () => {
    expect(() => e2eDbName({ E2E_MONGODB_DB: "aarvion_prod" })).toThrow(/aarvion_prod.*e2e/);
    expect(() => e2eDbName({ E2E_MONGODB_DB: "" })).toThrow(/e2e/);
  });

  it("refuses a name that only contains e2e somewhere: it must end in _e2e (H16)", () => {
    for (const name of ["aarvion_e2e_prod", "e2e", "aarvion_prode2e", "aarvion_e2e "]) {
      expect(() => e2eDbName({ E2E_MONGODB_DB: name }), name).toThrow(/_e2e/);
    }
  });
});
