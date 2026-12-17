/**
 * Claims the store must never make (PRODUCT.md "Evidence on Hand", AGENTS.md "Content", the UI
 * plan's "No invented claims"): licences and certifications, guarantees, cure claims, ratings,
 * reviews, customer or order counts, "bestseller", "trending" and therapy-area wording. The legal
 * page tests run `findClaims` over their rendered text and expect `[]`; each page or section task
 * adds the call to its own tests as it lands.
 *
 * The review patterns are narrow on purpose: "Under review" is a real prescription status. The
 * guarantee pattern lets a negated disclaimer through ("we do not guarantee", "cannot guarantee").
 *
 * It reads only the text it is given, so alt, aria-label and metadata strings need their own call.
 */
export const BANNED_CLAIMS: RegExp[] = [
  /licensed/i,
  /certified/i,
  /(?<!\b(?:do|does|did|can|could|will|would)\s+not\s+|\b(?:do|does|did|ca|could|wo|would)n['’]t\s+|\bcannot\s+)guarantee/i,
  /\b100%/,
  /best price/i,
  /\bcures?\b/i,
  /trusted by/i,
  /\b\d[\d,]*\+?\s+(customers|orders|patients)\b/i,
  /\brated\b/i,
  /\bcustomer reviews?\b/i,
  // Same line only: the checkout rail shows a step number above the word "Review".
  /\b\d+[ \t\u00a0]+reviews?\b/i,
  /bestseller/i,
  /trending/i,
  /therapy area/i,
  // Owner ruling (v2 brief): shoppers read Heart care, Eye care and so on, never "therapy" or the
  // Latin specialties. Slugs and URLs may keep them, so run findClaims on visible text only.
  /\btherapy\b/i,
  /\b(?:cardiolog|diabetolog|ophthalmolog)\w*/i,
];

/**
 * Copy that says every listed medicine needs a prescription [C25]. That is true only while the
 * catalogue is all-Rx, so a shopper may read it only where the page computes it from data
 * (`allRx`); otherwise state the rule ("a medicine that needs a prescription is sold only
 * against a valid prescription").
 */
export const RX_UNIVERSAL_CLAIMS: RegExp[] = [
  /\b(?:every|all|each)(?:\s+(?:of|our|the|its|these|listed|current|currently|available|aarvion(?:['’]s)?))*\s+(?:medicines?|products?|packs?)\b[^.]{0,60}?\b(?:prescriptions?|rx|schedule\s+h1?)\b/i,
  /\bcurrently listed\b/i,
  /\b(?:medicines|products)\b[^.]{0,30}?\ball\s+(?:need|require)s?\b/i,
  // Reverse order: the prescription first, the universal after ("You need a prescription for all medicines").
  /\b(?:prescriptions?|rx)\b[^.]{0,40}?\b(?:for|on)\s+(?:every|all|each)\b[^.]{0,30}?\b(?:medicines?|products?|packs?)\b/i,
  // "Every order needs a prescription": the order, not the medicine, as the subject.
  /\b(?:every|each|all)\s+(?:of\s+(?:our|the)\s+)?orders?\b[^.]{0,30}?\b(?:needs?|requires?)\b[^.]{0,30}?\b(?:prescriptions?|rx)\b/i,
  // "No medicine is sold without a prescription".
  /\bno\s+(?:medicines?|products?)\b[^.]{0,40}?\bwithout\b[^.]{0,20}?\b(?:prescriptions?|rx)\b/i,
];

/**
 * The first match of each banned pattern in `text`, in pattern order; `[]` when the copy is
 * clean. Pass `allRx: true` only when the page computed from catalogue data that every listed
 * product needs a prescription and renders its Rx-universal line from that; it skips the
 * RX_UNIVERSAL_CLAIMS check and nothing else.
 */
export function findClaims(text: string, { allRx = false }: { allRx?: boolean } = {}): string[] {
  const patterns = allRx ? BANNED_CLAIMS : [...BANNED_CLAIMS, ...RX_UNIVERSAL_CLAIMS];
  return patterns.flatMap((re) => {
    const hit = re.exec(text);
    return hit ? [hit[0]] : [];
  });
}

/**
 * Therapeutic claims: what the Drugs and Magic Remedies Act forbids advertising ("cure,
 * mitigation, treatment or prevention" of disease). Applied only to text staff edit and shoppers
 * read (`findStaffCopyClaims`), never by the page tests: policy pages may say "treatment" in
 * another sense. The list is deliberately conservative (it errs towards refusing; staff reword
 * and retry), and its final wording, plus Hindi and transliterated terms, awaits owner or legal
 * approval (docs/owner/copy-approvals.md). Patterns match normalised text (`normalizeCopy`).
 */
export const THERAPEUTIC_CLAIMS: RegExp[] = [
  /\bcur(?:e|es|ed|ing|ative)\b/i,
  /\bheal(?:s|ed|ing)?\b/i,
  /\btreat(?:s|ed|ing)?\b/i,
  /\btreatments?\s+(?:of|for)\b/i,
  /\bprevent(?:s|ed|ing)?\b/i,
  /\bprevention\s+(?:of|for)\b/i,
  /\brevers(?:e|es|ed|ing)\b/i,
  /\bmiracles?\b|\bmiraculous\b/i,
  /\bpermanent(?:ly)?\s+(?:relief|cure|cured)\b/i,
  /\bguaranteed\s+results?\b/i,
  /\b100\s*%\s*(?:effective|safe|natural|cure|relief)\b/i,
  /\bno\s+side[\s-]*effects?\b/i,
];

const INDIC =
  "\\p{Script=Devanagari}\\p{Script=Bengali}\\p{Script=Gurmukhi}\\p{Script=Gujarati}\\p{Script=Oriya}\\p{Script=Tamil}\\p{Script=Telugu}\\p{Script=Kannada}\\p{Script=Malayalam}";
/** A joiner (ZWNJ, ZWJ) is part of how Indic scripts are spelt; anywhere else it hides a word. */
// A mark belongs to a letter of its own script family: an Indic mark on an Indic letter run, any
// other mark on a non-Indic letter. Anything else is a disguise. (`v` flag: set operations.)
const IL = `[[${INDIC}]&&\\p{L}]`;
const IM = `[[${INDIC}]&&\\p{M}]`;
const NL = `[\\p{L}--[${INDIC}]]`;
const NM = `[\\p{M}--[${INDIC}]]`;
const JOINER = "\\u200c\\u200d";

/**
 * Characters that draw nothing: format characters (`\p{Cf}`), control characters (`\p{Cc}`, so a
 * tab or line break too), unassigned (`\p{Cn}`) and private-use (`\p{Co}`) code points, default-ignorable ones (joiners,
 * soft hyphen, variation selectors, the grapheme joiner, tag characters), the Hangul fillers and
 * the braille blank (letters that render blank).
 */
const INVISIBLE =
  /[\p{Cf}\p{Cc}\p{Cn}\p{Co}\p{Default_Ignorable_Code_Point}\u034f\ufe00-\ufe0f\u{e0100}-\u{e01ef}\u115f\u1160\u3164\uffa0\u2800]/u;
/** Spaces other than U+0020 (thin, hair, no-break, line and paragraph separators). */
const ODD_SPACE = /(?!\u0020)[\p{Zs}\p{Zl}\p{Zp}]/u;

/**
 * True when `text` holds an invisible character (see `INVISIBLE`). Staff text may not store one:
 * it has no use in a product name, pack or category name, and it is how a banned word is
 * disguised, so the admin write path refuses it (400 `invalid_request`) as well as screening
 * past it. A combining mark must sit on a letter of its own script family (an Indic mark on an
 * Indic letter, any other mark on a non-Indic letter): one at the start, after a space, digit or
 * punctuation, or on a letter of the other family ("cu" + Devanagari candra + acute) is refused
 * too, as a disguise. Allowed: the accent in "Caf\u00e9", Devanagari vowel signs and virama, and a
 * ZWJ or ZWNJ between two Indic-script characters (needed to spell Indic words). Spaces other
 * than U+0020 (thin, no-break, line separator), line breaks and tabs are refused: no staff field is
 * multi-line.
 */
export function hasInvisibleChars(text: string): boolean {
  if (ODD_SPACE.test(text)) return true;
  // A joiner stays only when both neighbours are Indic-script characters.
  const rest = text.replace(new RegExp(`(?<=[${INDIC}])[${JOINER}](?=[${INDIC}])`, "gu"), "");
  return (
    INVISIBLE.test(rest) ||
    new RegExp(`(?<!${NL}${NM}*)${NM}|(?<!${IL}${IM}*)${IM}`, "v").test(rest)
  );
}

/**
 * The text as a shopper reads it, so a disguised word cannot slip past a pattern: NFKD (fullwidth
 * and mathematical letters become plain ones, an accented letter splits into letter and mark),
 * then every invisible character removed, and every combining mark removed except an Indic mark
 * on an Indic letter (Devanagari vowel signs and virama are part of the letters there). An accent
 * ("cu\u0301re"), a mark after a space, digit or hyphen, and a mark of the other family on a letter
 * all go. Look-alike letters from another script (a Cyrillic "\u0441") are not mapped; the owner
 * list covers them. For screening only:
 * never store the result.
 */
export function normalizeCopy(text: string): string {
  return text
    .normalize("NFKD")
    .replace(new RegExp(INVISIBLE.source, "gu"), "")
    .replace(new RegExp(`${NM}|(?<!${IL}${IM}*)${IM}`, "gv"), "");
}

/**
 * Every match of the banned list and the therapeutic list in staff-edited, shopper-visible
 * `texts` (product copy, a category name), after `normalizeCopy`; `[]` when the copy is clean.
 * The Rx-universal check is skipped: it is about page copy, not a product's own fields.
 */
export function findStaffCopyClaims(texts: readonly (string | null | undefined)[]): string[] {
  return texts.flatMap((raw) => {
    if (raw == null) return [];
    const t = normalizeCopy(raw);
    return [...BANNED_CLAIMS, ...THERAPEUTIC_CLAIMS].flatMap((re) => {
      const hit = re.exec(t);
      return hit ? [hit[0]] : [];
    });
  });
}

/**
 * Therapeutic wording in slugs (a product's slug becomes its public URL, its family slug groups
 * its pack sizes). Only `THERAPEUTIC_CLAIMS` apply, with "-" read as a space: the banned list
 * would refuse a slug such as `cardiology-pack`, and slugs may name a therapy area (the category
 * slugs do).
 */
export function findSlugClaims(slugs: readonly string[]): string[] {
  return slugs.flatMap((slug) => {
    const t = normalizeCopy(slug).replaceAll("-", " ");
    return THERAPEUTIC_CLAIMS.flatMap((re) => {
      const hit = re.exec(t);
      return hit ? [hit[0]] : [];
    });
  });
}
