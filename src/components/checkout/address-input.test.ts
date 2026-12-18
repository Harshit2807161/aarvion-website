import { describe, expect, it } from "vitest";
import { normMobile } from "@/components/auth/phone";
import { NOT_PLAIN_TEXT } from "@/lib/plain-text-rule";
import { plainText } from "@/lib/plain-text";
import { AddressInput } from "@/server/account/addresses";
import { EMPTY, type Values, checkAddressField, readAddress } from "./address-input";

const readyInput = () => {
  const r = readAddress(GOOD, false);
  if (!("input" in r)) throw new Error("GOOD must be valid");
  return r.input;
};
const GOOD: Values = {
  name: "Asha Verma",
  mobile: "98765 43210",
  line1: "B-12, Green Park",
  line2: "Near the market",
  landmark: "",
  pincode: "110016",
  city: "New Delhi",
  state: "Delhi",
};

const REJECTED = [
  ["name", "", "Enter the name of the person receiving the order."],
  ["name", "A", "Enter the full name, at least 2 letters."],
  ["name", "12345", "Enter the full name, at least 2 letters."],
  ["name", "A".repeat(81), "Use 80 characters or fewer."],
  ["name", "As\u200Bha", "Remove any characters that can’t be printed, such as invisible ones."],
  ["mobile", "", "Enter a mobile number the courier can call."],
  ["mobile", "51234 56789", "Enter a 10-digit mobile number that starts with 6, 7, 8 or 9."],
  ["mobile", "98765", "Enter a 10-digit mobile number that starts with 6, 7, 8 or 9."],
  ["line1", "x".repeat(121), "Use 120 characters or fewer."],
  ["line2", "", "Enter the area, street or sector."],
  ["landmark", "x".repeat(81), "Use 80 characters or fewer."],
  ["pincode", "", "Enter the 6-digit pincode."],
  ["pincode", "012345", "Pincodes don’t start with 0. Check the number."],
  ["pincode", "11001", "Enter a 6-digit pincode, like 110092."],
  ["city", "x".repeat(61), "Use 60 characters or fewer."],
  [
    "city",
    "New\u0007Delhi",
    "Remove any characters that can’t be printed, such as invisible ones.",
  ],
  ["state", "", "Choose the state or union territory."],
  ["state", "Atlantis", "Choose the state or union territory."],
] as const;

describe("checkAddressField", () => {
  it.each(REJECTED)("%s %j -> %s", (field, value, message) => {
    expect(checkAddressField(field, value)).toBe(message);
  });

  // The client's rules must not drift from the server's: every value refused here is refused by
  // the server's schema too, and the values accepted at the limits are accepted by it.
  it.each(REJECTED)("%s %j is refused by the server's AddressInput as well", (field, value) => {
    const input = {
      ...readyInput(),
      [field]: field === "mobile" ? normMobile(value) : value.trim(),
    };
    expect(AddressInput.safeParse(input).success).toBe(false);
  });

  it.each([
    ["name", "Ab"],
    ["name", "A".repeat(80)],
    ["line1", "x".repeat(120)],
    ["landmark", "x".repeat(80)],
    ["city", "x".repeat(60)],
    ["pincode", "999999"],
    ["state", "Ladakh"],
  ] as const)("%s %j is accepted by the client and the server", (field, value) => {
    expect(checkAddressField(field, value)).toBeUndefined();
    expect(AddressInput.safeParse({ ...readyInput(), [field]: value }).success).toBe(true);
  });

  it("accepts what the server accepts at its limits, and a blank landmark", () => {
    expect(checkAddressField("name", "Ab")).toBeUndefined();
    expect(checkAddressField("name", "A".repeat(80))).toBeUndefined();
    expect(checkAddressField("line1", "x".repeat(120))).toBeUndefined();
    expect(checkAddressField("landmark", "")).toBeUndefined();
    expect(checkAddressField("city", "x".repeat(60))).toBeUndefined();
    expect(checkAddressField("mobile", "+91 98765-43210")).toBeUndefined();
  });
});

describe("readAddress", () => {
  it("lists every invalid field of an empty form", () => {
    const r = readAddress(EMPTY, false);
    expect("errors" in r && Object.keys(r.errors)).toEqual([
      "name",
      "mobile",
      "line1",
      "line2",
      "pincode",
      "city",
      "state",
    ]);
  });

  it("builds an input the server's schema accepts: trimmed, ten-digit mobile, landmark only when given", () => {
    const r = readAddress({ ...GOOD, name: "  Asha Verma ", landmark: " Metro gate 2 " }, true);
    expect("input" in r && r.input).toEqual({
      name: "Asha Verma",
      mobile: "9876543210",
      line1: "B-12, Green Park",
      line2: "Near the market",
      landmark: "Metro gate 2",
      pincode: "110016",
      city: "New Delhi",
      state: "Delhi",
      makeDefault: true,
    });
    const none = readAddress(GOOD, false);
    expect("input" in none && "landmark" in none.input).toBe(false);
    expect(AddressInput.safeParse("input" in none && none.input).success).toBe(true);
  });
});

describe("the plain-text rule is the server's, not a copy (H16 m11)", () => {
  it("rejects exactly the characters plainText() rejects, from one shared pattern", () => {
    expect(NOT_PLAIN_TEXT.source).toBe("[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}\\p{Cs}\\p{Co}]");
    const samples = ["1 Park Street", "Flat\u0007 2", "Zero​width", "Line sep", "x"];
    for (const s of samples) {
      const server = plainText(1, 120).safeParse(s).success;
      expect(checkAddressField("line1", s) === undefined, JSON.stringify(s)).toBe(server);
    }
  });
});
