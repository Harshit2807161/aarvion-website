import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SMS_TEMPLATES, type SmsTemplate } from "./rules";
import { DLT_TEXT, SMS_VAR_ORDER, fillDlt } from "./templates";

// The runbook's table is what the owner copies into the DLT portal, and DLT rejects any text that
// is not character for character the registered one. This keeps the table and `DLT_TEXT` in step.
const RUNBOOK = readFileSync(
  resolve(process.cwd(), "docs/dev/runbooks/register-sms-templates.md"),
  "utf8",
);

type Row = { text: string; vars: { name: string; type: string }[] };

function rows(): Map<string, Row> {
  const out = new Map<string, Row>();
  for (const line of RUNBOOK.split("\n")) {
    const m = /^\| `(\w+)` \| `([^`]*)` \| (.*?) \| (.*) \|$/.exec(line);
    if (!m) continue;
    const vars = [...m[3]!.matchAll(/`(\w+)`: (\w+)/g)].map((v) => ({ name: v[1]!, type: v[2]! }));
    out.set(m[1]!, { text: m[2]!, vars });
  }
  return out;
}

// TRAI, 18 November 2025, Annexure I: the types a variable may carry (the portals' own spellings
// differ a little); each of ours is a number, an id or a link.
const TYPE_OF: Record<string, string> = {
  code: "numeric",
  minutes: "numeric",
  number: "alphanumeric",
  courier: "alphanumeric",
  awb: "alphanumeric",
  link: "url",
};

describe("register-sms-templates runbook", () => {
  const table = rows();

  it("has one row for each of the 11 templates", () => {
    expect([...table.keys()].sort()).toEqual([...SMS_TEMPLATES].sort());
  });

  it.each(SMS_TEMPLATES)("%s: the text is DLT_TEXT, character for character", (t) => {
    expect(table.get(t)?.text).toBe(DLT_TEXT[t]);
  });

  it.each(SMS_TEMPLATES)("%s: the variables are the adapter's names, in order, each typed", (t) => {
    const row = table.get(t)!;
    expect(row.vars.map((v) => v.name)).toEqual([...SMS_VAR_ORDER[t]]);
    for (const v of row.vars) expect(v.type, `${t}.${v.name}`).toBe(TYPE_OF[v.name]);
  });

  // With a real order number (14 characters) and link (55): one part is 160 characters, and each
  // part of a longer message holds 153. The worst case is pinned in templates.test.ts.
  it("pins the parts each text takes with realistic values", () => {
    const number = "AAR-2612-00042";
    const values = {
      code: "123456",
      minutes: "5",
      number,
      courier: "Delhivery",
      awb: "DL1234567890",
      link: `https://aarvionpharmaceuticals.com/order/${number}`,
    };
    const want: Record<SmsTemplate, number> = {
      otp: 1,
      order_placed: 1,
      shipped: 1,
      delivered: 1,
      cancelled: 1,
      on_hold: 1,
      rx_approved: 2,
      rx_rejected: 2,
      refunded: 2,
      out_of_stock: 2,
      returned_to_sender: 2,
    };
    for (const t of SMS_TEMPLATES) {
      const len = fillDlt(t, values).length;
      expect(len <= 160 ? 1 : Math.ceil(len / 153), `${t} is ${len} characters`).toBe(want[t]);
    }
    expect(values.link.length).toBe(55);
  });
});
