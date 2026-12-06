import { render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CardIcon, PinIcon } from "./checkout-glyphs";

const sprite = readFileSync(
  path.resolve(import.meta.dirname, "../../../design/prototype/pages/checkout.html"),
  "utf8",
);

describe("checkout glyphs", () => {
  it.each([
    ["card", CardIcon],
    ["pin", PinIcon],
  ] as const)("draws %s exactly as the prototype sprite, decorative", (name, Glyph) => {
    const m = sprite.match(new RegExp(`<symbol id="i-${name}" viewBox="0 0 24 24">(.*?)</symbol>`));
    const holder = document.createElement("div");
    holder.innerHTML = `<svg>${m![1]!}</svg>`;
    const svg = render(<Glyph />).container.querySelector("svg.i")!;
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.innerHTML).toBe(holder.querySelector("svg")!.innerHTML);
  });
});
