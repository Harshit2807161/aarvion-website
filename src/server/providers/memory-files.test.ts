import { describe, expect, it } from "vitest";
import { assertListLimit, assertListPrefix } from "./file-keys.ts";
import { createFileStore } from "./file-store.ts";
import { createMemoryFiles } from "./memory-files.ts";

const T0 = new Date("2026-12-01T10:00:00.000Z");

describe("assertListPrefix and assertListLimit", () => {
  it.each(["rx/", "rx-staging/"])("accepts %s", (p) => {
    expect(() => assertListPrefix(p)).not.toThrow();
  });
  it.each(["../", "rx", "", "rx-staging", "rx/u1/", "/rx/", "RX/", "rx-stagin/"])(
    "refuses %j",
    (p) => {
      expect(() => assertListPrefix(p)).toThrow(/unsupported list prefix/);
    },
  );
  it.each([1, 500, 1000])("accepts a limit of %d", (n) => {
    expect(() => assertListLimit(n)).not.toThrow();
  });
  it.each([0, -1, 1001, 1.5, Number.NaN])("refuses a limit of %d", (n) => {
    expect(() => assertListLimit(n)).toThrow(/list limit/);
  });
});

describe("memory file store: list", () => {
  async function seeded(now = () => T0) {
    const files = createMemoryFiles({ now });
    // Put out of order: list sorts by key.
    await files.put("rx-staging/u1/b", new Uint8Array([2]), "application/octet-stream");
    await files.put("rx/u1/x.webp", new Uint8Array([3]), "image/webp");
    await files.put("rx-staging/u1/a", new Uint8Array([1]), "application/octet-stream");
    return files;
  }

  it("pages through one prefix in key order until a null cursor", async () => {
    const files = await seeded();
    const p1 = await files.list("rx-staging/", { cursor: null, limit: 1 });
    expect(p1.items.map((i) => i.key)).toEqual(["rx-staging/u1/a"]);
    expect(p1.cursor).not.toBeNull();
    const p2 = await files.list("rx-staging/", { cursor: p1.cursor, limit: 1 });
    expect(p2.items.map((i) => i.key)).toEqual(["rx-staging/u1/b"]);
    expect(p2.cursor).not.toBeNull();
    const p3 = await files.list("rx-staging/", { cursor: p2.cursor, limit: 1 });
    expect(p3).toEqual({ items: [], cursor: null });
  });

  it("never returns another prefix's keys, and ends with a short page", async () => {
    const files = await seeded();
    expect(await files.list("rx/", { cursor: null, limit: 1000 })).toEqual({
      items: [{ key: "rx/u1/x.webp", uploadedAt: T0 }],
      cursor: null,
    });
  });

  it("reports the injected clock's time at put as uploadedAt, and forgets deleted keys", async () => {
    let t = T0.getTime();
    const files = createMemoryFiles({ now: () => new Date(t) });
    await files.put("rx-staging/u1/a", new Uint8Array([1]), "application/octet-stream");
    t += 60_000;
    await files.put("rx-staging/u1/b", new Uint8Array([1]), "application/octet-stream");
    await files.delete("rx-staging/u1/a");
    const { items } = await files.list("rx-staging/", { cursor: null, limit: 10 });
    expect(items).toEqual([
      { key: "rx-staging/u1/b", uploadedAt: new Date(T0.getTime() + 60_000) },
    ]);
  });

  it("refuses a prefix other than rx/ or rx-staging/, and a limit out of range", async () => {
    const files = await seeded();
    for (const p of ["../", "rx", ""]) {
      await expect(files.list(p as "rx/", { cursor: null, limit: 1 })).rejects.toThrow(
        /unsupported list prefix/,
      );
    }
    await expect(files.list("rx/", { cursor: null, limit: 0 })).rejects.toThrow(/list limit/);
    await expect(files.list("rx/", { cursor: null, limit: 1001 })).rejects.toThrow(/list limit/);
  });

  it("is reached through the lazily resolved store", async () => {
    const files = createFileStore({ FILE_STORE: "memory" } as never);
    await files.put("rx/u1/x.webp", new Uint8Array([3]), "image/webp");
    const { items, cursor } = await files.list("rx/", { cursor: null, limit: 10 });
    expect(items.map((i) => i.key)).toEqual(["rx/u1/x.webp"]);
    expect(items[0]!.uploadedAt).toBeInstanceOf(Date);
    expect(cursor).toBeNull();
  });
});
