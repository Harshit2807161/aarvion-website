import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ProductImage } from "@/server/catalogue/schema";
import { Gallery } from "./gallery";

const image = (n: number): ProductImage => ({
  src: `/media/products/x-${n}.webp`,
  alt: `Pack ${n}`,
  width: 800,
  height: 800,
});

const track = () => screen.getByRole("group", { name: "Sacuwin 100 photos" });

describe("Gallery", () => {
  it("makes a scrollable track a tab stop, so a keyboard user can scroll it (axe)", () => {
    render(<Gallery images={[image(1), image(2)]} imageSource="aarvion" name="Sacuwin 100" />);
    expect(track().getAttribute("tabindex")).toBe("0");
  });

  it("does not make a single photo a dead tab stop", () => {
    render(<Gallery images={[image(1)]} imageSource="aarvion" name="Sacuwin 100" />);
    expect(track().hasAttribute("tabindex")).toBe(false);
  });
});
