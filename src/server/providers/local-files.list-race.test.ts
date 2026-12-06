import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `list` reads the directory, then stats each body for its mtime. A file deleted between the two
 * (a finish's cleanup, an overlapping sweep) must drop out of the page, not fail the listing.
 */
const gone = vi.hoisted(() => ({ names: new Set<string>() }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    stat: vi.fn(async (p: Parameters<typeof real.stat>[0]) => {
      if (gone.names.has(path.basename(String(p)))) {
        throw Object.assign(new Error("gone"), { code: "ENOENT" });
      }
      return real.stat(p);
    }),
  };
});

const { createLocalFiles } = await import("./local-files.ts");

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "aarv-files-race-"));
  gone.names.clear();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("local file store: list while files are deleted", () => {
  it("drops a file deleted between the directory walk and its stat", async () => {
    const files = createLocalFiles(dir);
    for (const k of ["a", "b", "c"]) {
      await files.put(`rx-staging/u1/${k}`, new Uint8Array([1]), "application/octet-stream");
    }
    gone.names.add("b");
    const page = await files.list("rx-staging/", { cursor: null, limit: 3 });
    expect(page.items.map((i) => i.key)).toEqual(["rx-staging/u1/a", "rx-staging/u1/c"]);
    // The cursor still comes from the walk, so the next page starts after "c", not at "b".
    expect(page.cursor).toBe("rx-staging/u1/c");
  });

  it("still fails on any other stat error", async () => {
    const files = createLocalFiles(dir);
    await files.put("rx/u1/x.webp", new Uint8Array([1]), "image/webp");
    const { stat } = await import("node:fs/promises");
    vi.mocked(stat).mockRejectedValueOnce(Object.assign(new Error("io"), { code: "EIO" }));
    await expect(files.list("rx/", { cursor: null, limit: 10 })).rejects.toThrow("io");
  });
});
