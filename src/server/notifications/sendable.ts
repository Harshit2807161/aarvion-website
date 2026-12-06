/**
 * The send-time refusal of mocks and Resend's test sender in production, mirroring `getDeps()`'s
 * build-time check, so a mock forced in with `setDepsForTests` (or a deps object built before the
 * environment changed) still never "sends" a real customer's message.
 */
import { isMockForbidden } from "../providers/guard.ts";
import type { Deps } from "../providers/types.ts";
import type { NotifyChannel } from "./rules.ts";

/** Thrown when a send would go through a mock or a test sender where mocks are forbidden. */
export class MockInProductionError extends Error {
  override name = "MockInProductionError";
  constructor() {
    super("A mock or test provider is not allowed in production");
  }
}

const ADDRESS = /<([^<>]+)>\s*$/;

/**
 * True when the sender's address is at `resend.dev` or a subdomain of it: Resend's test sender,
 * which delivers only to the account owner. Takes `Name <local@domain>` or a bare address.
 */
export function isTestSender(from: string): boolean {
  const address = ADDRESS.exec(from)?.[1] ?? from;
  const domain = address
    .slice(address.lastIndexOf("@") + 1)
    .trim()
    .toLowerCase();
  return domain === "resend.dev" || domain.endsWith(".resend.dev");
}

/**
 * Throws `MockInProductionError` when `isMockForbidden()` and the channel's provider is a mock, or
 * the email provider is Resend on its test sender. Outside production everything passes.
 */
export function assertSendable(deps: Pick<Deps, "sms" | "email">, channel: NotifyChannel): void {
  if (!isMockForbidden()) return;
  const provider = channel === "sms" ? deps.sms : deps.email;
  if (provider.kind === "mock") throw new MockInProductionError();
  if (channel === "email" && deps.email.kind === "resend" && deps.email.testSender === true) {
    throw new MockInProductionError();
  }
}
