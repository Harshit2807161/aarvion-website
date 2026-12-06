import { describe, expect, it } from "vitest";
import { ProviderError, classifyHttp } from "./provider-error";

describe("classifyHttp", () => {
  it.each([408, 429, 500, 502, 503, 599])("%i is retryable", (s) => {
    expect(classifyHttp(s)).toBe("retryable");
  });
  it.each([400, 401, 403, 404, 410, 422])("%i is permanent", (s) => {
    expect(classifyHttp(s)).toBe("permanent");
  });
});

describe("ProviderError", () => {
  it("carries its code and status and is named ProviderError", () => {
    const e = new ProviderError("retryable", 503);
    expect(e.name).toBe("ProviderError");
    expect(e.code).toBe("retryable");
    expect(e.status).toBe(503);
    expect(e.message).toBe("retryable");
  });
});
