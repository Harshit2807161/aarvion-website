/**
 * One image job at a time per process (Phase H, H12). Every sharp decode and re-encode (the
 * prescription image check and the staff product photo) runs through `runImageJob`, so two
 * uploads never decode two large images at once on a small serverless instance. A job waits its
 * turn in arrival order; at most `IMAGE_MAX_WAITING` may wait behind the running one, and the next
 * is refused with `ImageBusyError` at once (retryable: callers map it to the existing 503 `busy`).
 *
 * Contract (H12 review, accepted risk): every job must be time-bounded by its caller. The queue
 * has no deadline of its own: callers bound a decode at 5 s, and a job that never settles (a hung
 * native call) would hold this instance's queue until the instance is recycled.
 *
 * This file must not import sharp (see the loader comment in `prescriptions/file-check.ts`); the
 * files that load sharp set `sharp.concurrency(1)` there.
 */
export const IMAGE_MAX_WAITING = 4;

export class ImageBusyError extends Error {
  constructor() {
    super("image queue full");
    this.name = "ImageBusyError";
  }
}

let running = false;
const waiting: Array<() => void> = [];

function next() {
  const start = waiting.shift();
  if (start) start();
  else running = false;
}

/** Runs `fn` when it is its turn; rejects with `ImageBusyError` (without running it) if the queue is full. */
export async function runImageJob<T>(fn: () => Promise<T>): Promise<T> {
  if (running) {
    if (waiting.length >= IMAGE_MAX_WAITING) throw new ImageBusyError();
    // The slot is handed over by next(), so `running` stays true between jobs.
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else {
    running = true;
  }
  try {
    return await fn();
  } finally {
    next();
  }
}
