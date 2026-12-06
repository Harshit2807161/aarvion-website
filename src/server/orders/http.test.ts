import { describe, expect, it, vi } from "vitest";
import { EnvError } from "../env.ts";
import { HttpError } from "../http.ts";
import { numberParam, orderErrorResponse } from "./http.ts";

const ctx = (number: string) => ({ params: Promise.resolve({ number }) });

describe("numberParam", () => {
  it("accepts AAR-YYMM-NNNNN with five or more digits", async () => {
    await expect(numberParam(ctx("AAR-2611-00001"))).resolves.toBe("AAR-2611-00001");
    await expect(numberParam(ctx("AAR-2612-123456"))).resolves.toBe("AAR-2612-123456");
  });

  it.each([
    "",
    "aar-2611-00001",
    "AAR-2611-0001",
    "AAR-261-00001",
    "AAR-2611-00001x",
    "x AAR-2611-00001",
    "0".repeat(24),
  ])("answers 404 not_found for %j", async (bad) => {
    await expect(numberParam(ctx(bad))).rejects.toMatchObject({ status: 404, code: "not_found" });
  });
});

describe("orderErrorResponse", () => {
  it("keeps the headers it is given, adds Retry-After and the retry seconds", async () => {
    const headers = new Headers({ "Set-Cookie": "a=b" });
    const res = orderErrorResponse(new HttpError(429, "rate_limited", 30), headers);
    expect(res.status).toBe(429);
    expect(res.headers.get("set-cookie")).toBe("a=b");
    expect(res.headers.get("retry-after")).toBe("30");
    expect(await res.json()).toEqual({ error: "rate_limited", retryAfterSec: 30 });
  });

  it("answers 500 internal_error for anything else and logs the error name only", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = orderErrorResponse(new TypeError("secret address 1 Test Street"), new Headers());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "internal_error" });
    expect(spy.mock.calls).toEqual([['{"level":"error","event":"route error","err":"TypeError"}']]);
    spy.mockRestore();
  });

  it("answers 500 server_misconfigured for an EnvError, like withErrors", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = orderErrorResponse(new EnvError("RAZORPAY_KEY_ID missing"), new Headers());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "server_misconfigured" });
    spy.mockRestore();
  });
});
