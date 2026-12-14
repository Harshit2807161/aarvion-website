import { mkdtempSync, existsSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORIGIN = "https://aarvion-website-a-aarvion.vercel.app";
type Req = {
  url: () => string;
  headers: () => Record<string, string>;
  abort: () => Promise<void>;
  continue: (o?: { headers?: Record<string, string> }) => Promise<void>;
};
type Seen = { handler?: (r: Req) => void; closed: boolean; interception: boolean; visited: string[] };

/** A fake browser: `goto` replays `requests` through the page's request handler. */
function fakeBrowser(requests: string[], cookie: boolean, seen: Seen, log: string[]) {
  return {
    newPage: async () => ({
      setRequestInterception: async (on: boolean) => void (seen.interception = on),
      on: (_e: string, h: (r: Req) => void) => void (seen.handler = h),
      goto: async (u: string) => {
        seen.visited.push(u);
        for (const url of requests) {
          seen.handler!({
            url: () => url,
            headers: () => ({ accept: "*/*" }),
            abort: async () => void log.push(`abort ${new URL(url).host}`),
            continue: async (o) => void log.push(`continue ${new URL(url).host} ${JSON.stringify(o?.headers ?? {})}`),
          });
        }
      },
      cookies: async () => (cookie ? [{ name: "_vercel_jwt" }] : []),
      close: async () => void (seen.closed = true),
    }),
  };
}
const fresh = (): Seen => ({ closed: false, interception: false, visited: [] });

let dir: string;
let file: string;
type Script = (b: unknown, c: { url: string }) => Promise<void>;
// A fresh module per test: the script remembers (module state) that it already has the cookie.
const load = async (): Promise<Script> => {
  vi.resetModules();
  return (await import("./lighthouse-bypass.cjs")).default as Script;
};

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "lhci-"));
  file = path.join(dir, "bypass");
  writeFileSync(file, "s3cret-value\n", { mode: 0o600 });
});
afterEach(() => {
  delete process.env.LHCI_BYPASS_SECRET_FILE;
});

describe("scripts/lighthouse-bypass.cjs", () => {
  it("does nothing without a secret file (a local run)", async () => {
    const script = await load();
    const seen = fresh();
    await script(fakeBrowser([], true, seen, []), { url: `${ORIGIN}/cart` });
    expect(seen.visited).toEqual([]);
  });

  it("reads the file once and deletes it before any request is made", async () => {
    process.env.LHCI_BYPASS_SECRET_FILE = file;
    expect((statSync(file).mode & 0o777).toString(8)).toBe("600");
    const script = await load();
    const seen = fresh();
    const gone: boolean[] = [];
    const browser = fakeBrowser([`${ORIGIN}/robots.txt`], true, seen, []);
    const page = await browser.newPage();
    await script({ newPage: async () => ({ ...page, goto: async (u: string) => { gone.push(!existsSync(file)); return page.goto(u); } }) }, { url: `${ORIGIN}/` });
    expect(gone).toEqual([true]);
    expect(existsSync(file)).toBe(false);
  });

  it("sends the secret as headers on the first request only, aborts other hosts, and uses no query", async () => {
    process.env.LHCI_BYPASS_SECRET_FILE = file;
    const script = await load();
    const seen = fresh();
    const log: string[] = [];
    const host = new URL(ORIGIN).host;
    await script(
      fakeBrowser([`${ORIGIN}/robots.txt`, "https://fonts.example.com/x", `${ORIGIN}/robots.txt`], true, seen, log),
      { url: `${ORIGIN}/cart?x=1` },
    );
    expect(seen.interception).toBe(true);
    expect(seen.visited).toEqual([`${ORIGIN}/robots.txt`]);
    expect(log).toEqual([
      `continue ${host} ${JSON.stringify({ accept: "*/*", "x-vercel-protection-bypass": "s3cret-value", "x-vercel-set-bypass-cookie": "true" })}`,
      "abort fonts.example.com",
      `continue ${host} {}`,
    ]);
    expect(seen.visited[0]).not.toContain("s3cret-value");
    expect(seen.closed).toBe(true);
  });

  it("fetches the cookie once: later URLs (same browser) make no request", async () => {
    process.env.LHCI_BYPASS_SECRET_FILE = file;
    const script = await load();
    const seen = fresh();
    const browser = fakeBrowser([`${ORIGIN}/robots.txt`], true, seen, []);
    await script(browser, { url: `${ORIGIN}/` });
    await script(browser, { url: `${ORIGIN}/cart` });
    expect(seen.visited).toHaveLength(1);
  });

  it("fails without echoing the URL or the secret when no cookie arrives", async () => {
    process.env.LHCI_BYPASS_SECRET_FILE = file;
    const script = await load();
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
