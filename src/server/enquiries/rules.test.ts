import { describe, expect, it } from "vitest";
import { BulkEnquiryInput, ENQUIRY_LIMITS } from "./rules.ts";

const GOOD = {
  name: "Asha Verma",
  phone: "9876543210",
  email: "Asha.Verma@Example.com ",
  request: "We run a clinic in Dwarka.\nWe need 40 packs of Sacuwin 100 each month.",
};
const parse = (over: Record<string, unknown>) => BulkEnquiryInput.safeParse({ ...GOOD, ...over });

describe("BulkEnquiryInput", () => {
  it("accepts a good enquiry and normalises phone, email and line breaks", () => {
    const r = BulkEnquiryInput.parse({ ...GOOD, request: "  Line one here\r\nline two  " });
    expect(r).toEqual({
      name: "Asha Verma",
      phone: "+919876543210",
      email: "asha.verma@example.com",
      request: "Line one here\nline two",
    });
  });

  it.each([
    "+919876543210",
    "+91 98765 43210",
    "98765-43210",
    " 9876543210 ",
    "919876543210",
    "09876543210",
    "(98765) 43210",
  ])("accepts the phone %j as +91 and ten digits", (phone) => {
    expect(parse({ phone }).data?.phone).toBe("+919876543210");
  });

  it.each(["", "5876543210", "987654321", "98765432100", "+9298765 43210", "+91987654321x"])(
    "refuses the phone %j",
    (phone) => expect(parse({ phone }).success).toBe(false),
  );

  it.each([
    ["name", ""],
    ["name", "A"],
    ["name", "12345"],
    ["name", "A".repeat(81)],
    ["name", "As​ha"],
    ["email", "not-an-email"],
    ["email", `${"a".repeat(250)}@x.in`],
    ["request", "too short"],
    ["request", "x".repeat(2001)],
    ["request", "Forty packs\u0007 please"],
    ["request", "Forty packs​ please"],
    ["request", "Forty packs please"],
    ["request", "Forty packs\tplease, monthly"],
  ])("refuses %s %j", (field, value) => {
    expect(parse({ [field]: value }).success).toBe(false);
  });

  it("accepts the limits: name 2 and 80, request 10 and 2000 with line breaks", () => {
    expect(parse({ name: "Ab" }).success).toBe(true);
    expect(parse({ name: "A".repeat(80) }).success).toBe(true);
    expect(parse({ request: "x".repeat(10) }).success).toBe(true);
    expect(parse({ request: `${"x".repeat(999)}\n${"y".repeat(1000)}` }).success).toBe(true);
  });

  it("takes an optional product slug and the honeypot, and nothing else", () => {
    expect(parse({ productSlug: "sacuwin-100" }).data?.productSlug).toBe("sacuwin-100");
    expect(parse({ productSlug: "Sacuwin 100" }).success).toBe(false);
    expect(parse({ website: "" }).success).toBe(true);
    expect(parse({ website: "http://spam.example" }).data?.website).toBe("http://spam.example");
    expect(parse({ marketing: true }).success).toBe(false);
  });

  it("states the limits the page mirrors", () => {
    expect(ENQUIRY_LIMITS).toEqual({ nameMin: 2, nameMax: 80, requestMin: 10, requestMax: 2000 });
  });
});
