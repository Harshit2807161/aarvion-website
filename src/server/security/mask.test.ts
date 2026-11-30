import { describe, expect, it } from "vitest";
import { maskEmail, maskPhone } from "./mask";

describe("maskPhone", () => {
  it("keeps the country code and the last four digits", () => {
    expect(maskPhone("+919876543210")).toBe("+91******3210");
  });
  it("never echoes input that is not an E.164 number", () => {
    expect(maskPhone("9876543210")).toBe("***");
    expect(maskPhone("")).toBe("***");
    expect(maskPhone("+91 98765 43210")).toBe("***");
    expect(maskPhone("+1234567")).toBe("***");
  });
});

describe("maskEmail", () => {
  it("keeps the first character of the local part and the domain, and the last label", () => {
    expect(maskEmail("asha.rao@example.com")).toBe("a***@e***.com");
    expect(maskEmail("x@mail.co.in")).toBe("x***@m***.in");
  });
  it("handles a domain with no dot", () => {
    expect(maskEmail("a@localhost")).toBe("a***@l***");
  });
  it("never echoes input that is not an email", () => {
    expect(maskEmail("no-at-sign")).toBe("***");
    expect(maskEmail("@example.com")).toBe("***");
    expect(maskEmail("a@")).toBe("***");
    expect(maskEmail("")).toBe("***");
  });
});
