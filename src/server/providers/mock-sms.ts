import { fillDlt } from "../notifications/templates.ts";
import { writeOutbox } from "./outbox.ts";
import type { SmsProvider } from "./types.ts";

/** Writes to `dev_outbox` with the rendered DLT text, so `/dev/outbox` shows what would be read. */
export const mockSms: SmsProvider = {
  kind: "mock",
  send: (msg) =>
    writeOutbox("sms", msg.to, {
      templateId: msg.templateId,
      vars: msg.vars,
      text: fillDlt(msg.templateId, msg.vars),
    }),
};
