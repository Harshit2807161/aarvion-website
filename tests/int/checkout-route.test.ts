import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as CHECKOUT } from "@/app/api/checkout/route";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION } from "@/server/auth/users";
import { CARTS_COLLECTION } from "@/server/cart/carts";
import { CATEGORIES_COLLECTION, PRODUCTS_COLLECTION } from "@/server/catalogue/collections";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import { limitOrders } from "@/server/orders/http";
import { ORDERS_COLLECTION } from "@/server/orders/orders";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import { createFakePayments, FAKE_GATEWAY_COLLECTION } from "@/server/providers/fake-payments";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { requireUser } from "@/server/auth/guards";
import { getReq } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedShopper, type Shopper } from "../helpers/orders";

/** `GET /api/checkout` and the shared order-route edges (`limitOrders`). */
const AUDIT = "audit_logs";
let clock: ReturnType<typeof installClock>;
let s: Shopper;
let cookie: string;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test reads arbitrary response JSON
const body = async (res: Response) => (await res.json()) as Record<string, any>;

beforeAll(async () => {
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  delete process.env.ONLINE_PAYMENTS_PREVIEW;
  resetEnvForTests();
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  delete process.env.ONLINE_PAYMENTS_PREVIEW;
  resetEnvForTests();
  resetDepsForTests();
  clock = installClock("2026-11-27T06:00:00Z");
  setDepsForTests({ payments: createFakePayments() });
  (["log", "info", "warn", "error"] as const).forEach((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );
  await clearCollections(
    ...[PRODUCTS_COLLECTION, CATEGORIES_COLLECTION, CARTS_COLLECTION, ORDERS_COLLECTION],
    ...[PRESCRIPTIONS_COLLECTION, USERS_COLLECTION, SESSIONS_COLLECTION, RATE_LIMITS_COLLECTION],
    ...[AUDIT, FAKE_GATEWAY_COLLECTION],
  );
  s = await seedShopper();
  cookie = s.cookie;
});

describe("GET /api/checkout", () => {
  it("answers 401 without a session", async () => {
    const res = await CHECKOUT(getReq("/api/checkout"));
    expect(res.status).toBe(401);
    expect(await body(res)).toEqual({ error: "unauthenticated" });
  });

  it("answers the checkout model, uncached, with the sliding cookie", async () => {
    clock.advance(2 * 60_000); // past the one-minute touch interval, so the session slides
    const res = await CHECKOUT(getReq("/api/checkout", { cookie }));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("set-cookie")).toMatch(/^__Host-aarv_sid=/);
    const view = await body(res);
    expect(view).toMatchObject({
      cartRev: 1,
      cart: { totals: { payablePaise: 170800 } },
      addresses: [{ id: s.addressId }],
      rx: { needed: true, saved: [{ id: s.rx._id.toHexString(), usable: true }] },
      payment: { onlineEnabled: false, cod: { allowed: true } },
      keyId: null,
    });
    expect(view.addresses).toHaveLength(1);
  });

  it("offers the gateway key while online payments are on", async () => {
    process.env.ONLINE_PAYMENTS_PREVIEW = "1";
    resetEnvForTests();
    const view = await body(await CHECKOUT(getReq("/api/checkout", { cookie })));
    expect(view).toMatchObject({ payment: { onlineEnabled: true }, keyId: "fake" });
  });
});

describe("limitOrders", () => {
  it("keeps the mutate bucket (60 an hour) apart from the placement bucket (20 an hour)", async () => {
    const auth = await requireUser(getReq("/", { cookie }));
    for (let n = 0; n < 20; n++) await limitOrders(auth, "place", clock.now());
    await expect(limitOrders(auth, "place", clock.now())).rejects.toMatchObject({ status: 429 });
    for (let n = 0; n < 60; n++) await limitOrders(auth, "mutate", clock.now());
    await expect(limitOrders(auth, "mutate", clock.now())).rejects.toMatchObject({
      status: 429,
      code: "rate_limited",
      retryAfterSec: 3600,
    });
    const keys = await (await getDb()).collection(RATE_LIMITS_COLLECTION).find().toArray();
    const id = s.user._id.toHexString();
    expect(keys.map((k) => k._id).sort()).toEqual([`orders-place:user:${id}`, `orders:user:${id}`]);
  });
});
