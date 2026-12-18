import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import * as enquiriesModule from "@/server/enquiries/enquiries";
import {
  ENQUIRIES_COLLECTION,
  createBulkEnquiry,
  recordEnquiryEmail,
} from "@/server/enquiries/enquiries";
import { resetEnvForTests } from "@/server/env";
import { NOTIFICATIONS_COLLECTION } from "@/server/notifications/outbox";
import { sendDueNotifications } from "@/server/notifications/send";
import type { EmailProvider, SmsProvider } from "@/server/providers/types";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedNotification } from "../helpers/notify";

// The enquiry email's write-back (review #517-m1): conditional, and never fatal to a send run.
vi.mock("@/server/enquiries/enquiries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/enquiries/enquiries")>();
  return { ...actual, recordEnquiryEmail: vi.fn(actual.recordEnquiryEmail) };
});

let clock: ReturnType<typeof installClock>;
const logged: string[] = [];
const email: EmailProvider = { kind: "resend", send: async () => ({ providerMessageId: "em_1" }) };
const sms: SmsProvider = { kind: "msg91", send: async () => ({ providerMessageId: "sms_1" }) };

beforeAll(async () => {
  vi.stubEnv("ENQUIRY_INBOX", "bulk@aarvion.example");
  vi.stubEnv("APP_URL", "https://x.test");
  resetEnvForTests();
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void logged.push(a.join(" ")));
  }
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  resetEnvForTests();
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  clock = installClock("2026-12-18T05:00:00Z");
  setDepsForTests({ email, sms });
  logged.length = 0;
  await clearCollections(
    ENQUIRIES_COLLECTION,
    NOTIFICATIONS_COLLECTION,
    RATE_LIMITS_COLLECTION,
    "users",
  );
});

const enquiry = () =>
  createBulkEnquiry(
    {
      name: "Asha Verma",
      phone: "+919876543210",
      email: "asha@example.com",
      request: "Forty packs.",
    },
    clock.now(),
  );
const outcome = async () =>
  (await (await getDb()).collection(ENQUIRIES_COLLECTION).findOne({}))?.emailOutcome;

it("never overwrites an outcome already written", async () => {
  const id = await enquiry();
  await recordEnquiryEmail([id], "sent");
  await recordEnquiryEmail([id], "failed");
  expect(await outcome()).toBe("sent");
});

it("a failing write-back is logged by name and the run goes on to the next message", async () => {
  await enquiry();
  await seedNotification(new Date(clock.now().getTime() + 1)); // an order SMS due after it
  vi.mocked(enquiriesModule.recordEnquiryEmail).mockRejectedValueOnce(new TypeError("db down"));
  const counts = await sendDueNotifications({ now: new Date(clock.now().getTime() + 1) });
  expect(counts.sent + counts.skipped).toBe(2); // the enquiry email and the order message
  const line = logged.find((l) => l.includes("enquiry email outcome"));
  expect(line).toContain("TypeError");
  expect(line).not.toMatch(/Asha|asha@|98765/);
});
