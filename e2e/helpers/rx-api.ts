import { type APIRequestContext, expect } from "@playwright/test";
import sharp from "sharp";

/**
 * Prescription upload over the API, shared by `rx-upload.spec.ts` and `headers.spec.ts`: sign a
 * fresh address up with the mock OTP (code read from `/dev/outbox`), then staging → PUT → finalise.
 * `origin` is the app's origin (the same-origin check wants an `Origin` header on every POST).
 */
export const rxHeaders = (origin: string, ip: string) => ({
  "content-type": "application/json",
  "x-real-ip": ip,
  origin,
});

/** Signs `email` in (a fresh address by default, which signs it up); returns the address. */
export async function signInByApi(
  request: APIRequestContext,
  origin: string,
  ip: string,
  email = `e2e-rx-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`,
): Promise<string> {
  const headers = rxHeaders(origin, ip);
  const send = await request.post("/api/auth/otp/send", {
    headers,
    data: { channel: "email", identifier: email },
  });
  expect(send.status()).toBe(200);
  const outbox = await request.get(`/dev/outbox?to=${encodeURIComponent(email)}`);
  const { messages } = (await outbox.json()) as { messages: { payload: { text: string } }[] };
  const code = /\d{6}/.exec(messages.at(-1)!.payload.text)![0];
  const signup = { name: "E2E Rx", adult: true, termsPrivacy: true, marketing: false };
  const verify = await request.post("/api/auth/otp/verify", {
    headers,
    data: { channel: "email", identifier: email, code, signup },
  });
  expect(verify.status()).toBe(200);
  return email;
}

export async function uploadRxFile(
  request: APIRequestContext,
  origin: string,
  ip: string,
  bytes: Buffer,
) {
  const headers = rxHeaders(origin, ip);
  const staging = await request.post("/api/prescriptions/staging", { headers });
  expect(staging.status()).toBe(201);
  const slot = (await staging.json()) as { stagingId: string; mode: string };
  expect(slot.mode).toBe("direct");
  const put = await request.put(`/api/prescriptions/staging/${slot.stagingId}`, {
    headers: { ...headers, "content-type": "application/octet-stream" },
    data: bytes,
  });
  expect(put.status()).toBe(204);
  const done = await request.post("/api/prescriptions", {
    headers,
    data: { stagingId: slot.stagingId, patientName: "Asha Rao", declaration: true },
  });
  expect(done.status()).toBe(201);
  return ((await done.json()) as { rx: { id: string; kind: string; status: string } }).rx;
}

export const samplePng = () =>
  sharp({
    create: { width: 1200, height: 1600, channels: 3, background: { r: 230, g: 225, b: 215 } },
  })
    .png()
    .toBuffer();

export const onePagePdf = () =>
  Buffer.from(
    "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n" +
      "2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n" +
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>\nendobj\n" +
      "trailer\n<< /Root 1 0 R /Size 4 >>\nstartxref\n0\n%%EOF\n",
    "latin1",
  );
