import { describe, expect, it } from "vitest";
import { BulkEnquiryInput } from "@/server/enquiries/rules";
import { EMPTY, type Values, checkEnquiryField, readEnquiry } from "./enquiry-input";

const GOOD: Values = {
  name: "Asha Verma",
  phone: "+91 98765 43210",
  email: "asha@example.com",
  request: "Forty packs of Sacuwin 100 a month,\nfor our clinic.",
};

const readyBody = () => {
  const r = readEnquiry(GOOD);
  if (!("body" in r)) throw new Error("GOOD must be valid");
  return r.body;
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

/**
 * The page and the route must agree in both directions on borderline values: what one accepts the
 * other accepts, what one refuses the other refuses (review 1c-I1).
 */
const BORDERLINE = [
  ["email", "asha@example.com"],
  ["email", "Asha.Verma+bulk@Example.co.in"],
  ["email", "asha..verma@example.com"],
  ["email", ".asha@example.com"],
  ["email", "asha.@example.com"],
  ["email", "asha@exa_mple.com"],
  ["email", "asha@example.com."],
  ["email", "asha@example"],
  ["email", "asha@example.c"],
  ["email", "asha@-example.com"],
  ["email", "asha@sub.example.com"],
  ["email", "o'brien@example.com"],
  ["email", "आशा@example.com"],
  ["email", "asha@उदाहरण.भारत"],
  ["email", "asha@xn--p1b6ci4b4b3a.xn--h2brj9c"],
  ["email", "asha verma@example.com"],
  ["email", `${"a".repeat(240)}@example.com`],
  ["email", `${"a".repeat(250)}@example.com`],
  ["name", "Asha Verma"],
  ["name", "अनु\u200Dराधा"],
  ["name", "Asha\u200D"],
  ["name", "Asha 😀"],
  ["name", "A".repeat(80)],
  ["name", "A".repeat(81)],
  ["name", "Ab"],
  ["name", "  Ab  "],
  ["phone", "+91 98765 43210"],
  ["phone", "919876543210"],
  ["phone", "09876543210"],
  ["phone", "(98765) 43210"],
  ["phone", "98765.43210"],
  ["phone", "+92 98765 43210"],
  ["phone", "९८७६५४३२१०"],
  ["request", "Forty packs\r\nevery month."],
  ["request", "Forty packs\revery month."],
  ["request", "Forty\tpacks every month."],
  ["request", "Forty\u00A0packs every month."],
  ["request", "Forty packs\u200B every month."],
  ["request", "     short     "],
  ["request", "x".repeat(2000)],
  ["request", `${"x".repeat(1999)}\r\n`],
] as const;

describe("page and server agree on borderline values", () => {
  it.each(BORDERLINE)("%s %j", (field, value) => {
    const page = checkEnquiryField(field, value) === undefined;
    const r = readEnquiry({ ...GOOD, [field]: value });
    // What the page would send if it let the value through, else the raw value.
    const sent = "body" in r ? r.body[field] : value;
    const server = BulkEnquiryInput.safeParse({ ...readyBody(), [field]: sent }).success;
    expect(
      page,
      `page ${page ? "accepts" : "refuses"}, server ${server ? "accepts" : "refuses"}`,
    ).toBe(server);
  });
});
