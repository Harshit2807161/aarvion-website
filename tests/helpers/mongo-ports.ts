import { createHash } from "node:crypto";

/** First port of the shared range. CI runs on its own runner, so it keeps this base. */
export const PORT_RANGE_START = 27_100;
/** Slots end here, so a base plus its footprint never passes it. */
export const PORT_RANGE_END = 60_000;
export const PORTS_PER_WORKER = 10;
/** A retry moves a worker's block this far, so it clears every worker's first block. */
export const RETRY_SHIFT = 200;
export const MAX_RETRIES = 3;
const MAX_WORKERS = 20;
/** Every port one run can touch: 20 workers' first blocks, then 3 retries shifted by 200. */
export const FOOTPRINT = MAX_WORKERS * PORTS_PER_WORKER + MAX_RETRIES * RETRY_SHIFT;

/**
 * Port base for one int run. `INT_MONGO_PORT_BASE` wins; under `CI` the base stays 27100 (own
 * runner, nothing to collide with); otherwise a hash of the repo root picks one of several
 * non-overlapping slots, so worktrees running `pnpm test:int` together use different ports.
 */
export function intPortBase(
  cwd: string = process.cwd(),
  env: Record<string, string | undefined> = process.env,
): number {
  const override = env.INT_MONGO_PORT_BASE;
  if (override !== undefined && override !== "") {
    const n = Number(override);
    if (!Number.isInteger(n) || n < 1024 || n + FOOTPRINT > 65_535) {
      throw new Error(`INT_MONGO_PORT_BASE must be an integer from 1024 to ${65_535 - FOOTPRINT}`);
    }
    return n;
  }
  if (env.CI) return PORT_RANGE_START;
  const slots = Math.floor((PORT_RANGE_END - PORT_RANGE_START) / FOOTPRINT);
  const slot = createHash("sha256").update(cwd).digest().readUInt32BE(0) % slots;
  return PORT_RANGE_START + slot * FOOTPRINT;
}
