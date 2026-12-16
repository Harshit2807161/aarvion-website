import { readFileSync } from "node:fs";
import path from "node:path";
import postcss from "postcss";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(path.resolve(import.meta.dirname, p), "utf8");
const css = read("orders.css");
const selectors = new Set<string>();
postcss.parse(css).walkRules((r) => r.selectors.forEach((s) => selectors.add(s.trim())));

describe("orders.css", () => {
  it("is imported by globals.css into the components layer", () => {
    expect(read("../app/globals.css")).toContain('@import "../styles/orders.css" layer(components);');
  });

  it("ports the rules the order page uses", () => {
    for (const s of [
      ".band-order",
      ".slip",
      ".slip-no .dm",
      ".ord-grid",
      ".ord-main",
      ".ord-aside",
      ".panel",
      ".box h3",
      ".actions-list .why",
      ".tl-item::before",
      ".tl-item.is-hold .tl-body",
      ".tl-item.is-cancel .tl-dot",
      ".track",
      ".reasons .opt",
      ".olist",
      ".oitem",
      ".oitem-side",
      ".olist > li:first-child > .oitem",
    ]) {
      expect(selectors, s).toContain(s);
    }
  });

  it("uses the renamed line token, never the old one", () => {
    expect(css).not.toMatch(/var\(--line-strong\)/);
  });

  it("animates the slip only when motion is allowed, and only opacity and transform", () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\)[^}]*slip-stamp/s);
    const keyframes = /@keyframes slip-stamp \{([^}]*\})\s*\}/.exec(css)?.[1] ?? "";
    expect(keyframes).toMatch(/opacity/);
    expect(keyframes).toMatch(/transform/);
    expect(keyframes).not.toMatch(/\b(width|height|top|left|margin)\b/);
  });
});
