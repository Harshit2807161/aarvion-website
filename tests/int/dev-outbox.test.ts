import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/dev/outbox/route";
import { getDeps, resetDepsForTests } from "@/server/deps";
import { getDb } from "@/server/db/client";
import "@/server/db/register-all";
import { resetEnvForTests } from "@/server/env";
import { OUTBOX_COLLECTION } from "@/server/providers/outbox";
import { getReq } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";

const PHONE = "+919876543210";

beforeAll(async () => {
  await startMemoryReplSet();
}, 120_000);
afterAll(stopMemoryReplSet);
beforeEach(async () => {
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("MONGODB_DB", "");
  resetEnvForTests();
  resetDepsForTests();
  await clearCollections(OUTBOX_COLLECTION);
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvForTests();
  resetDepsForTests();
});

describe("GET /dev/outbox", () => {
  it("returns the captured messages oldest first, uncached", async () => {
    await getDeps().sms.send({
      to: PHONE,
      templateId: "otp",
      vars: { code: "123456", minutes: "10" },
    });
    const res = await GET(getReq(`/dev/outbox?to=${encodeURIComponent(PHONE)}`));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const { messages } = await res.json();
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ channel: "sms", to: PHONE });
    expect(messages[0].payload.vars.code).toBe("123456");
  });

  describe("in a browser", () => {
    const page = async (query: string) => {
      const req = getReq(`/dev/outbox${query}`);
      req.headers.set("accept", "text/html,application/xhtml+xml");
      const res = await GET(req);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(res.headers.get("cache-control")).toBe("no-store");
      return res.text();
    };
    const mail = (subject: string, text: string) =>
      getDeps().email.send({ to: "a@b.test", subject, text, html: `<p>${text}</p>` });

    it("shows only the newest login code, large, and never an older one", async () => {
      await mail("Your Aarvion login code", "111111 is your Aarvion login code.");
      await new Promise((r) => setTimeout(r, 5));
      await mail("Your Aarvion login code", "222222 is your Aarvion login code.");
      const html = await page("?to=a%40b.test");
      expect(html).toContain('<p class="code">222222</p>');
      expect(html).not.toContain("111111");
      expect(html).toContain("Older login code, no longer works");
    });

    it("says so once the code has expired", async () => {
      await mail("Your Aarvion login code", "111111 is your Aarvion login code.");
      const db = await getDb();
      await db
        .collection(OUTBOX_COLLECTION)
        .updateMany({}, { $set: { createdAt: new Date(Date.now() - 6 * 60_000) } });
      const html = await page("?to=a%40b.test");
      expect(html).toContain("The last code has expired");
      expect(html).not.toContain("111111");
    });

    it("shows other messages as escaped text, and an order number is not a code", async () => {
      await mail("We have received your order AAR-2612-00042", "Order <b>123456</b> & more");
      const html = await page("?to=a%40b.test");
      expect(html).toContain("Order &lt;b&gt;123456&lt;/b&gt; &amp; more");
      expect(html).toContain("No login code yet");
    });

    it("finds a mobile number typed without +91, and escapes what was typed", async () => {
      await getDeps().sms.send({
        to: PHONE,
        templateId: "otp",
        vars: { code: "654321", minutes: "5" },
      });
      expect(await page("?to=9876543210")).toContain('<p class="code">654321</p>');
      expect(await page("?to=%22%3E%3Cscript%3E")).not.toContain("<script>");
      expect(await page("")).toContain("Type the email address or mobile number");
    });

    it("404s in production like the JSON", async () => {
      vi.stubEnv("VERCEL_ENV", "production");
      resetEnvForTests();
      await expect(page("?to=a%40b.test")).rejects.toMatchObject({
        digest: "NEXT_HTTP_ERROR_FALLBACK;404",
      });
    });
  });

  it("400s without ?to=", async () => {
    const res = await GET(getReq("/dev/outbox"));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "missing_to" });
  });

  it("404s (Next notFound) on VERCEL_ENV=production", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    resetEnvForTests();
    await expect(GET(getReq(`/dev/outbox?to=${encodeURIComponent(PHONE)}`))).rejects.toMatchObject({
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
  });

  it("404s when the database is aarvion_prod", async () => {
    vi.stubEnv("MONGODB_DB", "aarvion_prod");
    resetEnvForTests();
    await expect(GET(getReq(`/dev/outbox?to=${encodeURIComponent(PHONE)}`))).rejects.toMatchObject({
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
  });
});
