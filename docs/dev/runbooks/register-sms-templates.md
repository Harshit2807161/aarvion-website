# Runbook: register the SMS templates with DLT (planned)

**Planned.** Nothing is registered yet and none of these steps has been run. This page was
checked against public sources on 2026-12-19 (listed at the end). The operators' own portals load
only after sign-in, so their screens are **not verified**; where a rule comes only from a vendor's
blog it says so. Check the portal when you first do it, then update this page. The owner does the
registration (it needs the business's PAN, GST and an authorisation letter); an agent only
supplies the texts below and wires the template ids.

Why it is exact: DLT rejects an SMS whose text differs from the registered template, so the text
in `DLT_TEXT` (`src/server/notifications/templates.ts`) and the registered text must match
character for character. To change a text you register a new template (days) and then change
`DLT_TEXT` and this page in one PR (`runbook.test.ts` fails if the table below and `DLT_TEXT`
drift apart). None of this is needed to launch: the owner put it off on 2026-12-19, and the store
runs on email alone with `SMS_PROVIDER=none` until step 5. Only `otp` is needed to turn SMS on: the
other ten are order updates, and an SMS without a template id is skipped while the email still goes.

## 1. Before you start

1. **Pick one DLT portal.** One registration is enough: MSG91 says a header approved on any one
   portal can send on all, and the portals share their lists. Start with **Jio TrueConnect** (MSG91
   names Jio as the faster second choice, and a vendor puts review at 3 to 5 working days); Vi's
   portal (`vilpower.in`) is the backup, and its own FAQ gives the clearest rules. Airtel, BSNL,
   Tata and MTNL also work. Register once: a second registration is rejected as a duplicate.
2. **Entity (the business).** Fee about ₹5,900 a year (₹5,000 plus GST: Vi's FAQ says ₹5,000,
   non-refundable, valid one year; Jio moved to a yearly fee in 2023). Documents: the business PAN
   (the individual's PAN for a sole proprietor), the GST certificate, address proof, the
   authorised person's ID, mobile number and email, and an authorisation letter on letterhead. A
   company adds its certificate of incorporation; an LLP, trust or society adds its deed or
   registration (Airtel). The names and PAN must match the GST certificate exactly: a mismatch is
   the most common rejection. Entity review: 2 to 5 working days (Vi: 72 working hours).
3. **Header (sender id).** Six capital letters, no digits, spaces or symbols, tied to the business
   name: for example `AARVIO` (not yet checked for availability; have two more ready, such as
   `AARVPH`). Vi bars other people's trademarks and registered brands. If the header does not
   spell the registered name, upload proof of the link: MSG91 accepts a screenshot of the website
   showing the domain and company name, or the domain's purchase invoice in the company's name (the
   GoDaddy invoice for `aarvionpharmaceuticals.com`: check its registrant name matches). The
   handset shows the header with an operator prefix and a category suffix (for example
   `VM-AARVIO-S`; `-S` service, `-T` transactional, `-P` promotional, `-G` government), both added
   by the operator, never by us. It becomes `MSG91_SENDER_ID` (`^[A-Z]{6}$`). Header review: a
   couple of days (Vi says 60 minutes); MSG91 syncs an approved header in about 24 hours.
4. **Whitelist the link (a "CTA" in the portal).** TRAI requires every URL in an SMS to be
   registered first (enforced from 1 October 2024). Messages link only to
   `<APP_URL origin>/order/<number>`; `https://aarvionpharmaceuticals.com/order/AAR-2612-00042`
   is 55 characters. Register `https://aarvionpharmaceuticals.com/order/` as a **dynamic** URL
   (TRAI's rule is that only the fixed part is whitelisted). **Open risk:** Vi's FAQ says dynamic
   values are allowed only after a `?`, and "dynamic paths before the query string are currently
   not supported". If a portal refuses the path form, or the first order SMS is blocked, stop and
   ask: the fallback is a static link or a `?` form, which is a code and copy change, not a portal
   trick. This touches only the ten order texts, never `otp`, which has no link. Have a page live
   at the domain first (a portal may fetch it, and a dynamic URL that redirects is rejected on
   some portals).
5. **Chain binding (PE-TM).** On the same portal, add the company that sends for you as the
   telemarketer: MSG91 is Walkover Web Solutions Private Limited, telemarketer id
   `1302157225275643280` (MSG91's FAQ; use the id MSG91's DLT page shows if it differs). Messages
   are not delivered until the binding is done, for every category including OTP.
6. **MSG91 side.** Create the account and finish its KYC (an account in DEMO delivers only demo
   content; MSG91 publishes no review time, comparable providers say 1 to 3 working days). Add the
   DLT entity id and the header there. The **auth key** goes to Vercel only.

## 2. Register the 11 templates

Register each in English with the header from step 1.3, one template per row, the same header on
all of them. **Category: Service Implicit** for every row (MSG91 says transactional content
belongs there, and Vi lists OTP for app and store logins as Service Implicit; if the portal offers
a separate OTP or Transactional type for `otp`, that is also right). Never Promotional, and no
offer, price or discount word in any text: that makes a template promotional.

Since TRAI's direction of 18 November 2025, every variable in a **new** template must carry a type
instead of the old plain `{#var#}`, and by the direction's own dates (30 days to start checking,
then 60 days of warnings) a message whose value fails its type has been rejected since about
mid-February 2026; operators may differ. In the portal's editor, type the fixed words and at each
`{#var#}` below use "insert variable" and choose the type in the next column. Everything else
must match character for character, and the brand name ("Aarvion") must stay in every text. The
names are the MSG91 variable names (step 3).

| Key | Text (copy exactly) | Variables, in order (MSG91 name: portal type) | Sample values |
| --- | --- | --- | --- |
| `otp` | `{#var#} is your Aarvion login code. It expires in {#var#} minutes. Do not share it with anyone. - Aarvion` | `code`: numeric, `minutes`: numeric | 123456, 5 |
| `order_placed` | `Aarvion: we have received your order {#var#}. Track it here: {#var#}` | `number`: alphanumeric, `link`: url | AAR-2612-00042, the order link |
| `rx_approved` | `Aarvion: your prescription for order {#var#} is approved and the order is confirmed. We will pack it next. Details: {#var#}` | `number`: alphanumeric, `link`: url | AAR-2612-00042, the order link |
| `rx_rejected` | `Aarvion: we could not approve the prescription for order {#var#}, so the order is cancelled. If you paid online, we will refund you in full. Details: {#var#}` | `number`: alphanumeric, `link`: url | AAR-2612-00042, the order link |
| `shipped` | `Aarvion: order {#var#} has shipped with {#var#}, AWB {#var#}. Details: {#var#}` | `number`: alphanumeric, `courier`: alphanumeric, `awb`: alphanumeric, `link`: url | AAR-2612-00042, Delhivery, DL1234567890, the order link |
| `delivered` | `Aarvion: order {#var#} has been delivered. Details: {#var#}` | `number`: alphanumeric, `link`: url | AAR-2612-00042, the order link |
| `cancelled` | `Aarvion: order {#var#} is cancelled. Details: {#var#}` | `number`: alphanumeric, `link`: url | AAR-2612-00042, the order link |
| `refunded` | `Aarvion: the refund for order {#var#} has been processed. It can take 5-7 working days to reach your account. Details: {#var#}` | `number`: alphanumeric, `link`: url | AAR-2612-00042, the order link |
| `out_of_stock` | `Aarvion: sorry, an item in order {#var#} is out of stock, so the order is cancelled. If you paid online, we will refund you in full. Details: {#var#}` | `number`: alphanumeric, `link`: url | AAR-2612-00042, the order link |
| `returned_to_sender` | `Aarvion: the courier could not deliver order {#var#} and returned it to us, so the order is cancelled. If you paid online, we will refund you in full. Details: {#var#}` | `number`: alphanumeric, `link`: url | AAR-2612-00042, the order link |
| `on_hold` | `Aarvion: order {#var#} is on hold and needs your attention. See what to do next: {#var#}` | `number`: alphanumeric, `link`: url | AAR-2612-00042, the order link |

The order link is `https://aarvionpharmaceuticals.com/order/AAR-2612-00042` (55 characters).

`out_of_stock` and `returned_to_sender` (D24 I2: a packed order cancelled out of stock, and a
shipped order the courier returned) are NEW copy confirmed by the owner (`copy-approvals.md`,
"D24 I2"). `rx_rejected` was reworded on 2026-12-19, when a rejection began to cancel the order;
its old text is now `on_hold` (staff put the order on hold). Register them once the owner approves
the words.

**Variable limits.** TRAI's 2023 directions allow two variables per template, a third for reasons
on record, and more than three only on a written request with reasons and typed variables;
MSG91's FAQ says one or two are allowed, and Jio's form warns that three or more may be rejected.
Variables must have words between them (all ours do). A typed value is at most 40 characters for
numeric, alphanumeric and email (TRAI's annexure; a vendor gives 120 for a URL, BSNL's figure); a
numeric value is digits only; an alphanumeric one may not start with `www`, `http` or `https`.
Ours: code 6, minutes 1, number 14 (the sequence grows, so allow more), courier 30, awb 30, and the
link, which `NotifyVars` caps at 60 characters, so the portal's link variable must allow 60.

**Known risks in these texts (read before registering).**
- `shipped` has four variables, the only text over the limit. Registered as it stands it needs a
  written request with reasons and may be refused or slow. The fix is a wording change that needs
  the owner's approval (`copy-approvals.md`, "SMS wording the DLT rules need"); do not register
  `shipped` as it stands without asking.
- An order number has hyphens (`AAR-2612-00042`) and a courier name can have a space (`Blue
  Dart`). TRAI's annexure says an alphanumeric value is letters and numbers with a length check;
  whether a hyphen or a space passes is **not verified**. Test it with the first order SMS. `otp`
  has no such risk (digits only).
- The link is the dynamic-path question in step 1.4.

**Parts and cost.** A message is one part up to 160 characters and 153 per part beyond that; all
our texts are plain ASCII, so they stay in that count. With a real order number (14) and a real
link (55): `otp` (98), `order_placed` (123), `shipped` (140), `delivered` (114), `cancelled`
(108) and `on_hold` (143) are one part; `rx_approved` (178), `rx_rejected` (212), `refunded` (181),
`out_of_stock` (204) and `returned_to_sender` (222) are two, so two credits each (`runbook.test.ts`
pins these). With the longest values (a 60-character link, a 30-character courier and AWB)
`shipped` also takes two (`templates.test.ts`). MSG91 charges a credit per part, failed messages
too. The two-part texts cannot reach one part without dropping the refund sentence, so leave them:
a second part costs about ₹0.17 and each wording change costs an approval and a re-registration.

## 3. Wire the template ids

1. In MSG91 (SMS, Templates, "Add Template"; the API is `POST /api/v5/sms/addTemplate` with
   `template`, `sender_id`, `template_name`, `dlt_template_id` and `smsType` = `NORMAL`), create
   one MSG91 template per row: the same text with each `{#var#}` written `##name##` using the name
   in the table (`##code##`, `##minutes##`, `##number##`, `##courier##`, `##awb##`, `##link##`),
   the header, and the **DLT template id** the portal gave. Names are case-sensitive and must be
   exactly ours: the adapter sends them as the recipient's keys.
2. MSG91 then shows its own **template id**: 24 hexadecimal characters (its examples look like
   `669a29fbd6fc053066739b42`). That, **not** the long DLT template number, goes in the map. The
   env check accepts both shapes, so a wrong paste is caught only when the first send fails.

Put all ids in one JSON variable, `MSG91_TEMPLATES`, in the Vercel project for the scope
(Production, Preview) and in `.env.local` for a real-key smoke test:

```
MSG91_TEMPLATES={"otp":"<id>","order_placed":"<id>","rx_approved":"<id>","rx_rejected":"<id>","shipped":"<id>","delivered":"<id>","cancelled":"<id>","refunded":"<id>","out_of_stock":"<id>","returned_to_sender":"<id>","on_hold":"<id>"}
MSG91_SENDER_ID=<the six-letter header>
```

`otp` is required; any other key may be missing while its template is pending, and that SMS is
then skipped (`no_template`) while the email still goes. The ids are not secret but stay out of the
code and out of the repo. Never paste `MSG91_AUTH_KEY` anywhere but Vercel and `.env.local` (see
[rotate a secret](rotate-a-secret.md)).

**IP security (this breaks a Vercel site if left on).** MSG91 has an "IP security" switch on each
auth key (n8n's docs say it is on by default; MSG91 recommends keeping it on): a request from an
address not on the key's list is refused with error 418, and MSG91 emails the account. Vercel
functions leave from changing addresses, so the list cannot hold them. Choose one in MSG91's
Authkey page: (a) on a Vercel Pro or Enterprise plan, turn on **Static IPs** (a fixed pair of
outbound addresses per region, for Functions only) and whitelist that pair; or (b) switch IP
security off for this one key, which MSG91 warns lets any address use it, so the key is then the
only protection: keep it in Vercel only and rotate it if it leaks. A 418 reaches the outbox as a
dead message with HTTP status 418 (permanent, not retried); MSG91's "Failed Logs" lists the
blocked address.

## 4. Check

1. Preview: the mock outbox at `/dev/outbox` shows `fillDlt` of each text. It should read exactly
   like the table.
2. With real keys on one scope, sign in by phone (the `otp` SMS must arrive from the header and
   read like the table), then place a test order and move it through each status; each SMS must
   arrive and read like the table. MSG91 answers `success` as soon as it accepts a request: a DLT
   block (unregistered link, wrong type, chain not bound) shows only later, in MSG91's SMS logs
   (the API keeps three days) and as a message that never arrives. Confirm each by receiving it,
   not by the outbox saying `sent`. A reply with HTTP 200 and `type: error` is `permanent` and is
   never retried, because the SMS may have gone.
3. Changing any wording: update `DLT_TEXT`, the table above and `docs/owner/copy-approvals.md`
   together, register the new template, then swap its id in `MSG91_TEMPLATES`.

## 5. Turn SMS on (from `SMS_PROVIDER=none`)

1. In the Vercel scope, Preview first, set `SMS_PROVIDER=msg91` with `MSG91_AUTH_KEY`,
   `MSG91_SENDER_ID` and `MSG91_TEMPLATES` (step 3). No code changes.
2. **Redeploy** with a fresh build: static pages read the switch when they are built.
3. Check: `/login` shows the Mobile tab, and step 4 passes. Existing email accounts add a phone on
   `/account`. Orders placed from now on queue an SMS for accounts with a verified phone.
4. Decide on `POLICY_VERSION` (`src/config/site.ts`): the privacy policy now names MSG91, a new
   recipient of personal data. Customers who chose "by email" news while SMS was off have not agreed
   to news by SMS.

To turn it off again, set `SMS_PROVIDER=none` and redeploy: messages already queued as SMS are
skipped, and an account with only a phone cannot sign in until it is back on.

## Sources (read 2026-12-19)

- TRAI Direction of 18 November 2025 (typed variables, the tag list, the 10, 30 and 60 day
  timeline) and TRAI press release No. 119 of 2026, 18 September 2026 (Third Amendment; misused
  headers and templates are suspended within six hours): trai.gov.in.
- MSG91: DLT FAQs and DLT guide (header rules, telemarketer id, chain binding, categories), the
  "API security" help page, the API reference at `docs.msg91.com/sms`, and the pricing page. None
  shows a publication date; their footers read 2025 or 2026.
- Vi DLT FAQ and manuals, `vilpower.in/faq` (fees, validity, review times, URL whitelisting).
- Vendor guides, unverified: Exotel, SMSGatewayHub, Fast2SMS, smstake (3 October 2026) and Turain
  (21 February 2026).
- Vercel "Static IPs" documentation.
