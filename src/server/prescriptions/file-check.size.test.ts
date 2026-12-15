import type Sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { jpegWithExif } from "../../../tests/helpers/rx-fixtures";

/**
 * Real sharp, except that `oversize.on` makes the WebP encode return one byte more than the read
 * cap, as a noisy, high-detail photo near 3000 × 3000 at q85 can.
 */
const oversize = vi.hoisted(() => ({ on: false, bytes: 0 }));
vi.mock("node:module", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:module")>();
  const createRequire = (url: string) => {
    const req = real.createRequire(url);
    return (id: string) => {
      if (id !== "sharp") return req(id);
      const sharp = req(id) as typeof Sharp;
      const wrapped = (...args: Parameters<typeof Sharp>) => {
        const image = sharp(...args);
        const toBuffer = image.toBuffer.bind(image) as (o: object) => Promise<unknown>;
        image.toBuffer = (async (options: object) => {
          const out = (await toBuffer(options)) as { data: Buffer; info: object };
          return oversize.on ? { ...out, data: Buffer.alloc(oversize.bytes) } : out;
        }) as never;
        return image;
      };
      return Object.assign(wrapped, { concurrency: sharp.concurrency.bind(sharp) });
    };
  };
  return { ...real, createRequire, default: { ...real, createRequire } };
});

import { checkRxFile, RX_MAX_BYTES } from "./file-check";

afterEach(() => (oversize.on = false));

describe("checkRxFile: the stored WebP fits the read cap (KR8 M2)", () => {
  it("refuses an image whose re-encode is larger than RX_MAX_BYTES as too_large", async () => {
    oversize.on = true;
    oversize.bytes = RX_MAX_BYTES + 1;
    expect(await checkRxFile(await jpegWithExif())).toEqual({ ok: false, error: "too_large" });
  });

  it("keeps a re-encode of exactly RX_MAX_BYTES, the most the file route reads", async () => {
    oversize.on = true;
    oversize.bytes = RX_MAX_BYTES;
    const checked = await checkRxFile(await jpegWithExif());
    expect(checked.ok && checked.file.body.length).toBe(RX_MAX_BYTES);
  });

  it("is not a mock everywhere: an ordinary photo still re-encodes", async () => {
    const checked = await checkRxFile(await jpegWithExif());
    expect(checked.ok && checked.file.contentType).toBe("image/webp");
  });
});
