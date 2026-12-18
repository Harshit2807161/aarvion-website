import { describe, expect, it } from "vitest";
import { BulkEnquiryInput } from "@/server/enquiries/rules";
import { EMPTY, type Values, checkEnquiryField, readEnquiry } from "./enquiry-input";

const GOOD: Values = {
  name: "Asha Verma",
  phone: "+91 98765 43210",
  email: "asha@example.com",
  request: "Forty packs of Sacuwin 100 a month,\nfor our clinic.",
};

const REJECTED = [
  ["name", "", "Enter your name."],
  ["name", "A", "Enter your full name, at least 2 letters."],
  ["name", "12345", "Enter your full name, at least 2 letters."],
  ["name", "A".repeat(81), "Use 80 characters or fewer."],
  ["name", "As​ha", "Remove any characters that can’t be printed, such as invisible ones."],
  ["phone", "", "Enter your mobile number."],
  ["phone", "51234 56789", "Enter a 10-digit mobile number that starts with 6, 7, 8 or 9."],
  ["phone", "98765", "Enter a 10-digit mobile number that starts with 6, 7, 8 or 9."],
  ["email", "", "Enter your email address."],
  ["email", "asha@", "Enter an email address like name@example.com."],
  ["request", "", "Tell us what you need."],
  ["request", "Short one", "Write at least 10 characters."],
  ["request", "x".repeat(2001), "Use 2,000 characters or fewer."],
  [
    "request",
    "Forty packs\u0007 please",
    "Remove any characters that can’t be printed, such as invisible ones.",
  ],
] as const;

describe("checkEnquiryField", () => {
  it.each(REJECTED)("%s %j -> %s", (field, value, message) => {
    expect(checkEnquiryField(field, value)).toBe(message);
  });

  // The page's rules must not drift from the route's: what the page refuses, the schema refuses.
  it.each(REJECTED)("%s %j is refused by the server's BulkEnquiryInput too", (field, value) => {
    const r = readEnquiry(GOOD);
    if (!("body" in r)) throw new Error("GOOD must be valid");
    expect(BulkEnquiryInput.safeParse({ ...r.body, [field]: value }).success).toBe(false);
  });

  it.each([
    ["name", "Ab"],
    ["name", "A".repeat(80)],
    ["phone", "9876543210"],
    ["request", "x".repeat(10)],
    ["request", `${"x".repeat(1000)}\r\n${"y".repeat(998)}`],
  ] as const)("%s %j is accepted by the page and the server", (field, value) => {
    expect(checkEnquiryField(field, value)).toBeUndefined();
    const r = readEnquiry({ ...GOOD, [field]: value });
    if (!("body" in r)) throw new Error("must be valid");
    expect(BulkEnquiryInput.safeParse(r.body).success).toBe(true);
  });
});

describe("readEnquiry", () => {
  it("sends trimmed values, the phone as ten digits, an empty honeypot and the product", () => {
    expect(readEnquiry({ ...GOOD, name: "  Asha Verma " }, "sacuwin-100")).toEqual({
      body: {
        name: "Asha Verma",
        phone: "9876543210",
        email: "asha@example.com",
        request: GOOD.request,
        productSlug: "sacuwin-100",
        website: "",
      },
    });
  });

  it("returns every invalid field's message, in form order", () => {
    const r = readEnquiry(EMPTY);
    expect(Object.keys("errors" in r ? r.errors : {})).toEqual([
      "name",
      "phone",
      "email",
      "request",
    ]);
  });
});
