# Runbook: register the SMS templates with DLT (planned)

**Planned.** Nothing is registered yet and none of these steps has been run. Screens and field
names on the telecom operator's DLT portal and on MSG91 differ by operator and change often, so
the portal steps are **not verified here**; check the current docs when you first do it, then
update this page. The owner does the registration (it needs the company's PAN, GST and
authorisation letter); an agent only supplies the texts below and wires the template ids.

Why it is exact: DLT rejects an SMS whose text differs from the registered template, so the text
in `DLT_TEXT` (`src/server/notifications/templates.ts`) and the registered text must match
character for character, with each variable written `{#var#}`. To change a text you register a new
template (it can take days) and then change `DLT_TEXT` and this page in one PR.

## 1. Before you start

1. Register the entity (the company) and a **header** (sender id) with the operator's DLT portal.
   The header is six capital letters, for example `AARVIO` (not verified; pick the one the portal
   approves). It becomes `MSG91_SENDER_ID` (`^[A-Z]{6}$`).
2. **Whitelist the URL** every message carries: the store's own origin (the `APP_URL` origin, for
   example `https://aarvion.in`) plus `/order/`. Messages link only to `<APP_URL>/order/<number>`;
   a courier's tracking link is never in an SMS. Whitelist the domain, not a full path with a
   number. If the portal wants short links, see MSG91's docs (not verified).
3. Connect the DLT entity and header to the MSG91 account (MSG91's DLT page; not verified).

## 2. Register the 11 templates

Register each as a **service / transactional** template (the `otp` one as OTP, if the portal has
that type), in English, with the header from step 1. Copy the text exactly; every `{#var#}` is a
variable. Sample values to give the portal are in the last column. Names are the keys of
`MSG91_TEMPLATES`.

| Key | Text (copy exactly) | Variables, in order |
| --- | --- | --- |
| `otp` | `{#var#} is your Aarvion login code. It expires in {#var#} minutes. Do not share it with anyone. - Aarvion` | code `123456`, minutes `10` |
| `order_placed` | `Aarvion: we have received your order {#var#}. Track it here: {#var#}` | number `AAR-2611-00042`, link |
| `rx_approved` | `Aarvion: your prescription for order {#var#} is approved and the order is confirmed. We will pack it next. Details: {#var#}` | number, link |
| `rx_rejected` | `Aarvion: we could not approve the prescription for order {#var#}, so the order is cancelled. If you paid online, we will refund you in full. Details: {#var#}` | number, link |
| `shipped` | `Aarvion: order {#var#} has shipped with {#var#}, AWB {#var#}. Details: {#var#}` | number, courier `Delhivery`, awb `DL1234567890`, link |
| `delivered` | `Aarvion: order {#var#} has been delivered. Details: {#var#}` | number, link |
| `cancelled` | `Aarvion: order {#var#} is cancelled. Details: {#var#}` | number, link |
| `refunded` | `Aarvion: the refund for order {#var#} has been processed. It can take 5-7 working days to reach your account. Details: {#var#}` | number, link |
| `out_of_stock` | `Aarvion: sorry, an item in order {#var#} is out of stock, so the order is cancelled. If you paid online, we will refund you in full. Details: {#var#}` | number, link |
| `returned_to_sender` | `Aarvion: the courier could not deliver order {#var#} and returned it to us, so the order is cancelled. If you paid online, we will refund you in full. Details: {#var#}` | number, link |
| `on_hold` | `Aarvion: order {#var#} is on hold and needs your attention. See what to do next: {#var#}` | number, link |

`out_of_stock` and `returned_to_sender` (D24 I2: a packed order cancelled out of stock, and a
shipped order the courier returned) are NEW copy awaiting the owner (`copy-approvals.md`, "D24 I2").
`rx_rejected` was reworded on 2026-12-19, when a rejection began to cancel the order; its old text is
now `on_hold` (staff put the order on hold). Register them once the owner approves the words; until then their SMS is skipped (`no_template`)
and the email still goes.

The link is the order page: `<APP_URL origin>/order/<number>`. `NotifyVars` refuses a link over 60
characters, so the portal's link variable must allow 60 (`https://aarvion.in/order/AAR-2611-00042`
is 39). Other limits the portal must allow: code 6, minutes 2, number 14 (the sequence grows, so
allow more), courier 30, awb 30.

Parts, with the longest values (a 60-character link, 30-character courier and AWB): `otp`,
`order_placed`, `delivered`, `cancelled` and `on_hold` fit one 160-character SMS; `rx_approved`,
`rx_rejected`, `shipped`, `refunded`, `out_of_stock` and `returned_to_sender` take two parts, so two credits each (`templates.test.ts` pins this). A
shorter link may bring one of them down to one part; it never takes a one-part text to two.

## 3. Wire the template ids

When a template is approved, MSG91 shows its **template id**. Put all of them in one JSON
variable, `MSG91_TEMPLATES`, in the Vercel project for the scope (Production, Preview) and in
`.env.local` for a real-key smoke test:

```
MSG91_TEMPLATES={"otp":"<id>","order_placed":"<id>","rx_approved":"<id>","rx_rejected":"<id>","shipped":"<id>","delivered":"<id>","cancelled":"<id>","refunded":"<id>","out_of_stock":"<id>","returned_to_sender":"<id>","on_hold":"<id>"}
MSG91_SENDER_ID=<the six-letter header>
```

`otp` is required; any other key may be missing while its template is pending, and that SMS is
then skipped (`no_template`) while the email still goes. The ids are not secret but stay out of the
code and out of the repo. Never paste `MSG91_AUTH_KEY` anywhere but Vercel and `.env.local` (see
[rotate a secret](rotate-a-secret.md)). The names are set by phase N's provider task; if they have
moved by the time you read this, trust the code and fix this page.

## 4. Check

1. Preview: the mock outbox at `/dev/outbox` shows `fillDlt` of each text. It should read exactly
   like the table.
2. With real keys on one scope, place a test order and move it through each status; each SMS must
   arrive and read like the table. A rejected template shows in MSG91's delivery report (not
   verified) and as a `dead` message in the outbox.
3. Changing any wording: update `DLT_TEXT`, the table above and `docs/owner/copy-approvals.md`
   together, register the new template, then swap its id in `MSG91_TEMPLATES`.
