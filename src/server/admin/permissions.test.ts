import { describe, expect, it } from "vitest";
import { STAFF_ROLES } from "@/server/auth/roles";
import { can, ROLE_CAPS, STAFF_CAPS } from "./permissions";

describe("STAFF_CAPS and ROLE_CAPS", () => {
  it("lists the twelve capabilities of the Business values, and B1's two enquiry ones", () => {
    expect(STAFF_CAPS).toEqual([
      "dashboard.read",
      "rx.read",
      "rx.file",
      "rx.decide",
      "orders.read",
      "orders.act",
      "queues.act",
      "returns.act",
      "notify.act",
      "products.edit",
      "staff.read",
      "audit.read",
      "enquiries.read",
      "enquiries.act",
    ]);
  });

  it("gives each staff role its capabilities, and admin all fourteen", () => {
    expect(Object.keys(ROLE_CAPS).sort()).toEqual([...STAFF_ROLES].sort());
    expect(ROLE_CAPS.pharmacist).toEqual([
      "dashboard.read",
      "rx.read",
      "rx.file",
      "rx.decide",
      "orders.read",
    ]);
    expect(ROLE_CAPS.operations).toEqual([
      "dashboard.read",
      "orders.read",
      "orders.act",
      "queues.act",
      "returns.act",
      "notify.act",
      "enquiries.read",
      "enquiries.act",
    ]);
    expect(ROLE_CAPS.admin).toEqual(STAFF_CAPS);
  });

  it("is frozen, so a caller cannot widen a role at runtime", () => {
    expect(Object.isFrozen(ROLE_CAPS)).toBe(true);
    expect(Object.isFrozen(ROLE_CAPS.operations)).toBe(true);
  });
});

describe("can", () => {
  const reg = (pharmacistRegNo: string | null) => ({ staff: { pharmacistRegNo } });

  it("keeps operations away from prescription files (DPDP)", () => {
    expect(can({ role: "operations" }, "rx.file")).toBe(false);
    expect(can({ role: "operations" }, "rx.read")).toBe(false);
    expect(can({ role: "operations" }, "orders.act")).toBe(true);
  });

  it("lets a pharmacist decide a prescription only with a registration number", () => {
    expect(can({ role: "pharmacist", ...reg(null) }, "rx.decide")).toBe(false);
    expect(can({ role: "pharmacist" }, "rx.decide")).toBe(false);
    expect(can({ role: "pharmacist", ...reg("") }, "rx.decide")).toBe(false);
    expect(can({ role: "pharmacist", ...reg("   ") }, "rx.decide")).toBe(false);
    expect(can({ role: "pharmacist", ...reg("DMC-12345") }, "rx.decide")).toBe(true);
    // The registration number gates rx.decide only.
    expect(can({ role: "pharmacist", ...reg(null) }, "rx.file")).toBe(true);
  });

  it("gives an admin every capability, deciding included, without a registration number", () => {
    for (const cap of STAFF_CAPS) {
      expect(can({ role: "admin" }, cap)).toBe(true);
      expect(can({ role: "admin", ...reg(null) }, cap)).toBe(true);
    }
    // Operations keep their limits, with or without a number.
    expect(can({ role: "operations", ...reg("DMC-12345") }, "rx.decide")).toBe(false);
  });

  it("never grants a customer anything, even with a staff profile", () => {
    for (const cap of STAFF_CAPS) {
      expect(can({ role: "customer", ...reg("DMC-12345") }, cap)).toBe(false);
    }
    expect(can({ role: "customer" }, "dashboard.read")).toBe(false);
  });

  it("fails closed on a role or capability outside the tables (a legacy DB value)", () => {
    // @ts-expect-error a role the type does not allow
    expect(can({ role: "superuser" }, "dashboard.read")).toBe(false);
    // @ts-expect-error a role the type does not allow
    expect(can({ role: "toString" }, "dashboard.read")).toBe(false);
    // @ts-expect-error a capability the type does not allow
    expect(can({ role: "admin" }, "everything")).toBe(false);
  });
});
