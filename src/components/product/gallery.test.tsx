import { fireEvent, render, screen } from "@testing-library/react";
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

  it("marks the first thumbnail current and moves the mark without following the hash", () => {
    render(
      <Gallery images={[image(1), image(2), image(3)]} imageSource="aarvion" name="Sacuwin 100" />,
    );
    const thumbs = screen.getAllByRole("link", { name: /^Show photo/ });
    expect(thumbs.map((a) => a.getAttribute("aria-current"))).toEqual(["true", null, null]);
    track().scrollTo = () => {};
    expect(fireEvent.click(thumbs[2]!)).toBe(false); // default prevented: no jump, no #photo-3
    expect(thumbs.map((a) => a.getAttribute("aria-current"))).toEqual([null, null, "true"]);
  });

  it("links each photo to its full-size file, named by its alt text", () => {
    render(<Gallery images={[image(1), image(2)]} imageSource="aarvion" name="Sacuwin 100" />);
    expect(screen.getByRole("link", { name: "Pack 2, open full size" })).toHaveAttribute(
      "href",
      "/media/products/x-2.webp",
    );
  });
});
