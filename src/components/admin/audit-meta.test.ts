import { describe, expect, it } from "vitest";
import { auditMetaLines } from "./audit-meta";

describe("auditMetaLines", () => {
  it("shows money in rupees, not paise", () => {
    expect(auditMetaLines({ source: "checkout", amountPaise: 27000 })).toEqual([
      "Source Checkout",
      "Amount ₹270",
    ]);
  });

  it("joins an order's from and to into one readable line", () => {
    expect(auditMetaLines({ from: "pending_payment", to: "placed", by: "system" })).toEqual([
      "Awaiting payment to Placed",
      "By system",
    ]);
  });

  it("says a new account is new, and leaves a false flag with no words out", () => {
    expect(auditMetaLines({ channel: "phone", isNewUser: true })).toEqual([
      "Channel Phone",
      "New account",
    ]);
    expect(auditMetaLines({ revoked: false, moved: 1, untouched: 0 })).toEqual([
      "Orders moved 1",
      "Orders unchanged 0",
    ]);
  });

  it("leaves out a null value and the keys that only repeat the Record column or hold a cursor", () => {
    expect(
      auditMetaLines({ status: "handled", count: 1, after: null, ids: "6b264b798a65398f8ae4d496" }),
    ).toEqual(["Showing Handled", "Count 1"]);
  });

  it("names both labels of a pack change", () => {
    expect(
      auditMetaLines({
        fields: "packLabel",
        packFrom: "Strip of 10 tablets",
        packTo: "Strip of 15 tablets",
      }),
    ).toEqual(["Changed pack size", "Pack Strip of 10 tablets to Strip of 15 tablets"]);
  });

  it("names the fields a product edit changed, with the MRP range", () => {
    expect(
      auditMetaLines({
        slug: "istaglip-d-10-100",
        fields: "name,mrpPaise",
        mrpFrom: 25000,
        mrpTo: 24500,
      }),
    ).toEqual(["Product istaglip-d-10-100", "Changed name, MRP", "MRP ₹250 to ₹245"]);
  });

  it("says whether a product was hidden or shown", () => {
    expect(auditMetaLines({ slug: "x", fields: "active", active: false })).toContain("Now hidden");
    expect(auditMetaLines({ slug: "x", fields: "active", active: true })).toContain("Now visible");
  });

  it("keeps a payment id as it is, and makes an unknown key readable rather than hiding it", () => {
    expect(auditMetaLines({ paymentId: "pay_Abc123", someNewThing: 4 })).toEqual([
      "Payment id pay_Abc123",
      "Some new thing 4",
    ]);
  });

  it("never prints a raw internal key", () => {
    const text = auditMetaLines({
      amountPaise: 1,
      mrpFrom: 2,
      mrpTo: 3,
      isNewUser: true,
      fields: "name",
    }).join(" ");
    expect(text).not.toMatch(/Paise|isNewUser|mrpFrom/);
  });
});
