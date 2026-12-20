import { describe, expect, it } from "vitest";
import {
  assertLegalConfigComplete,
  LEGAL_PLACEHOLDER,
  LegalConfigError,
  legalValue,
  pendingLegalFields,
  POLICY_VERSION,
  resolveSiteMetadataBase,
  SITE_CONFIG,
  type SiteConfig,
} from "./site";

const CARE = { phone: "+91 11 0000 0000", email: "care@example.test", hours: "9 AM to 5 PM" };
const filled: SiteConfig = {
  ...SITE_CONFIG,
  drugLicenceNumbers: ["DL-1"],
  gstin: "07AAAAA0000A1Z5",
  customerCare: CARE,
};

describe("SITE_CONFIG", () => {
  it("holds the legal facts the owner supplied on 2026-12-19", () => {
    expect(SITE_CONFIG).toEqual({
      storeName: "Aarvion Pharmaceuticals",
      address: [
        "Plot No. 70, Second Floor, Functional Industrial Estate,",
        "Patparganj, New Delhi 110092",
      ],
      copyrightYear: 2026,
      drugLicenceNumbers: ["WLF21B2025DL000397"],
      gstin: "07AROPK1998E1ZD",
      customerCare: {
        phone: "+91 99119 70955",
        email: "aarvionpharmaceuticals@gmail.com",
        hours: "9 AM to 5 PM",
      },
      onlinePayments: false,
    });
    expect(POLICY_VERSION).toBe("2026-12-20");
  });

  it("holds no pharmacist or grievance officer (owner decision)", () => {
    expect(Object.keys(SITE_CONFIG).join(" ")).not.toMatch(/pharmacist|grievance/i);
  });
});

describe("legal config", () => {
  const empty: SiteConfig = {
    ...SITE_CONFIG,
    drugLicenceNumbers: null,
    gstin: null,
    customerCare: null,
  };

  it("has nothing pending, so the production gate no longer refuses on it", () => {
    expect(pendingLegalFields()).toEqual([]);
    expect(() => assertLegalConfigComplete()).not.toThrow();
  });

  it("assertLegalConfigComplete throws a LegalConfigError naming every unset field", () => {
    const fields = ["drugLicenceNumbers", "gstin", "customerCare"];
    expect(pendingLegalFields(empty)).toEqual(fields);
    expect(() => assertLegalConfigComplete(empty)).toThrow(LegalConfigError);
    expect(() => assertLegalConfigComplete(empty)).toThrow(fields.join(", "));
  });

  it("does not throw for a filled config, which has nothing pending", () => {
    expect(pendingLegalFields(filled)).toEqual([]);
    expect(() => assertLegalConfigComplete(filled)).not.toThrow();
  });

  it("treats an empty licence list or blank string as pending", () => {
    expect(pendingLegalFields({ ...filled, drugLicenceNumbers: [] })).toEqual([
      "drugLicenceNumbers",
    ]);
    expect(pendingLegalFields({ ...filled, gstin: "  " })).toEqual(["gstin"]);
  });

  it("treats partial customer care details as pending", () => {
    expect(pendingLegalFields({ ...filled, customerCare: { ...CARE, email: null } })).toEqual([
      "customerCare",
    ]);
    expect(pendingLegalFields({ ...filled, customerCare: { ...CARE, phone: null } })).toEqual([
      "customerCare",
    ]);
  });

  it("legalValue shows the placeholder for null and the value otherwise", () => {
    expect(LEGAL_PLACEHOLDER).toBe("To be added");
    expect(legalValue(null)).toBe("To be added");
    expect(legalValue(undefined)).toBe("To be added");
    expect(legalValue("")).toBe("To be added");
    expect(legalValue("07AAAAA0000A1Z5")).toBe("07AAAAA0000A1Z5");
  });
});

describe("resolveSiteMetadataBase", () => {
  it("uses APP_URL when set", () => {
    expect(resolveSiteMetadataBase("https://aarvion.example/").origin).toBe(
      "https://aarvion.example",
    );
  });

  it("falls back to the local dev origin when APP_URL is unset or blank", () => {
    expect(resolveSiteMetadataBase(undefined).href).toBe("http://localhost:3000/");
    expect(resolveSiteMetadataBase("").href).toBe("http://localhost:3000/");
  });

  it("falls back for a malformed or non-http(s) value instead of throwing", () => {
    for (const bad of [
      "not a url",
      "aarvion.example",
      "ftp://aarvion.example",
      "javascript:alert(1)",
    ]) {
      expect(resolveSiteMetadataBase(bad).href).toBe("http://localhost:3000/");
    }
  });
});
