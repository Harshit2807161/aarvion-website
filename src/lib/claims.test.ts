import { describe, expect, it } from "vitest";
import { CATEGORY_LIST } from "@/server/catalogue/categories";
import {
  BANNED_CLAIMS,
  findClaims,
  findSlugClaims,
  findStaffCopyClaims,
  hasInvisibleChars,
  normalizeCopy,
  THERAPEUTIC_CLAIMS,
} from "./claims";

/** A pattern's source with \uXXXX, \u{X} and \xHH escapes turned into the characters they name. */
const ODD_SPACES = /[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g;
const unescapeSource = (src: string) =>
  src.replace(/\\(\\|u\{[0-9a-f]+\}|u[0-9a-f]{4}|x[0-9a-f]{2})/gi, (m, e: string) =>
    e === "\\" ? m : String.fromCodePoint(parseInt(e.replace(/^u\{?|^x|\}$/gi, ""), 16)),
  );

describe("findClaims: visible-text bans", () => {
  it.each([
    "Cardiac therapy for you",
    "Our Cardiology range",
    "Ophthalmology products",
    "Diabetology care",
    "Therapy area: heart",
  ])("flags %j", (text) => {
    expect(findClaims(text).length).toBeGreaterThan(0);
  });

  it("passes every shopper-facing category name, while the slugs would be flagged", () => {
    const live = CATEGORY_LIST.filter((c) => c.status !== "hidden");
    for (const c of live) expect(findClaims(c.name), c.name).toEqual([]);
    // The Latin specialty slugs are banned in visible text, so findClaims must only ever be run on
    // visible text, never on slugs, hrefs or ids.
    const flagged = CATEGORY_LIST.filter((c) => findClaims(c.slug).length > 0).map((c) => c.slug);
    expect(flagged).toEqual(["cardiology", "diabetology", "ophthalmology"]);
  });
});

describe("findClaims: Rx-universal copy [C25]", () => {
  it.each([
    "Every medicine needs a prescription.",
    "All of our medicines require a valid prescription.",
    "These products all need a prescription.",
    "You need a prescription for all medicines.",
    "A prescription is required for every medicine we sell.",
    "Prescription needed on each pack.",
    "Every order needs a prescription.",
    "Each order requires a valid Rx.",
    "No medicine is sold without a prescription.",
    "No medicines are dispensed without a valid prescription.",
  ])("flags %j", (text) => {
    expect(findClaims(text).length).toBeGreaterThan(0);
  });

  it.each([
    "A medicine that needs a prescription is sold only against a valid prescription.",
    "Schedule H and H1 medicines need a prescription.",
    "Upload your prescription for your order.",
    "We check every prescription before packing.",
    "Your order is packed after a pharmacist checks the prescription.",
    "Our pharmacist checks the prescription for every order.",
    "Pick the medicine, then add a photo of a valid prescription.",
  ])("lets the stated rule through: %j", (text) => {
    expect(findClaims(text)).toEqual([]);
  });

  it("skips only the Rx-universal patterns when the page computed allRx", () => {
    expect(findClaims("You need a prescription for all medicines.", { allRx: true })).toEqual([]);
    expect(findClaims("No medicine is sold without a prescription.", { allRx: true })).toEqual([]);
    expect(findClaims("Every medicine needs a prescription. Best price.", { allRx: true })).toEqual(
      ["Best price"],
    );
  });

  it("flags a count of reviews on one line, but not a numbered step label above the word Review", () => {
    expect(findClaims("Read 4 reviews")).toEqual(["4 reviews"]);
    expect(findClaims("Rated by 120\u00a0reviews").length).toBeGreaterThan(0);
    // The checkout rail: the step number and its label are separate lines of visible text.
    expect(findClaims("3\nPayment\n4\nReview")).toEqual([]);
  });
});

describe("findStaffCopyClaims: therapeutic claims in staff-edited copy", () => {
  it.each([
    "Cures diabetes",
    "Cured in a week",
    "Curing high sugar",
    "Heals the heart",
    "Healing tablet",
    "Treats high sugar",
    "Used to treat asthma",
    "Treatment of hypertension",
    "Treatment for eye strain",
    "Prevents heart attack",
    "Prevent stroke",
    "Reverses diabetes",
    "Reverse blood pressure",
    "A miracle tablet",
    "Permanent relief from pain",
    "Permanent cure",
    "Guaranteed results",
    "100% effective",
    "100 % effective",
    "No side effects",
    "no side-effects",
  ])("flags %j", (text) => {
    expect(findStaffCopyClaims([text]).length).toBeGreaterThan(0);
  });

  it.each([
    "Caftop 20 mg",
    "Tablet",
    "Strip of 10 tablets",
    "Heart care",
    "Healthy living",
    "Preventive health check",
    "Reversible lock",
    "Metformin hydrochloride",
    "500 mg",
  ])("lets ordinary copy through: %j", (text) => {
    expect(findStaffCopyClaims([text])).toEqual([]);
  });

  it("also applies the shared banned list, with the Rx-universal line allowed", () => {
    expect(findStaffCopyClaims(["Best price strip"])).toEqual(["Best price"]);
    expect(findStaffCopyClaims(["Every medicine needs a prescription"])).toEqual([]);
  });

  it("screens text after NFKC and with zero-width characters and soft hyphens removed", () => {
    for (const sneaky of [
      "cu\u00adre",
      "he\u200bal\u200cing",
      "pre\u2060vents",
      "\ufeffcures",
      "\uff23\uff35\uff32\uff25\uff33",
      "\ud835\udc1c\ud835\udc2e\ud835\udc2b\ud835\udc1e",
      "no\u200b side\u00ad effects",
      "100\uff05 effective",
      "Cardio\u200blogy",
    ]) {
      expect(findStaffCopyClaims([sneaky]).length, JSON.stringify(sneaky)).toBeGreaterThan(0);
    }
  });

  it("screens text with variation selectors, combining marks and Hangul fillers removed", () => {
    for (const sneaky of [
      "cu\ufe0fre",
      "he\u{e0100}aling",
      "cu\u034fres",
      "tr\u0301eats",
      "cu\u3164re",
      "he\u115fal\u1160ing",
      "pre\uffa0vents",
      "no\u3164 side effects",
      "c\u0327ures",
    ]) {
      expect(findStaffCopyClaims([sneaky]).length, JSON.stringify(sneaky)).toBeGreaterThan(0);
    }
  });

  it("hasInvisibleChars names what staff text may not store", () => {
    for (const bad of [
      "a\u200bb",
      "a\u00adb",
      "a\ufe0fb",
      "a\u034fb",
      "a\u3164b",
      "a\u115fb",
      "\ufeffa",
    ]) {
      expect(hasInvisibleChars(bad), JSON.stringify(bad)).toBe(true);
    }
    // Visible text, including a letter with its accent and a non-Latin name, is stored as typed.
    for (const ok of ["Tablet 10 mg", "Café", "e\u0301", "\u0939\u093f\u0902\u0926\u0940"]) {
      expect(hasInvisibleChars(ok), JSON.stringify(ok)).toBe(false);
    }
  });

  it("keeps Devanagari vowel signs and virama; strips marks only on Latin, Greek and Cyrillic", () => {
    expect(normalizeCopy("\u0907\u0932\u093e\u091c")).toBe("\u0907\u0932\u093e\u091c");
    expect(normalizeCopy("\u0915\u094d\u0937")).toBe("\u0915\u094d\u0937");
    expect(normalizeCopy("cu\u0301re")).toBe("cure");
    expect(normalizeCopy("\u03b1\u0301")).toBe("\u03b1");
    expect(normalizeCopy("\u0434\u0301")).toBe("\u0434");
  });

  it("strips a mark after a space, digit or hyphen, and refuses it at write", () => {
    for (const bad of [" \u0301cure", "5\u0301cure", "-\u0301cure", "\u0301cure"]) {
      expect(normalizeCopy(bad), JSON.stringify(bad)).not.toMatch(/\p{M}/u);
      if (!/^\d/.test(bad)) expect(findStaffCopyClaims([bad]).length).toBeGreaterThan(0);
      expect(hasInvisibleChars(bad), JSON.stringify(bad)).toBe(true);
    }
    expect(hasInvisibleChars("Caf\u00e9")).toBe(false);
    expect(hasInvisibleChars("cafe\u0301")).toBe(false);
    expect(hasInvisibleChars("\u0907\u0932\u093e\u091c")).toBe(false);
    expect(normalizeCopy("Caf\u00e9")).toBe("Cafe");
  });

  it("keeps a mark only on a letter of its own script family", () => {
    const cases: [string, string, boolean][] = [
      ["cu\u0901\u0301re", "cure", true],
      ["c\u00fare", "cure", false],
      ["cu\u0301re", "cure", false],
      ["c\u093fure", "cure", true],
      ["\u0907\u0301\u0932\u093e\u091c", "\u0907\u0932\u093e\u091c", true],
      ["\u0907\u0932\u093e\u091c", "\u0907\u0932\u093e\u091c", false],
      ["\u0915\u094d\u0937", "\u0915\u094d\u0937", false],
      ["\u0ba4\u0bae\u0bbf\u0bb4\u0bcd", "\u0ba4\u0bae\u0bbf\u0bb4\u0bcd", false],
      ["Caf\u00e9", "Cafe", false],
      ["Cafe\u0301", "Cafe", false],
      [" \u0301cure", " cure", true],
      ["1\u0301", "1", true],
      ["-\u0301", "-", true],
    ];
    for (const [input, screened, refused] of cases) {
      expect(normalizeCopy(input), JSON.stringify(input)).toBe(screened);
      expect(hasInvisibleChars(input), JSON.stringify(input)).toBe(refused);
    }
  });

  it("screens and refuses controls, unassigned and default-ignorable characters, blank letters and odd spaces", () => {
    for (const bad of ["cu\u2065re", "cu\ufff0re", "cu\u{E0080}re", "cu\u0081re", "cu\u2800re"]) {
      expect(normalizeCopy(bad), JSON.stringify(bad)).toBe("cure");
      expect(hasInvisibleChars(bad), JSON.stringify(bad)).toBe(true);
    }
    for (const bad of [
      "cu\u2009re",
      "cu\u00a0re",
      "cu\u200ahre",
      "cu\u2028re",
      "cu\u2029re",
      "cu\nre",
      "cu\tre",
    ]) {
      expect(hasInvisibleChars(bad), JSON.stringify(bad)).toBe(true);
    }
    for (const ok of ["Sacuwin 100 mg", "Caf\u00e9", "\u0907\u0932\u093e\u091c"]) {
      expect(hasInvisibleChars(ok), ok).toBe(false);
    }
  });

  it("a joiner is allowed only between two Indic characters", () => {
    expect(hasInvisibleChars("\u0915\u094d\u200d\u0937")).toBe(false);
    expect(hasInvisibleChars("\u0915\u093f\u200dcure")).toBe(true);
    expect(hasInvisibleChars("cure\u200d\u0915")).toBe(true);
  });

  it("a private-use character is invisible: screened away and refused", () => {
    for (const bad of ["cu\ue000re", "cu\u{f0000}re"]) {
      expect(normalizeCopy(bad), JSON.stringify(bad)).toBe("cure");
      expect(hasInvisibleChars(bad), JSON.stringify(bad)).toBe(true);
    }
  });

  it("a banned pattern with a non-ASCII letter does not use \\b (it does not bound such letters)", () => {
    for (const re of [...BANNED_CLAIMS, ...THERAPEUTIC_CLAIMS]) {
      if (/\p{L}/u.test(unescapeSource(re.source).replace(/[\x00-\x7f]/g, ""))) {
        expect(re.source, String(re)).not.toContain("\\b");
      }
    }
  });

  it("every pattern in the lists is already normalised, so it can match normalised text", () => {
    for (const re of [...BANNED_CLAIMS, ...THERAPEUTIC_CLAIMS]) {
      // A no-break or other odd space can only be matched in raw text (findClaims), so it may sit
      // only inside a class that also holds a plain space; written alone it never matches
      // normalised text (NFKD turns it into U+0020).
      const src = unescapeSource(re.source).replace(/\[[^\]]*\]/g, (cls) =>
        cls.includes(" ") ? cls.replace(ODD_SPACES, "") : cls,
      );
      expect(src.trim(), String(re)).not.toBe("");
      expect(normalizeCopy(src), String(re)).toBe(src);
    }
  });

  it("allows ZWJ and ZWNJ beside an Indic letter, and refuses them elsewhere", () => {
    expect(hasInvisibleChars("\u0915\u094d\u200d\u0937")).toBe(false);
    expect(hasInvisibleChars("\u0915\u200c\u0937")).toBe(false);
    expect(hasInvisibleChars("cu\u200dre")).toBe(true);
    expect(hasInvisibleChars("a\u200c b")).toBe(true);
    expect(hasInvisibleChars("\u200d")).toBe(true);
    // Still screened with the joiner removed.
    expect(findStaffCopyClaims(["cu\u200dre"]).length).toBeGreaterThan(0);
  });

  it("skips null and undefined entries", () => {
    expect(findStaffCopyClaims([null, undefined, "Tablet"])).toEqual([]);
  });

  it("normalizeCopy leaves plain text alone and drops invisible format characters", () => {
    expect(normalizeCopy("Tablet 10 mg")).toBe("Tablet 10 mg");
    expect(normalizeCopy("a\u00adb\u200bc\u2060d\ufeffe")).toBe("abcde");
    expect(normalizeCopy("\uff21\uff22")).toBe("AB");
  });

  it("keeps the therapeutic list out of findClaims, which the page tests run", () => {
    expect(THERAPEUTIC_CLAIMS.length).toBeGreaterThan(5);
    expect(findClaims("Our delivery treats every parcel with care; healing starts here")).toEqual(
      [],
    );
  });
});

describe("findSlugClaims: therapeutic wording in slugs", () => {
  it.each(["cure-sugar-50", "heal-pro", "reverse-sugar", "no-side-effects-10", "he\u200bal-x"])(
    "flags %j",
    (slug) => {
      expect(findSlugClaims([slug]).length).toBeGreaterThan(0);
    },
  );

  it.each(["cardiology-pack", "vildage-m-50-1000", "sacuwin-100", "healix-10", "procure-5"])(
    "lets %j through, even where the banned list would not",
    (slug) => {
      expect(findSlugClaims([slug])).toEqual([]);
    },
  );
});

describe("unescapeSource", () => {
  it("a lone no-break space in a pattern is caught by the normalised-form guard", () => {
    const flagged = (src: string) => normalizeCopy(src) !== src;
    expect(flagged("cure\u00a0all")).toBe(true);
    expect(flagged("cure all")).toBe(false);
  });

  it("makes an escaped non-ASCII letter visible to the guards", () => {
    expect(unescapeSource("\\u0915\\u{1F600}\\xe9\\bcure")).toBe("\u0915\u{1F600}\u00e9\\bcure");
    // Exact forms only: an escaped backslash stays, \x needs two digits, \u needs four.
    expect(unescapeSource("\\\\u0915")).toBe("\\\\u0915");
    expect(unescapeSource("\\xe")).toBe("\\xe");
    expect(unescapeSource("\\u041")).toBe("\\u041");
  });
});
