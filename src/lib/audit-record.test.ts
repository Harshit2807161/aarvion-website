import { expect, it } from "vitest";
import { normaliseRecordId, recordIdFits } from "./audit-record";

it("an order takes its number or its 24-hex id, a product or category a lower-case slug, the rest an id", () => {
  expect(recordIdFits("order", "AAR-2026-00041")).toBe(true);
  expect(recordIdFits("order", "a".repeat(24))).toBe(true);
  expect(recordIdFits("order", "41")).toBe(false);
  expect(recordIdFits("product", "sacuwin-100")).toBe(true);
  expect(recordIdFits("product", "Sacuwin-100")).toBe(false);
  expect(recordIdFits("category", "sacuwin 100")).toBe(false);
  for (const t of ["prescription", "user", "notification"] as const) {
    expect(recordIdFits(t, "b".repeat(24))).toBe(true);
    expect(recordIdFits(t, "RX-3201")).toBe(false);
  }
});

it("normalises a pasted id: trimmed, an order number upper-cased, a slug lower-cased", () => {
  expect(normaliseRecordId("order", "  aar-2026-00041 ")).toBe("AAR-2026-00041");
  expect(normaliseRecordId("product", " Sacuwin-100 ")).toBe("sacuwin-100");
  expect(normaliseRecordId("category", "Hair-Care")).toBe("hair-care");
  expect(normaliseRecordId("user", " ABC ")).toBe("ABC");
});

it("an ObjectId pasted in capitals is lower-cased, in any record type", () => {
  const id = "A".repeat(12) + "0".repeat(12);
  expect(normaliseRecordId("user", ` ${id} `)).toBe(id.toLowerCase());
  expect(normaliseRecordId("order", id)).toBe(id.toLowerCase());
  expect(recordIdFits("user", normaliseRecordId("user", id))).toBe(true);
});
