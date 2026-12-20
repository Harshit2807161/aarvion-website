import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";

// The served rasters' provenance (Figma file, generator, command) lives in
// assets/<dir>/provenance/, never under public/, where anyone could download it.
// public/brand/** has its own README and public/products is handled by
// sync-product-images, so neither has sidecars here.
const repo = path.resolve(import.meta.dirname, "..");
const root = path.join(repo, "public");
const provenance = (dir: string) => path.join(repo, "assets", dir, "provenance");

const FOIL = [
  "foil-plate",
  "foil-knurl-print",
  "foil-knurl-print-1x",
  "dome-hero",
  "dome-hero-m",
  "dome-floor",
].map((n) => `${n}.webp`);

const SCENES = ["sacuwin", "eye", "rx", "delivery"];
// A banner's file name ends in a content hash; its sidecar is named without one.
const plain = (file: string) => file.replace(/-[0-9a-f]{8}(?=\.webp$)/, "");
const BANNERS = SCENES.flatMap((s) => [`${s}-1792.webp`, `${s}-m.webp`]);
const BANNER_SIZES: Record<string, [number, number]> = {
  "-1792": [1792, 588],
  "-m": [840, 472],
};

function rasters(dir: string): string[] {
  return readdirSync(path.join(root, dir))
    .filter((f) => f.endsWith(".webp"))
    .map(plain)
    .sort();
}

/** The served file behind a plain name: "eye-m.webp" is banners/eye-m-<hash>.webp. */
function served(dir: string, file: string): string {
  const found = readdirSync(path.join(root, dir)).find((f) => plain(f) === file);
  if (!found) throw new Error(`no ${dir}/${file}`);
  return path.join(root, dir, found);
}

function sidecar(dir: string, file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(provenance(dir), `${file}.json`), "utf8"));
}

describe("public/ serves no provenance", () => {
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) =>
    statSync(path.join(root, f)).isFile(),
  );

  it("holds no JSON file", () => {
    expect(files.filter((f) => f.toLowerCase().endsWith(".json"))).toEqual([]);
  });

  it("names no Figma file or image generator inside any file", () => {
    const leaks = files.filter((f) =>
      /figmaFile|dlvnZAbqR9Vbnk3Sg7Eixi|gpt-image|composite_store_banners|render_foil/.test(
        readFileSync(path.join(root, f), "latin1"),
      ),
    );
    expect(leaks).toEqual([]);
  });
});

describe.each([
  ["foil", FOIL],
  ["banners", BANNERS],
] as const)("public/%s", (dir, expected) => {
  it("holds exactly the named rasters", () => {
    expect(rasters(dir)).toEqual([...expected].sort());
  });

  it("serves only rasters, with one sidecar each in the provenance folder", () => {
    expect(readdirSync(path.join(root, dir)).map(plain).sort()).toEqual([...expected].sort());
    expect(readdirSync(provenance(dir)).sort()).toEqual(
      expected.map((f) => `${f}.json`).sort(),
    );
  });

  it.each(expected)("%s has a provenance sidecar", (file) => {
    expect(existsSync(path.join(provenance(dir), `${file}.json`))).toBe(true);
    const meta = sidecar(dir, file);
    expect(typeof meta.prompt).toBe("string");
    expect(typeof meta.createdAt).toBe("string");
  });

  it.each(expected)("%s matches its recorded pixels", async (file) => {
    const meta = sidecar(dir, file);
    if (!Array.isArray(meta.pixels)) return;
    const m = await sharp(served(dir, file)).metadata();
    expect([m.width, m.height]).toEqual(meta.pixels);
  });
});

describe("public/banners specifics", () => {
  it.each(BANNERS)("%s is composited by the store banner script", (file) => {
    expect(sidecar("banners", file).generator).toBe(
      "scripts/composite_store_banners.py",
    );
  });

  it.each(BANNERS)("%s is <= 120000 bytes and the right size", async (file) => {
    const p = served("banners", file);
    expect(statSync(p).size).toBeLessThanOrEqual(120_000);
    const key = file.includes("-1792") ? "-1792" : "-m";
    const m = await sharp(p).metadata();
    expect([m.width, m.height]).toEqual(BANNER_SIZES[key]);
  });
});
