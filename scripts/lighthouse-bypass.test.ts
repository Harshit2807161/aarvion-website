import { afterEach, describe, expect, it } from "vitest";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const script = require("./lighthouse-bypass.cjs") as (b: unknown, c: { url: string }) => Promise<void>;

const ORIGIN = "https://aarvion-website-a-aarvion.vercel.app";
type Seen = { handlers: ((r: Req) => void)[]; closed: boolean; interception: boolean; visited: string[] };
type Req = {
  url: () => string;
  headers: () => Record<string, string>;
  abort: () => Promise<void>;
  continue: (o?: { headers?: Record<string, string> }) => Promise<void>;
};

/** A fake browser: `goto` replays `requests` through the page's request handler. */
function fakeBrowser(requests: string[], cookie: boolean, seen: Seen, log: string[]) {
  return {
    newPage: async () => ({
      setRequestInterception: async (on: boolean) => void (seen.interception = on),
      on: (_e: string, h: (r: Req) => void) => void seen.handlers.push(h),
      goto: async (u: string) => {
        seen.visited.push(u);
        for (const url of requests) {
          seen.handlers[0]!({
            url: () => url,
            headers: () => ({ accept: "*/*" }),
            abort: async () => void log.push(`abort ${new URL(url).host}`),
            continue: async (o) =>
              void log.push(`continue ${new URL(url).host} ${JSON.stringify(o?.headers ?? {})}`),
          });
        }
      },
      cookies: async () => (cookie ? [{ name: "_vercel_jwt" }] : []),
      close: async () => void (seen.closed = true),
    }),
  };
}
const fresh = (): Seen => ({ handlers: [], closed: false, interception: false, visited: [] });

afterEach(() => {
  delete process.env.LHCI_BYPASS_SECRET;
});

describe("scripts/lighthouse-bypass.cjs", () => {
  it("does nothing without the secret (a local run)", async () => {
    const seen = fresh();
    await script(fakeBrowser([], true, seen, []), { url: `${ORIGIN}/cart` });
    expect(seen.visited).toEqual([]);
  });

  it("sends the secret as headers on the first request only, aborts other hosts, and uses no query", async () => {
    process.env.LHCI_BYPASS_SECRET = "s3cret-value";
    const seen = fresh();
    const log: string[] = [];
    await script(
      fakeBrowser([`${ORIGIN}/robots.txt`, "https://fonts.example.com/x", `${ORIGIN}/robots.txt`], true, seen, log),
      { url: `${ORIGIN}/cart?x=1` },
    );
    expect(seen.interception).toBe(true);
    expect(seen.visited).toEqual([`${ORIGIN}/robots.txt`]);
    expect(log).toEqual([
      `continue ${new URL(ORIGIN).host} ${JSON.stringify({
        accept: "*/*",
        "x-vercel-protection-bypass": "s3cret-value",
        "x-vercel-set-bypass-cookie": "true",
      })}`,
      "abort fonts.example.com",
      `continue ${new URL(ORIGIN).host} {}`,
    ]);
    expect(seen.visited[0]).not.toContain("s3cret-value");
    expect(seen.closed).toBe(true);
  });

  it("fails without echoing the URL or the secret when no cookie arrives", async () => {
    process.env.LHCI_BYPASS_SECRET = "s3cret-value";
    const seen = fresh();
    const err = await script(fakeBrowser([`${ORIGIN}/robots.txt`], false, seen, []), { url: `${ORIGIN}/` }).then(
      () => undefined,
      (e: Error) => e,
    );
    expect(err?.message).toBeTruthy();
    expect(err?.message).not.toContain("s3cret-value");
    expect(err?.message).not.toContain("vercel.app");
    expect(seen.closed).toBe(true);
  });
});
