import { generateKeyPairSync, sign as rsaSign } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createGoogle } from "./google-identity.ts";

const CLIENT = "123-test.apps.googleusercontent.com";
const NOW = new Date("2026-12-19T04:30:00Z");
const SEC = NOW.getTime() / 1000;
const REDIRECT = "https://store.example/api/auth/google/callback";
const good = generateKeyPairSync("rsa", { modulusLength: 2048 });
const bad = generateKeyPairSync("rsa", { modulusLength: 2048 });

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
const CLAIMS = {
  iss: "https://accounts.google.com",
  aud: CLIENT,
  azp: CLIENT,
  sub: "g-1",
  iat: SEC,
  exp: SEC + 3600,
  nonce: "the-nonce",
  email: "asha@gmail.com",
  email_verified: true,
  name: "Asha Rao",
};
function token(change: object = {}, header: object = {}, key = good.privateKey) {
  const body = `${b64({ alg: "RS256", kid: "k1", ...header })}.${b64({ ...CLAIMS, ...change })}`;
  return `${body}.${rsaSign("RSA-SHA256", Buffer.from(body), key).toString("base64url")}`;
}

const reply = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), init);
const jwks = () => ({
  keys: [{ ...good.publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" }],
});

/** Google answering the exchange with `idToken`, and its keys. */
function google(
  idToken: string,
  over: { token?: () => Promise<Response>; keys?: () => Response } = {},
) {
  const fetchImpl = vi.fn(async (url: string | URL | Request) => {
    if (String(url).includes("/certs")) {
      return (
        over.keys?.() ?? reply(jwks(), { headers: { "cache-control": "public, max-age=3600" } })
      );
    }
    return over.token ? over.token() : reply({ access_token: "unused", id_token: idToken });
  });
  const provider = createGoogle({
    clientId: CLIENT,
    clientSecret: "a-test-value-only",
    fetchImpl: fetchImpl as unknown as typeof fetch,
  });
  const exchange = (now = NOW) =>
    provider.exchange({
      code: "the-code",
      codeVerifier: "the-verifier",
      nonce: "the-nonce",
      redirectUri: REDIRECT,
      now,
    });
  return { provider, exchange, fetchImpl };
}

describe("the Google address", () => {
  it("asks for a code with PKCE, state, nonce and only openid, email and profile", () => {
    const url = new URL(
      google("").provider.authorizationUrl({
        state: "s",
        nonce: "n",
        codeChallenge: "c",
        redirectUri: REDIRECT,
      }),
    );
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: CLIENT,
      response_type: "code",
      scope: "openid email profile",
      redirect_uri: REDIRECT,
      state: "s",
      nonce: "n",
      code_challenge: "c",
      code_challenge_method: "S256",
      prompt: "select_account",
    });
  });
});

describe("the code exchange", () => {
  it("sends the verifier and secret in the body and returns the identity", async () => {
    const g = google(token({ hd: "clinic.example" }));
    expect(await g.exchange()).toEqual({
      sub: "g-1",
      email: "asha@gmail.com",
      emailVerified: true,
      hostedDomain: "clinic.example",
      name: "Asha Rao",
    });
    const [url, init] = g.fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://oauth2.googleapis.com/token");
    expect(init).toMatchObject({ method: "POST", redirect: "error", cache: "no-store" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const body = new URLSearchParams(init.body as string);
    expect(body.get("code_verifier")).toBe("the-verifier");
    expect(body.get("redirect_uri")).toBe(REDIRECT);
  });

  it.each([
    ["a refused code", async () => reply({ error: "invalid_grant" }, { status: 400 }), "permanent"],
    ["Google down", async () => reply({}, { status: 503 }), "retryable"],
    ["no id_token", async () => reply({ access_token: "x" }), "permanent"],
    [
      "a timeout",
      () => Promise.reject(Object.assign(new Error("secret detail"), { name: "TimeoutError" })),
      "retryable",
    ],
  ] as const)("throws a fixed error for %s", async (_n, answer, code) => {
    const err = await google("", { token: answer })
      .exchange()
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ name: "ProviderError", code });
    expect(String(err)).not.toContain("secret");
  });
});

describe("the ID token", () => {
  it.each([
    ["another audience", token({ aud: "other.apps.googleusercontent.com" }), "aud"],
    ["a list of audiences", token({ aud: [CLIENT, "other"] }), "claims"],
    ["another presenter", token({ azp: "other" }), "azp"],
    ["another issuer", token({ iss: "https://evil.example" }), "iss"],
    ["another nonce", token({ nonce: "other" }), "nonce"],
    ["no nonce", token({ nonce: undefined }), "claims"],
    ["no sub", token({ sub: "" }), "claims"],
    ["an expired token", token({ exp: SEC - 61 }), "exp"],
    ["a token from the future", token({ iat: SEC + 120 }), "iat"],
    ["an old token", token({ iat: SEC - 700 }), "iat"],
    ["another key's signature", token({}, {}, bad.privateKey), "signature"],
    ["an unknown key", token({}, { kid: "k2" }), "unknown_key"],
    ["alg none", token({}, { alg: "none" }), "header"],
    ["alg HS256", token({}, { alg: "HS256" }), "header"],
    ["no signature", token().replace(/[^.]+$/, ""), "signature"],
    ["not a token", "abc", "malformed"],
  ])("is refused with %s", async (_n, idToken, reason) => {
    await expect(google(idToken).exchange()).rejects.toMatchObject({
      name: "IdTokenError",
      message: reason,
    });
  });

  it("is refused when its claims were changed after signing", async () => {
    const [head, , signature] = token().split(".");
    const forged = `${head}.${b64({ ...CLAIMS, sub: "g-victim" })}.${signature}`;
    await expect(google(forged).exchange()).rejects.toMatchObject({ message: "signature" });
  });

  it.each([["true"], [1], [undefined]])("reads email_verified %j as unverified", async (v) => {
    const id = await google(token({ email_verified: v })).exchange();
    expect(id.emailVerified).toBe(false);
  });
});

describe("Google's keys", () => {
  const keyCalls = (g: ReturnType<typeof google>) =>
    g.fetchImpl.mock.calls.filter(([u]) => String(u).includes("/certs")).length;

  it("are kept for as long as Google says", async () => {
    const g = google(token({ exp: SEC + 9999, iat: SEC }));
    await g.exchange();
    await g.exchange(new Date(NOW.getTime() + 30_000));
    expect(keyCalls(g)).toBe(1);
  });

  it("are fetched again for an unknown key, at most once a minute", async () => {
    const g = google(token({}, { kid: "k2" }));
    for (const ms of [0, 30_000, 61_000]) {
      await expect(g.exchange(new Date(NOW.getTime() + ms))).rejects.toThrow("unknown_key");
    }
    expect(keyCalls(g)).toBe(2);
  });

  it("failing to load refuses the sign-in", async () => {
    const g = google(token(), { keys: () => reply({}, { status: 500 }) });
    await expect(g.exchange()).rejects.toMatchObject({ name: "ProviderError" });
  });
});
