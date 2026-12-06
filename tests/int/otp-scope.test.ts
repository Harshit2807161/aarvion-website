import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { deliverOtp } from "@/server/auth/deliver";
import { OTP_COLLECTION } from "@/server/auth/otp";
import "@/server/db/register-all";
import { readOutbox, resetDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import { OUTBOX_COLLECTION } from "@/server/providers/outbox";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";

beforeAll(async () => {
  vi.stubEnv("OTP_PEPPER", "x".repeat(64));
  resetEnvForTests();
  await startMemoryReplSet();
}, 120_000);
afterAll(async () => {
  resetDepsForTests();
  await stopMemoryReplSet();
  vi.unstubAllEnvs();
  resetEnvForTests();
});
beforeEach(async () => {
  resetDepsForTests();
  await clearCollections(OTP_COLLECTION, OUTBOX_COLLECTION);
});

const X = { channel: "phone", value: "+919876543210" } as const;
describe("deliverOtp", () => {
  const MAIL = { channel: "email", value: "a@example.com" } as const;
  const payload = async () => {
    const [m] = await readOutbox(MAIL.value);
    return m!.payload as { subject: string; text: string; html: string };
  };

  it("sends the link email copy", async () => {
    await deliverOtp(MAIL, "482913", "link");
    const p = await payload();
    expect(p.subject).toBe("Your Aarvion verification code");
    expect(p.text).toBe(
      "482913 is your Aarvion verification code. It expires in 5 minutes. Aarvion staff will never ask you for this code.",
    );
    expect(p.html).toBe(
      "<p><strong>482913</strong> is your Aarvion verification code. It expires in 5 minutes. Aarvion staff will never ask you for this code.</p>",
    );
  });

  it("keeps the login email copy", async () => {
    await deliverOtp(MAIL, "482913", "login");
    const p = await payload();
    expect(p.subject).toBe("Your Aarvion login code");
    expect(p.text).toBe(
      "482913 is your Aarvion login code. It expires in 5 minutes. Aarvion staff will never ask you for this code.",
    );
    expect(p.html).toBe(
      "<p><strong>482913</strong> is your Aarvion login code. It expires in 5 minutes. Aarvion staff will never ask you for this code.</p>",
    );
  });

  it.each(["login", "link"] as const)(
    "sends the DLT otp template by SMS for %s",
    async (purpose) => {
      await deliverOtp(X, "482913", purpose);
      const [m] = await readOutbox(X.value);
      expect(m!.payload).toMatchObject({
        templateId: "otp",
        vars: { code: "482913", minutes: "5" },
      });
    },
  );
});
