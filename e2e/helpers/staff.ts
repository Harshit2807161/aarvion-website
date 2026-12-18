import { type APIRequestContext, type Browser, type Page, expect } from "@playwright/test";
import { MongoClient } from "mongodb";
import { collectConsoleErrors } from "./console";
import { watchCspViolations } from "./csp";
import { randomIp } from "./checkout";
import { e2eDbName } from "./db";
import { readOutbox } from "./outbox";
import { signInByApi } from "./rx-api";

/**
 * Staff for the admin specs. A staff user is a `users` document with a staff role (what
 * `pnpm staff grant` writes), inserted straight into the e2e database; signing in is then the
 * ordinary mock OTP like any returning user (a promoted customer's session would be the wrong
 * kind, and a second code for one address is rate limited). Every address is new, so a run can
 * repeat on the same database.
 */
export const URI =
  process.env.MONGODB_URI ?? "mongodb://localhost:27017/?replicaSet=rs0&directConnection=true";
export const DB = e2eDbName();

export type StaffRole = "pharmacist" | "operations" | "admin";

/** Inserts a staff user and returns its address. A pharmacist (and only one) has a registration number. */
export async function insertStaff(role: StaffRole): Promise<string> {
  const email = `e2e-${role}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
  const displayName = `E2E ${role[0]!.toUpperCase()}${role.slice(1)}`;
  const now = new Date();
  const client = new MongoClient(URI, { serverSelectionTimeoutMS: 5_000 });
  try {
    await client
      .db(DB)
      .collection("users")
      .insertOne({
        email,
        emailVerifiedAt: now,
        name: displayName,
        role,
        staff: { displayName, pharmacistRegNo: role === "pharmacist" ? "MH-12345" : null },
        createdAt: now,
        updatedAt: now,
        lastLoginAt: now,
      });
  } finally {
    await client.close();
  }
  return email;
}

/**
 * A staff user signed in (through the API) on a browser context of its own, with its own
 * `x-real-ip`, so it never shares a cookie jar or a rate limit with the customer's page, and its
 * console errors and CSP violations are recorded (`errors()`, `violations()`; both must end empty).
 * The caller closes the context.
 */
export async function staffSession(browser: Browser, baseURL: string | undefined, role: StaffRole) {
  const ip = randomIp();
  const ctx = await browser.newContext({ baseURL, extraHTTPHeaders: { "x-real-ip": ip } });
  const page = await ctx.newPage();
  const errors = collectConsoleErrors(page);
  const violations = await watchCspViolations(page);
  const email = await insertStaff(role);
  await signInByApi(page.request, new URL(baseURL!).origin, ip, email);
  return { ctx, page, errors, violations, email, ip };
}

/**
 * The pharmacist's path in: `/login?next=/admin` in the page, the code read from the dev outbox,
 * and a landing on the admin dashboard (the user exists, so there is no profile step).
 */
export async function signInThroughLogin(page: Page, request: APIRequestContext, email: string) {
  await page.goto("/login?next=%2Fadmin");
  await page.locator('label[for="pg-via-email"]').click();
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page.getByRole("heading", { name: "Enter the code" })).toBeVisible();
  let code = "";
  await expect
    .poll(async () => {
      const sent = await readOutbox(request, email);
      code = /\d{6}/.exec(sent.at(-1)?.payload.text ?? "")?.[0] ?? "";
      return code;
    })
    .toMatch(/^\d{6}$/);
  await page.getByLabel("6-digit code").fill(code);
  await page.waitForURL(/\/admin$/);
}
