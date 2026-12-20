import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { findClaims } from "../../../tests/helpers/claims";
import { publicCatalogue } from "../../../tests/helpers/catalogue";
import { ROUTES } from "@/config/routes";
import { homeModel } from "@/lib/catalogue/home-model";
import { CATEGORY_LIST } from "@/server/catalogue/categories";
import { CategoryBento } from "./category-bento";

function setup(categories = CATEGORY_LIST) {
  return render(<CategoryBento model={homeModel(publicCatalogue(), categories)} />).container;
}

describe("CategoryBento (static composition, C3)", () => {
  it("is the pass act labelled by its Shop by category heading", () => {
    const c = setup();
    const act = c.querySelector("section#areas.act.areas");
    expect(act?.getAttribute("data-act")).toBe("pass");
    expect(act?.getAttribute("aria-labelledby")).toBe("areas-title");
    expect(c.querySelector("h2.h-section#areas-title")?.textContent).toBe("Shop by category");
  });

  it("links the tiles in order to their category pages", () => {
    const tiles = [...setup().querySelectorAll("a.tile")];
    expect(tiles.map((a) => a.querySelector(".tile-name")?.textContent)).toEqual([
      "Heart care",
      "Eye care",
      "Diabetes care",
      "Respiratory care",
      "Digestive care",
      "Bone and joint care",
      "Urinary care",
    ]);
    expect(tiles.map((a) => a.getAttribute("href"))).toEqual(
      [
        "cardiology",
        "ophthalmology",
        "diabetology",
        "respiratory",
        "gastroenterology",
        "orthopaedics",
        "urology",
      ].map((slug) => ROUTES.category(slug)),
    );
    expect(tiles.map((a) => a.className)).toEqual([
      "tile tile-cardio",
      "tile tile-eye",
      "tile tile-diab",
      "tile tile-resp",
      "tile tile-more tile-span-1",
      "tile tile-more tile-span-1",
      "tile tile-more tile-span-2",
    ]);
  });

  it("counts the medicines from the data and lists them", () => {
    const tiles = [...setup().querySelectorAll("a.tile")];
    expect(tiles.map((a) => a.querySelector(".tile-count")?.textContent)).toEqual([
      "9 medicines",
      "5 medicines",
      "27 medicines",
      "3 medicines",
      "2 medicines",
      "3 medicines",
      "2 medicines",
    ]);
    expect(tiles[0]!.querySelector(".tile-list")?.textContent).toBe(
      "Sacuwin 50, 100 and 200, Bemptor-R40, Pitatab 2 and 4, Pitatab-F and 2 more",
    );
  });

  it("names two brands at most on the small tiles, each kept whole", () => {
    const tiles = [...setup().querySelectorAll("a.tile")].slice(2);
    expect(tiles.map((t) => t.querySelector(".tile-list")?.textContent)).toEqual([
      "Vildage-M, Glyciwin-M1 and more",
      "Mucohelp, Erdogem and more",
      "Dexmore-60, Qraft",
      "Imecal-XT, Qcerin-50 and more",
      "Silonice 8, Silonice D8",
    ]);
    expect([...tiles[0]!.querySelectorAll(".tile-brand")].map((b) => b.textContent)).toEqual([
      "Vildage-M",
      "Glyciwin-M1",
      "and more",
    ]);
  });

  it("draws the art as decorative images, in layout order", () => {
    const art = setup().querySelector("a.tile-cardio .tile-art");
    expect(art?.getAttribute("aria-hidden")).toBe("true");
    const imgs = [...art!.querySelectorAll("img.ta")];
    expect(imgs.map((i) => i.className)).toEqual(["ta ta-1", "ta ta-2", "ta ta-3"]);
    expect(imgs.every((i) => i.getAttribute("alt") === "")).toBe(true);
  });

  it("has the arrow glyph on every link tile", () => {
    expect(setup().querySelectorAll("a.tile .tile-go svg").length).toBe(7);
  });

  it("carries the film ranges the engine reads", () => {
    const c = setup();
    expect([...c.querySelectorAll("a.tile")].map((a) => a.getAttribute("data-in"))).toEqual([
      ".02 .25 out",
      ".06 .29 out",
      ".1 .32 out",
      ".13 .35 out",
      ".13 .35 out",
      ".13 .35 out",
      ".13 .35 out",
    ]);
  });

  it("draws an extra area's art from its own pack", () => {
    const more = [...setup().querySelectorAll("a.tile-more .tile-art img")];
    expect(more).toHaveLength(3);
  });

  it("has no coming-soon tile while every area is live, and lists them in a non-link tile otherwise", () => {
    expect(setup().querySelector(".tile-soon")).toBeNull();
    const soon = setup(
      CATEGORY_LIST.map((c) =>
        c.slug === "urology" ? { ...c, status: "coming_soon" as const } : c,
      ),
    ).querySelector(".tile-soon");
    expect(soon?.tagName).toBe("DIV");
    expect(soon?.getAttribute("data-in")).toBe(".16 .37 out");
    expect(soon?.querySelector(".tile-count")?.textContent).toBe("Coming soon");
    expect([...soon!.querySelectorAll("li")].map((l) => l.textContent)).toEqual(["Urinary care"]);
  });

  it("makes no invented claims and never says therapy", () => {
    const text = setup().textContent ?? "";
    expect(findClaims(text)).toEqual([]);
    expect(text).not.toMatch(/therapy/i);
  });
});
