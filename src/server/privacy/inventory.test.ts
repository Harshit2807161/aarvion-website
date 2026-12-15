import { describe, expect, it } from "vitest";
import { getRegisteredCollections, getRegisteredIndexes } from "../db/indexes.ts";
import "../db/register-all.ts";
import {
  AUDIT_TTL_SEC,
  CART_TTL_SEC,
  PERSONAL_DATA,
  PRIVACY_REQUEST_TTL_SEC,
  RETENTION_NOTICE_APPROVED,
  RX_RETENTION_MS,
} from "./inventory.ts";

/** In use but never registered (a one-document fence the staff code upserts); not personal. */
const UNREGISTERED = ["staff_fence"];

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
    }
  });

  it("pins the Business retention periods", () => {
    expect(entry("audit_logs").retention).toEqual({
      kind: "ttl",
      index: "at_ttl",
      seconds: 252_460_800,
    });
    expect(entry("carts").retention).toEqual({
      kind: "ttl",
      index: "updatedAt_ttl",
      seconds: 15_552_000,
    });
    expect(entry("privacy_requests").retention).toEqual({
      kind: "ttl",
      index: "closedAt_ttl",
      seconds: 94_672_800,
    });
    expect(entry("prescriptions").retention).toEqual({
      kind: "job",
      job: "prescriptions",
      ms: 63_115_200_000,
    });
    expect([AUDIT_TTL_SEC, CART_TTL_SEC, PRIVACY_REQUEST_TTL_SEC, RX_RETENTION_MS]).toEqual([
      252_460_800, 15_552_000, 94_672_800, 63_115_200_000,
    ]);
  });

  it("keeps the account, the orders and the catalogue, with a reason", () => {
    expect(entry("users").retention).toEqual({ kind: "kept", why: "account" });
    expect(entry("orders").retention).toEqual({ kind: "kept", why: "legal_record" });
    expect(entry("products").retention).toEqual({ kind: "kept", why: "not_personal" });
  });

  it("gives every personal entry a plain notice", () => {
    for (const e of PERSONAL_DATA.filter((x) => x.personal)) {
      expect(e.notice.trim().length, e.collection).toBeGreaterThan(20);
    }
  });

  it("stays unapproved until the owner confirms the periods (gate G8)", () => {
    expect(RETENTION_NOTICE_APPROVED).toBe(false);
  });
});

describe("indexes this task adds", () => {
  it("registers the TTLs under new names and the rx_staging userId index", () => {
    expect(ttlSeconds("audit_logs", "at_ttl")).toBe(252_460_800);
    expect(ttlSeconds("carts", "updatedAt_ttl")).toBe(15_552_000);
    expect(getRegisteredIndexes("rx_staging").map((i) => i.name)).toContain("userId_1");
  });
});
