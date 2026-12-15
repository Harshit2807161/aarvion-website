import { describe, expect, it } from "vitest";
import { jpegWithExif } from "../../../tests/helpers/rx-fixtures";
import { runImageJob } from "../images/queue";
import { checkRxFile } from "./file-check";

/** Holds the per-process image queue full: one running job and four waiting. */
function fillQueue() {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const jobs = Array.from({ length: 5 }, () => runImageJob(() => gate));
  return async () => {
    release();
    await Promise.all(jobs);
  };
}

describe("checkRxFile with the image queue full", () => {
  it("answers the existing retryable busy code for an image, and works again once it drains", async () => {
    const bytes = await jpegWithExif(1200, 1600);
    const drain = fillQueue();
    expect(await checkRxFile(bytes)).toEqual({ ok: false, error: "busy" });
    await drain();
    expect((await checkRxFile(bytes)).ok).toBe(true);
  });
});
