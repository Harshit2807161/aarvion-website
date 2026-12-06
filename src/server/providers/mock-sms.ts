import { writeOutbox } from "./outbox.ts";
import type { SmsProvider } from "./types.ts";

export const mockSms: SmsProvider = {
  kind: "mock",
  send: (msg) => writeOutbox("sms", msg.to, { templateId: msg.templateId, vars: msg.vars }),
};
