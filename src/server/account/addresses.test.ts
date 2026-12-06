import { describe, expect, it } from "vitest";
import { AddressId, AddressInput, plainText } from "./addresses";
import { INDIAN_STATES } from "./india";

const valid = {
  name: "Asha Rao",
  mobile: "9876543210",
  line1: "12 Rose Lane",
  line2: "Shahdara",
  pincode: "110092",
  city: "New Delhi",
  state: "Delhi",
  makeDefault: false,
};

describe("INDIAN_STATES", () => {
  it("lists 28 states and 8 union territories, spelled as the prototype", () => {
    expect(INDIAN_STATES).toHaveLength(36);
    expect(new Set(INDIAN_STATES).size).toBe(36);
    expect(INDIAN_STATES).toContain("Delhi");
    expect(INDIAN_STATES).toContain("Dadra and Nagar Haveli and Daman and Diu");
  });
});

describe("AddressInput", () => {
  it("accepts a valid address, with or without a landmark", () => {
    expect(AddressInput.safeParse(valid).success).toBe(true);
    expect(AddressInput.safeParse({ ...valid, landmark: "Near the park" }).success).toBe(true);
  });
  it("refuses a mobile that does not start 6 to 9 or is not 10 digits", () => {
    expect(AddressInput.safeParse({ ...valid, mobile: "5123456789" }).success).toBe(false);
    expect(AddressInput.safeParse({ ...valid, mobile: "98765432100" }).success).toBe(false);
  });
  it("refuses a pincode starting 0 and accepts 110092", () => {
    expect(AddressInput.safeParse({ ...valid, pincode: "012345" }).success).toBe(false);
    expect(AddressInput.safeParse({ ...valid, pincode: "110092" }).success).toBe(true);
  });
  it("accepts a state only if it is in the list", () => {
    expect(AddressInput.safeParse({ ...valid, state: "Atlantis" }).success).toBe(false);
    for (const state of INDIAN_STATES) {
      expect(AddressInput.safeParse({ ...valid, state }).success).toBe(true);
    }
  });
  it("refuses a bidi override or other control or format character", () => {
    for (const bad of ["12 Rose‮Lane", "12\u0000Rose", "12\nRose", "12​Rose"]) {
      expect(AddressInput.safeParse({ ...valid, line1: bad }).success).toBe(false);
    }
  });
  it("refuses line and paragraph separators, private-use and lone surrogate characters", () => {
    for (const code of [0x2028, 0x2029, 0xe000, 0xd800]) {
      const line1 = `12${String.fromCharCode(code)}Rose`;
      expect(AddressInput.safeParse({ ...valid, line1 }).success).toBe(false);
    }
  });
  it("caps every field's length", () => {
    expect(AddressInput.safeParse({ ...valid, line1: "a".repeat(120) }).success).toBe(true);
    expect(AddressInput.safeParse({ ...valid, line1: "a".repeat(121) }).success).toBe(false);
    expect(AddressInput.safeParse({ ...valid, line2: "a".repeat(121) }).success).toBe(false);
    expect(AddressInput.safeParse({ ...valid, landmark: "a".repeat(81) }).success).toBe(false);
    expect(AddressInput.safeParse({ ...valid, city: "a".repeat(61) }).success).toBe(false);
    expect(AddressInput.safeParse({ ...valid, name: "a".repeat(81) }).success).toBe(false);
  });
  it("refuses a missing field, an empty line1 and unknown keys", () => {
    expect(AddressInput.safeParse({ ...valid, line1: "   " }).success).toBe(false);
    expect(AddressInput.safeParse({ ...valid, makeDefault: undefined }).success).toBe(false);
    expect(AddressInput.safeParse({ ...valid, isDefault: true }).success).toBe(false);
  });
  it("trims", () => {
    expect(AddressInput.parse({ ...valid, city: "  Delhi  " }).city).toBe("Delhi");
  });
});

describe("plainText", () => {
  it("allows an empty string when min is 0", () => {
    expect(plainText(0, 5).safeParse("").success).toBe(true);
  });
});

describe("AddressId", () => {
  it("accepts 24 lowercase hex characters only", () => {
    expect(AddressId.safeParse("0123456789abcdef01234567").success).toBe(true);
    for (const bad of [
      "abc",
      "$where",
      "0123456789ABCDEF01234567",
      "0123456789abcdef012345678",
      "",
    ]) {
      expect(AddressId.safeParse(bad).success).toBe(false);
    }
  });
});
