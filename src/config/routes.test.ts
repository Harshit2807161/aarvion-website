import { describe, expect, it } from "vitest";
import { PENDING_ANCHORS, PENDING_ROUTES, ROUTES } from "./routes";

describe("ROUTES", () => {
  it("maps the store pages", () => {
    expect(ROUTES.home).toBe("/");
    expect(ROUTES.medicines).toBe("/#medicines");
    expect(ROUTES.how).toBe("/#how");
    expect(ROUTES.questions).toBe("/#questions");
    expect(ROUTES.faqWin2age).toBe("/#faq-win2age");
    expect(ROUTES.uploadRx).toBe("/account/prescriptions");
    expect(ROUTES.checkout).toBe("/checkout");
    expect(ROUTES.order("AAR-2612-00042")).toBe("/order/AAR-2612-00042");
    expect(ROUTES.orders).toBe("/account/orders");
    expect(ROUTES.category("cardiology")).toBe("/category/cardiology");
    expect(ROUTES.product("sacuwin-50")).toBe("/product/sacuwin-50");
  });

  it("puts the policies under /legal", () => {
    expect(ROUTES.legal.privacy).toBe("/legal/privacy");
    expect(ROUTES.legal.terms).toBe("/legal/terms");
    expect(ROUTES.legal.returns).toBe("/legal/returns-cancellation");
    expect(ROUTES.legal.shipping).toBe("/legal/shipping");
    expect(ROUTES.legal.prescription).toBe("/legal/prescription-policy");
    expect(ROUTES.legal.grievance).toBe("/legal/grievance");
  });

  it("lists the routes that must still 404", () => {
    expect(PENDING_ROUTES).toEqual([
      "/account",
      "/account/orders",
      "/account/addresses",
      "/account/privacy",
    ]);
    // P5 links the rail to the pages P6 to P9 build.
    for (const p of ["/account", "/account/addresses", "/account/privacy"]) {
      expect(PENDING_ROUTES).toContain(p);
    }
    // O17 completed the checkout.
    expect(PENDING_ROUTES).not.toContain(ROUTES.checkout);
    // O18 built the order page.
    expect(PENDING_ROUTES.some((p) => p.startsWith("/order/"))).toBe(false);
    // O19 builds the order list.
    expect(PENDING_ROUTES).toContain(ROUTES.orders);
    // P1 builds /account; R7 built its prescriptions page.
    expect(PENDING_ROUTES).toContain(ROUTES.account);
    expect(PENDING_ROUTES).not.toContain(ROUTES.uploadRx);
    expect(PENDING_ROUTES).not.toContain(ROUTES.cart);
  });

  it("lists the home sections that links target but nothing builds yet (none today)", () => {
    expect(PENDING_ANCHORS).toEqual([]);
    expect(ROUTES.questions).toBe("/#questions");
    expect(ROUTES.faqWin2age).toBe("/#faq-win2age");
  });
});
