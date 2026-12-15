/**
 * The production smoke: `pnpm smoke:prod https://<host>`. Read-only and anonymous. It sends only
 * GET requests with no cookie, no secret and no form, and prints a check name, a verdict and a
 * short fixed-shape detail per line (a status, a header name, a host), never a body, a header
 * value or a personal datum. Exit 1 on any failure. Run it after every production deploy, then
 * the manual smoke in docs/dev/runbooks/deploy-to-production.md.
 *
 * `http://localhost` is a local run (against `pnpm start`): the https-only expectations are
 * skipped and the line says so.
 *
 * Not covered here, on purpose: the `rxFile` header class (a prescription file needs a session;
 * e2e/headers.spec.ts covers it), the OTP, orders and uploads (the manual smoke), and the
 * "exactly one CSP on admin pages" check against a real Vercel edge (the runbook's preview check).
 */
import { START_PAGES } from "../e2e/helpers/pages.ts";
import { PENDING_ROUTES } from "../src/config/routes.ts";
import {
  buildCsp,
  classify,
  INLINE_MODE,
  securityHeaderRules,
  type RouteClass,
} from "../src/config/security-headers.ts";

export type SmokeResult = { check: string; ok: boolean; detail: string };

type Got = { status: number; headers: Headers; text: string };

const PRODUCT = "/product/sacuwin-100";
/** One probe per route class a cookie-less client can reach (rxFile cannot, see the header). */
const CLASS_PROBES: { cls: Exclude<RouteClass, "rxFile">; path: string }[] = [
  { cls: "store", path: "/" },
  { cls: "api", path: "/api/health" },
  { cls: "admin", path: "/admin" },
  // Only the headers matter: the table applies to a 404 too (pdf.js ships with D16).
  { cls: "adminViewer", path: "/admin-viewer/pdf.html" },
];

const isLocal = (u: URL) => ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
const ok = (check: string, detail = ""): SmokeResult => ({ check, ok: true, detail });
const bad = (check: string, detail: string): SmokeResult => ({ check, ok: false, detail });
const verdict = (check: string, problems: string[], detail = ""): SmokeResult =>
  problems.length ? bad(check, problems.join("; ")) : ok(check, detail);

/** The headers the H1 table gives `path`; the admin CSP is the per-request nonce one src/proxy.ts sends. */
function expectedHeaders(path: string, onVercel: boolean): Record<string, string | RegExp> {
  const out: Record<string, string | RegExp> = {};
  for (const rule of securityHeaderRules({ dev: false, onVercel })) {
    if (!new RegExp(`^${rule.source}$`, "i").test(path)) continue;
    for (const { key, value } of rule.headers) out[key.toLowerCase()] = value;
  }
  if (classify(path) === "admin") {
    const withNonce = buildCsp("admin", {
      dev: false,
      onVercel,
      inlineMode: INLINE_MODE,
      nonce: "NONCE",
    });
    const escaped = withNonce.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out["content-security-policy"] = new RegExp(`^${escaped.replace("NONCE", "[A-Za-z0-9+/=]+")}$`);
  }
  return out;
}

const attr = (tag: string, name: string) =>
  new RegExp(`${name}\\s*=\\s*"([^"]*)"`, "i").exec(tag)?.[1]?.replaceAll("&amp;", "&");
const metaContent = (html: string, property: string) => {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    if (attr(tag, "property") === property) return attr(tag, "content");
  }
  return undefined;
};

/** Each request gets this long (headers and body) before its check fails instead of hanging. */
export const REQUEST_TIMEOUT_MS = 15_000;

/** A failure's reason without anything a response said: the error name and, for a network error, undici's code (ENOTFOUND, ECONNREFUSED, CERT_*). */
function describeFailure(err: unknown): string {
  if (!(err instanceof Error)) return "request failed";
  if (err.name === "TimeoutError" || err.name === "AbortError") return "timed out";
  const code = (err as { cause?: { code?: unknown } }).cause?.code;
  return typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? `${err.name}: ${code}` : err.name;
}

export async function smokeChecks(
  base: URL,
  fetchImpl: typeof fetch,
  { timeoutMs = REQUEST_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<SmokeResult[]> {
  const local = isLocal(base);
  const note = local ? "local run: https-only expectations skipped" : "";
  const cache = new Map<string, Promise<Got | string>>();
  const get = (path: string) => {
    let hit = cache.get(path);
    if (!hit) {
      const signal = AbortSignal.timeout(timeoutMs);
      hit = (async (): Promise<Got | string> => {
        try {
          const res = await fetchImpl(new URL(path, base), {
            method: "GET",
            redirect: "manual",
            signal,
          });
          return { status: res.status, headers: res.headers, text: await res.text() };
        } catch (err) {
          // A body reset or a timeout while reading is this check's failure, never a throw.
          return describeFailure(err);
        }
      })();
      cache.set(path, hit);
    }
    return hit;
  };
  /** Runs a check against one response; a failed request is that check's failure (its error name only). */
  const on = async (check: string, path: string, fn: (g: Got) => SmokeResult | string[]) => {
    const got = await get(path);
    if (typeof got === "string") {
      return bad(check, `${path}: ${got === "timed out" ? `timed out after ${timeoutMs / 1000}s` : `request failed (${got})`}`);
    }
    const r = fn(got);
    return Array.isArray(r) ? verdict(check, r, note) : r;
  };

  const results: SmokeResult[] = [];

  results.push(
    await on("/api/health", "/api/health", (g) => {
      let body: { status?: unknown; db?: unknown } = {};
      try {
        body = JSON.parse(g.text) as typeof body;
      } catch {
        // not JSON: reported below
      }
      const problems: string[] = [];
      if (g.status !== 200) problems.push(`status ${g.status}`);
      if (body.status !== "ok") problems.push(`status field is ${JSON.stringify(body.status)}`);
      // A local run without Mongo reports "skipped"; production must say "ok".
      const dbOk = body.db === "ok" || (local && body.db === "skipped");
      if (!dbOk) problems.push(`db is ${JSON.stringify(body.db)}`);
      return problems;
    }),
  );

  const pages = START_PAGES.filter((p) => !(PENDING_ROUTES as readonly string[]).includes(p));
  for (const page of pages) {
    results.push(
      await on(`page ${page}`, page, (g) => (g.status === 200 ? [] : [`status ${g.status}`])),
    );
  }

  for (const { cls, path } of CLASS_PROBES) {
    results.push(
      await on(`headers ${cls} (${path})`, path, (g) => {
        const problems: string[] = [];
        for (const [key, want] of Object.entries(expectedHeaders(path, !local))) {
          const got = g.headers.get(key);
          const same = typeof want === "string" ? got === want : got !== null && want.test(got);
          // Fetch joins a repeated header with ", ", so a duplicate differs from the table too.
          // Security headers are public; print what was expected and what came (never a cookie).
          if (!same) {
            const wantText = typeof want === "string" ? want : "the per-request nonce policy";
            problems.push(`${key} expected [${wantText}] received [${got ?? "missing"}] (a repeat is joined with ", ")`);
          }
        }
        return problems;
      }),
    );
  }

  results.push(
    await on("/robots.txt", "/robots.txt", (g) => {
      const problems: string[] = [];
      if (g.status !== 200) problems.push(`status ${g.status}`);
      const line = /^sitemap:\s*(\S+)/im.exec(g.text)?.[1];
      // Production robots names the sitemap; any other environment disallows all and names none.
      if (!line && !local) problems.push("no Sitemap line");
      if (line) {
        try {
          if (new URL(line).host !== base.host) problems.push(`Sitemap host is ${new URL(line).host}`);
        } catch {
          problems.push("Sitemap line is not a URL");
        }
      }
      return problems;
    }),
  );

  results.push(
    await on("/sitemap.xml", "/sitemap.xml", (g) => {
      const problems: string[] = [];
      if (g.status !== 200) problems.push(`status ${g.status}`);
      const locs = [...g.text.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]!);
      if (locs.length === 0) problems.push("no <loc> entries");
      const hosts = new Set<string>();
      for (const loc of locs) {
        try {
          hosts.add(new URL(loc).host);
        } catch {
          hosts.add("(not a URL)");
        }
      }
      for (const host of hosts) {
        if (host !== base.host) problems.push(`URL host ${host}`);
      }
      return problems;
    }),
  );

  results.push(
    await on("product metadata", PRODUCT, (g) => {
      const problems: string[] = [];
      if (g.status !== 200) problems.push(`status ${g.status}`);
      const blocks = [
        ...g.text.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi),
      ];
      if (blocks.length !== 1) problems.push(`${blocks.length} ld+json blocks`);
      else {
        try {
          const data = JSON.parse(blocks[0]![1]!) as { "@type"?: unknown };
          if (data["@type"] !== "Product") problems.push("ld+json is not a Product");
        } catch {
          problems.push("ld+json is not JSON");
        }
      }
      const image = metaContent(g.text, "og:image");
      try {
        const url = new URL(image ?? "");
        if (url.host !== base.host) problems.push(`og:image host is ${url.host}`);
        if (!local && url.protocol !== "https:") problems.push("og:image is not https");
      } catch {
        problems.push("og:image missing or not absolute");
      }
      if (!metaContent(g.text, "og:title")) problems.push("og:title missing");
      return problems;
    }),
  );

  results.push(
    // A local build allows mocks, so the outbox answers 200 there; production must say 404.
    await on("/dev/outbox", "/dev/outbox", (g) =>
      g.status === 404 || (local && g.status === 200) ? [] : [`status ${g.status}`],
    ),
  );
  for (const path of ["/api/admin/me", "/api/auth/me"]) {
    results.push(
      await on(`${path} is 401`, path, (g) => (g.status === 401 ? [] : [`status ${g.status}`])),
    );
  }

  const leaking: string[] = [];
  let answered = 0;
  for (const [path, entry] of cache) {
    const got = await entry;
    if (typeof got === "string") continue;
    answered += 1;
    if (got.headers.has("x-powered-by")) leaking.push(`sent on ${path}`);
  }
  // Nothing answered means nothing was checked: not a pass.
  results.push(verdict("no x-powered-by", answered ? leaking : ["no response to check"]));

  return results;
}

async function main(argv: string[]): Promise<number> {
  const arg = argv[0];
  let base: URL;
  try {
    base = new URL(arg ?? "");
    if (!/^https?:$/.test(base.protocol) || (base.protocol === "http:" && !isLocal(base))) {
      throw new Error("scheme");
    }
  } catch {
    console.error("usage: pnpm smoke:prod https://<host>  (or http://localhost:<port> for a local run)");
    return 2;
  }
  console.log(`smoke: ${base.origin}${isLocal(base) ? " (local run: https-only expectations skipped)" : ""}`);
  const results = await smokeChecks(base, fetch);
  for (const r of results) {
    console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.check}${r.detail ? `  (${r.detail})` : ""}`);
  }
  const failures = results.filter((r) => !r.ok).length;
  console.log(failures ? `${failures} of ${results.length} checks failed` : `all ${results.length} checks passed`);
  return failures ? 1 : 0;
}

// Run only as the entry point (`tsx scripts/prod-smoke.ts`), never when the test imports it.
if (typeof require !== "undefined" && require.main === module) {
  const argv = process.argv.slice(2);
  void main(argv[0] === "--" ? argv.slice(1) : argv).then((code) => {
    process.exitCode = code;
  });
}
