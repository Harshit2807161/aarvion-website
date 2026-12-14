import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/account/privacy/delete-request/route";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION } from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all";
import { resetDepsForTests } from "@/server/deps";
import { PRIVACY_REQUESTS_COLLECTION, openDeleteRequest } from "@/server/privacy/requests";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { getReq, jsonReq } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { signedIn } from "../helpers/session";

const AUDIT = "audit_logs";
const PATH = "/api/account/privacy/delete-request";
let clock: ReturnType<typeof installClock>;

beforeAll(async () => {
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  resetDepsForTests();
  clock = installClock("2026-12-01T20:00:00Z");
  vi.spyOn(console, "error").mockImplementation(() => {});
  await clearCollections(
    USERS_COLLECTION,
    SESSIONS_COLLECTION,
    RATE_LIMITS_COLLECTION,
    PRIVACY_REQUESTS_COLLECTION,
    AUDIT,
  );
});

const db = async () => getDb();
const post = (cookie?: string) => POST(jsonReq("POST", PATH, undefined, { cookie }));
const get = (cookie?: string) => GET(getReq(PATH, { cookie }));
const auditRows = async (action: string) =>
  (await db()).collection(AUDIT).find({ action }).toArray();
const count = async (name: string, filter: object = {}) =>
  (await db()).collection(name).countDocuments(filter);

describe("deletion requests", () => {
  it("opens once: a second POST returns the same id, the 4th in 24 h is 429", async () => {
    const { cookie, user } = await signedIn();
    const first = await post(cookie);
    expect(first.status).toBe(201);
    expect(first.headers.get("Cache-Control")).toBe("no-store");
    const body = await first.json();
    expect(body).toEqual({ id: expect.stringMatching(/^[0-9a-f]{24}$/), status: "open" });

    const second = await post(cookie);
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual(body);
    expect((await post(cookie)).status).toBe(200);

    const fourth = await post(cookie);
    expect(fourth.status).toBe(429);
    expect(fourth.headers.get("Retry-After")).not.toBeNull();
    expect(await count(PRIVACY_REQUESTS_COLLECTION, { userId: user._id })).toBe(1);
    const audit = await auditRows("privacy.request");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ target: { type: "user", id: user._id.toHexString() } });
    expect(audit[0]?.meta).toBeUndefined();
  });

  it("GET answers the latest request, or null", async () => {
    const { cookie } = await signedIn();
    expect(await (await get(cookie)).json()).toEqual({ request: null });
    const { id } = await (await post(cookie)).json();
    const res = await get(cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({
      request: {
        id,
        status: "open",
        reason: null,
        createdAt: "2026-12-01T20:00:00.000Z",
        closedAt: null,
      },
    });
  });

  it("needs a signed-in user and the same origin", async () => {
    expect((await post()).status).toBe(401);
    expect((await get()).status).toBe(401);
    const { cookie } = await signedIn();
    const cross = await POST(
      jsonReq("POST", PATH, undefined, { cookie, origin: "https://evil.example" }),
    );
    expect(cross.status).toBe(403);
  });

  it("a race of two opens leaves one open request", async () => {
    const { user } = await signedIn();
    const results = await Promise.all(
      Array.from({ length: 6 }, () => openDeleteRequest(user._id, clock.now())),
    );
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(await auditRows("privacy.request")).toHaveLength(1);
  });
});
