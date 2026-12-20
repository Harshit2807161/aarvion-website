import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ROUTES } from "@/config/routes";
import { findClaims } from "../../../tests/helpers/claims";
import { BANNER_SLIDES, bannerSlides } from "./banners";

const root = path.resolve(import.meta.dirname, "../../..");
const seed = JSON.parse(readFileSync(path.join(root, "data/products.json"), "utf8")) as {
  products: { slug: string; imageSource: string }[];
};
const ALL = seed.products.map(({ slug }) => ({ slug }));
const without = (slug: string) => ALL.filter((p) => p.slug !== slug);
const ids = (products: { slug: string }[]) =>
  bannerSlides(products, { onlinePayments: false }).map((s) => s.id);

describe("bannerSlides, the banner fallback", () => {
  it("shows all four for the full catalogue", () => {
    expect(ids(ALL)).toEqual(["sacuwin", "eye", "rx", "delivery"]);
  });

  it("drops Sacuwin when one pack is not live; prescription leads and eye moves last", () => {
    expect(ids(without("sacuwin-100"))).toEqual(["rx", "delivery", "eye"]);
  });

  it("drops the eye slide when one of its packs is not live", () => {
    expect(ids(without("hyloage-pg"))).toEqual(["sacuwin", "rx", "delivery"]);
  });

  it("always keeps prescription and delivery", () => {
    expect(ids([])).toEqual(["rx", "delivery"]);
  });

  it("shows only the owner's own pack photos on every slide", () => {
    const printer = new Map(seed.products.map((p) => [p.slug, p.imageSource]));
    for (const s of BANNER_SLIDES) {
      expect(
        s.needs.filter((slug) => printer.get(slug) !== "aarvion"),
        s.id,
      ).toEqual([]);
    }
  });

  it("names exactly the packs composited into each slide's shipped images", () => {
    for (const s of BANNER_SLIDES) {
      for (const file of [s.desktop.src, s.phone.src]) {
        const meta = JSON.parse(
          readFileSync(
            path.join(
              root,
              "assets/banners/provenance",
              `${path.basename(file).replace(/-[0-9a-f]{8}(?=\.webp$)/, "")}.json`,
            ),
            "utf8",
          ),
        ) as {
          cutouts?: string[];
        };
        const packs = (meta.cutouts ?? []).map((c) => path.basename(c, ".webp"));
        expect(packs.toSorted(), file).toEqual([...s.needs].toSorted());
      }
    }
  });

  it("the eye slide's line and alt name the eye packs it shows, and no others", () => {
    const eye = BANNER_SLIDES.find((s) => s.id === "eye")!;
    expect(eye.needs).toEqual(["hyloage", "hyloage-pg", "sysnet-ultra"]);
    expect(eye.line).toBe("Hyloage, Hyloage-PG and Sysnet Ultra.");
    expect(eye.alt).toBe(
      "Hyloage and Hyloage-PG eye drop packs on a stone pedestal, Sysnet Ultra on a taller one behind",
    );
  });

  it("never leads with a pack that is not Aarvion-printed", () => {
    const printer = new Map(seed.products.map((p) => [p.slug, p.imageSource]));
    for (const products of [ALL, ...ALL.map((p) => without(p.slug))]) {
      const lead = bannerSlides(products, { onlinePayments: false })[0]!;
      expect(lead.needs.filter((slug) => printer.get(slug) !== "aarvion")).toEqual([]);
    }
  });
});

describe("BANNER_SLIDES", () => {
  it("links each slide's button as the brief says", () => {
    expect(BANNER_SLIDES.map((s) => [s.id, s.cta.label, s.cta.href, s.cta.icon])).toEqual([
      ["sacuwin", "Shop Sacuwin", "#heart-care", "arrow"],
      ["eye", "Shop eye care", "#eye-care", "arrow"],
      ["rx", "Upload prescription", ROUTES.uploadRx, "upload"],
      ["delivery", "Browse all medicines", "#medicines", "arrow"],
    ]);
  });

  it("points at the shipped 1792 × 588 master and 840 × 472 phone crop of each scene", () => {
    for (const s of BANNER_SLIDES) {
      expect(s.desktop).toMatchObject({ width: 1792, height: 588 });
      expect(s.phone).toMatchObject({ width: 840, height: 472 });
    }
  });

  it("names every raster by its content, so no cache can serve a replaced one", () => {
    // Fails when a file changes without its name: use the names the composite script prints.
    for (const s of BANNER_SLIDES) {
      for (const [src, crop] of [
        [s.desktop.src, "1792"],
        [s.phone.src, "m"],
      ] as const) {
        const bytes = readFileSync(path.join(root, "public", src));
        const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 8);
        expect(src).toBe(`/banners/${s.id}-${crop}-${hash}.webp`);
      }
    }
  });

  it("never leads a heading or line with the discount", () => {
    for (const s of BANNER_SLIDES) {
      expect(s.title).not.toMatch(/^₹?\d|\d+% off/);
      expect(s.line).not.toMatch(/^₹?\d|\d+% off/);
    }
  });

  it("makes no invented claims in any copy, alt or dot name", () => {
    const copy = BANNER_SLIDES.flatMap((s) => [s.title, s.line, s.cta.label, s.alt, s.dot]);
    expect(findClaims(copy.join("\n"))).toEqual([]);
  });

  it("claims online payment only while online payments are on", () => {
    const line = (onlinePayments: boolean) =>
      bannerSlides(ALL, { onlinePayments }).find((s) => s.id === "delivery")!.line;
    expect(line(false)).toBe("Cash on delivery available.");
    expect(line(true)).toBe("Pay online or cash on delivery.");
  });
});
