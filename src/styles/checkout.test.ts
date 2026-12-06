import { readFileSync } from "node:fs";
import path from "node:path";
import postcss from "postcss";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(path.resolve(import.meta.dirname, p), "utf8");
const css = read("checkout.css");
const root = postcss.parse(css);
const selectors = new Set<string>();
root.walkRules((r) => r.selectors.forEach((s) => selectors.add(s.trim())));

describe("checkout.css", () => {
  it("is imported by globals.css into the components layer", () => {
    expect(read("../app/globals.css")).toContain('@import "../styles/checkout.css" layer(components);');
  });

  it("ports the rules the checkout shell and its steps use", () => {
    for (const s of [
      ".store-head--reduced",
      ".sh-secure",
      ".prog",
      ".prog-step",
      ".prog-item.is-current .prog-dot",
      ".co-grid",
      ".co-steps",
      ".co-aside",
      ".co-sum-toggle",
      ".cstep",
      ".cstep.is-done .cstep-num",
      ".opts",
      ".opt-radio::after",
      ".opt-add",
      ".addr-form",
      ".review-row",
      ".place-total b",
    ]) {
      expect(selectors, s).toContain(s);
    }
  });

  it("uses --color-line-strong, never the prototype's --line-strong [C13]", () => {
    expect(css).not.toMatch(/var\(--line-strong\)/);
    expect(css).toContain("var(--color-line-strong)");
  });

  it("ports the prescription option card (flows.css 649 to 650): the Rx mark between the radio and the text", () => {
    expect(selectors).toContain(".opt-rx");
    expect(selectors).toContain(".opt .rx-doc");
    root.walkRules(".opt-rx", (r) =>
      r.walkDecls("grid-template-columns", (d) => expect(d.value).toBe("24px 46px minmax(0, 1fr)")),
    );
  });

  it("restates nothing that shell.css, forms.css or cart.css already own", () => {
    for (const s of [".band", ".band-title", ".work", ".seg", ".seg-thumb", ".form-grid", ".receipt", ".lines"]) {
      expect(selectors, s).not.toContain(s);
    }
  });

  it("collapses the layout and sums up under a toggle at 960px, reduced header row at 880px", () => {
    const media = css.replace(/\s+/g, " ");
    expect(media).toMatch(/@media \(max-width: 960px\) \{ \.co-grid \{ grid-template-columns: minmax\(0, 1fr\)/);
    expect(media).toMatch(/@media \(max-width: 880px\) \{ :root:has\(\.store-head--reduced\) \{ --hdr-h: 56px/);
  });

  it("reserves height for the loading block, so the footer does not jump when the steps arrive", () => {
    let minHeight = "";
    root.walkRules(".co-loading", (r) => r.walkDecls("min-height", (d) => void (minHeight = d.value)));
    expect(minHeight).not.toBe("");
  });
});
