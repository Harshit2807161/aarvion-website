import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { getRegisteredCollections, getRegisteredIndexes } from "../db/indexes.ts";
import "../db/register-all.ts";
import {
  ACCOUNT_AUDIT_ACTIONS,
  AUDIT_TTL_SEC,
  BACKUP_NOTICE,
  BACKUP_RETENTION_DAYS,
  CART_TTL_SEC,
  ENQUIRY_RETENTION_DAYS,
  ENQUIRY_TTL_MS,
  PERSONAL_DATA,
  PRIVACY_REQUEST_TTL_SEC,
  RX_PENDING_RETENTION_MS,
  RX_RETENTION_MS,
} from "./inventory.ts";
import { RX_UNUSED_MS } from "../prescriptions/validity.ts";

/** In use but never registered (a one-document fence the staff code upserts); not personal. */
const UNREGISTERED = ["staff_fence"]; // also listed by the scan below via its constant

const entry = (collection: string) => PERSONAL_DATA.find((e) => e.collection === collection)!;
const ttlSeconds = (collection: string, index: string) =>
  getRegisteredIndexes(collection).find((i) => i.name === index)?.expireAfterSeconds;

describe("PERSONAL_DATA", () => {
  it("lists every registered collection exactly once", () => {
    const names = PERSONAL_DATA.map((e) => e.collection);
    expect(new Set(names).size).toBe(names.length);
    for (const registered of getRegisteredCollections()) {
      expect(
        names.filter((n) => n === registered),
        registered,
      ).toHaveLength(1);
    }
  });

  it("finds collection names in every form the scan must catch (H16 m4)", () => {
    const src = [
      'export const A_COLLECTION = "alpha";',
      "const B_COLLECTION: string = 'beta';",
      "export const C_COLLECTION = `gamma`;",
      'db.collection("delta").find({});',
      "db.collection<Doc>('epsilon');",
      "(await getDb()).collection(`zeta`)",
      "db.collection(name);",
    ].join("\n");
    expect([...collectionNames(src)].sort()).toEqual(
      ["alpha", "beta", "delta", "epsilon", "gamma", "zeta"].sort(),
    );
  });

  it("also lists every collection the server names, by constant or by literal, registered or not", () => {
    const serverDir = resolve(fileURLToPath(import.meta.url), "../..");
    const named = new Set<string>();
    for (const f of globSync("**/*.ts", { cwd: serverDir })) {
      if (/\.test\.ts$/.test(f)) continue;
      for (const n of collectionNames(readFileSync(resolve(serverDir, f), "utf8"))) named.add(n);
    }
    expect(named.size).toBeGreaterThan(15);
    expect(named.has("audit_logs"), "audit.ts names it as a literal").toBe(true);
    const listed = new Set(PERSONAL_DATA.map((e) => e.collection));
    expect([...named].filter((n) => !listed.has(n))).toEqual([]);
  });

  it("marks the dev-only collections, and nothing else, as devOnly", () => {
    expect(PERSONAL_DATA.filter((e) => e.devOnly).map((e) => e.collection)).toEqual(["dev_outbox"]);
    expect(entry("dev_outbox").personal).toBe(true);
  });

  it("names only collections that are registered, apart from the listed exceptions", () => {
    const registered = new Set(getRegisteredCollections());
    for (const e of PERSONAL_DATA) {
      if (UNREGISTERED.includes(e.collection)) continue;
      expect(registered.has(e.collection), e.collection).toBe(true);
    }
  });

  it("classifies the collections the erase and the privacy page talk about", () => {
    for (const name of [
      "privacy_requests",
      "rx_staging",
      "otp_challenges",
      "rate_limits",
      "dev_outbox",
      "notifications",
      "webhook_events",
      "audit_logs",
      "carts",
      "sessions",
      "counters",
    ]) {
      expect(entry(name), name).toBeDefined();
    }
  });

  it("points every ttl entry at a registered index with the same expireAfterSeconds", () => {
    const ttl = PERSONAL_DATA.filter((e) => e.retention.kind === "ttl");
    expect(ttl.length).toBeGreaterThan(0);
    for (const e of ttl) {
      if (e.retention.kind !== "ttl") continue;
      expect(ttlSeconds(e.collection, e.retention.index), e.collection).toBe(e.retention.seconds);
      const { shorter } = e.retention;
      if (shorter) expect(ttlSeconds(e.collection, shorter.index)).toBe(shorter.seconds);
    }
  });

  it("pins the backup retention, which the policy states (owner's lawyer to confirm)", () => {
    expect(BACKUP_RETENTION_DAYS).toBe(7);
    expect(BACKUP_NOTICE).toContain("kept for 7 days");
  });

  it("pins the Business retention periods", () => {
    expect(entry("audit_logs").retention).toEqual({
      kind: "ttl",
      index: "at_ttl",
      seconds: 252_460_800,
      shorter: { index: "at_ttl_account_180d", seconds: 15_552_000 },
    });
    expect(entry("carts").retention).toEqual({
      kind: "ttl",
      index: "updatedAt_ttl",
      seconds: 15_552_000,
    });
    expect(entry("privacy_requests").retention).toEqual({
      kind: "ttl",
      index: "closedAt_ttl_180d",
      seconds: 15_552_000,
    });
    expect(entry("prescriptions").retention).toEqual({
      kind: "job",
      job: "prescriptions",
      ms: 15_552_000_000,
    });
    expect([AUDIT_TTL_SEC, CART_TTL_SEC, PRIVACY_REQUEST_TTL_SEC, RX_RETENTION_MS]).toEqual([
      252_460_800, 15_552_000, 15_552_000, 15_552_000_000,
    ]);
  });

  it("keeps the account, the orders and the catalogue, with a reason", () => {
    expect(entry("users").retention).toEqual({ kind: "kept", why: "account" });
    expect(entry("orders").retention).toEqual({ kind: "kept", why: "legal_record" });
    expect(entry("products").retention).toEqual({ kind: "kept", why: "not_personal" });
  });

  it("tells the customer an approved prescription still valid is kept until it expires (H16 m3)", () => {
    // kept.ts keeps an approved Rx until validUntil has passed, whatever its age.
    expect(entry("prescriptions").notice).toMatch(/approved.*valid.*kept until/i);
  });

  it("deletes an unreviewed prescription only after new orders have refused it for a day", () => {
    expect(RX_PENDING_RETENTION_MS - RX_UNUSED_MS).toBe(86_400_000);
    expect(entry("prescriptions").notice).toContain("or a day later if we have not reviewed it");
  });

  it("states the enquiry retention the constant sets", () => {
    expect(entry("enquiries").notice).toContain(`${ENQUIRY_RETENTION_DAYS} days`);
    expect(ENQUIRY_TTL_MS).toBe(ENQUIRY_RETENTION_DAYS * 86_400_000);
  });

  it("gives every personal entry a plain notice", () => {
    for (const e of PERSONAL_DATA.filter((x) => x.personal)) {
      expect(e.notice.trim().length, e.collection).toBeGreaterThan(20);
    }
  });

  it("keeps personal data at most 180 days unless it is the account or a legal record", () => {
    const longer = PERSONAL_DATA.filter((e) => {
      if (!e.personal) return false;
      const r = e.retention;
      if (r.kind === "kept") return true;
      return (r.kind === "job" ? r.ms / 1000 : r.seconds) > 15_552_000;
    });
    expect(longer.map((e) => e.collection)).toEqual(["users", "orders", "audit_logs"]);
  });

  it("expires only sign-in, account and data-download audit rows early, never a sale or Rx row", () => {
    const index = getRegisteredIndexes("audit_logs").find((i) => i.name === "at_ttl_account_180d");
    expect(index?.partialFilterExpression).toEqual({ action: { $in: [...ACCOUNT_AUDIT_ACTIONS] } });
    expect(
      ACCOUNT_AUDIT_ACTIONS.filter((a) => !/^(auth|account)\.|^privacy\.export$/.test(a)),
    ).toEqual([]);
  });
});

describe("indexes this task adds", () => {
  it("registers the TTLs under new names and the rx_staging userId index", () => {
    expect(ttlSeconds("audit_logs", "at_ttl")).toBe(252_460_800);
    expect(ttlSeconds("carts", "updatedAt_ttl")).toBe(15_552_000);
    expect(getRegisteredIndexes("rx_staging").map((i) => i.name)).toContain("userId_1");
  });
});

/**
 * Collection names in a source file: a `*_COLLECTION` constant (typed or not; any quote) and a
 * string-literal `.collection(...)` argument (with or without a type argument).
 */
function collectionNames(src: string): Set<string> {
  const names = new Set<string>();
  const constant = /_COLLECTION\s*(?::[^=]+)?=\s*["'`](\w+)["'`]/g;
  const literal = /\.collection\s*(?:<[^>]*>)?\(\s*["'`](\w+)["'`]/g;
  for (const re of [constant, literal]) for (const m of src.matchAll(re)) names.add(m[1]!);
  return names;
}
