import { describe, expect, it } from "vitest";
import { countChangedLines, DEFAULT_EXCLUDES } from "./pr-size.ts";

describe("countChangedLines", () => {
  it("sums added and deleted lines", () => {
    expect(countChangedLines("10\t5\tsrc/a.ts\n3\t0\tsrc/b.ts\n", [])).toBe(18);
  });

  it("ignores excluded globs", () => {
    const numstat = [
      "500\t0\tpnpm-lock.yaml",
      "900\t10\tdata/products/x.json",
      "0\t0\tpublic/a.webp",
      "30\t0\tpublic/banners/eye-m.webp.json",
      "7\t7\tsrc/img/b.png",
      "40\t2\tpublic/icons/c.svg",
      "600\t0\tdocs/superpowers/plans/p.md",
      "80\t0\tdocs/decisions/0001-x.md",
      "4\t1\tsrc/keep.ts",
    ].join("\n");
    expect(countChangedLines(numstat, DEFAULT_EXCLUDES)).toBe(5);
  });

  it("excludes the font licence texts but not other text files", () => {
    const numstat = "90\t0\tassets/fonts/OFL-Geist.txt\n6\t0\tassets/other.txt";
    expect(countChangedLines(numstat, DEFAULT_EXCLUDES)).toBe(6);
  });

  it("excludes everything under public/", () => {
    expect(
      countChangedLines("30\t0\tpublic/banners/eye-m.webp.json", DEFAULT_EXCLUDES),
    ).toBe(0);
  });

  it("excludes the raster provenance sidecars but not other files under assets/", () => {
    const numstat =
      "30\t0\tassets/banners/provenance/eye-m.webp.json\n4\t0\tassets/banners/store/PROVENANCE.md";
    expect(countChangedLines(numstat, DEFAULT_EXCLUDES)).toBe(4);
  });

  it("counts binary rows as 0", () => {
    expect(countChangedLines("-\t-\tsrc/logo.bin\n2\t2\tsrc/a.ts", [])).toBe(4);
  });

  it("ignores files flagged as generated shadcn", () => {
    const numstat = "300\t0\tsrc/components/ui/button.tsx\n5\t0\tsrc/a.ts";
    const gen = (p: string) => p.includes("components/ui/");
    expect(countChangedLines(numstat, [], gen)).toBe(5);
  });
});
