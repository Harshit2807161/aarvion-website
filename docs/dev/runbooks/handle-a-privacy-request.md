# Runbook: handle a privacy request (account deletion) with `pnpm privacy`

A customer asks for their account to be deleted (DPDP right to erasure) from their account page,
which calls `POST /api/account/privacy/delete-request`. Nothing is deleted then: the request waits
as `open` in `privacy_requests`. **Only you erase**, with `pnpm privacy` (`scripts/privacy.ts` on
`src/server/privacy/erase.ts`). The target is **30 days** from the request.

(A customer who only wants a copy of their data uses the export, `GET /api/account/privacy/export`;
no command is involved.)

**Planned for Vercel.** Nothing is deployed yet. The commands run in the integration tests
(`tests/int/privacy-erase.test.ts`) against a local replica set; the Vercel, Atlas and Blob steps
are **not verified here**.

**The kept set below is provisional.** What an erase keeps waits for the owner's lawyer (gate G9).
Until it is confirmed, do not tell a customer more than "your account and personal details are
deleted, and we keep the records the law requires (orders and the prescriptions they used)".

## Who is asking

There is no identity check to do. The request exists only because the person was signed in as that
account (an OTP-verified phone or email) when they asked, and the command erases exactly the user
id on the request. Do not erase on an email, a phone call or a message that says "delete my
account": send them to the account page.

## What an erase deletes and keeps

| Deleted | Kept |
| --- | --- |
| the `users` document: phone, email, name, addresses, consents | every order: lines, totals, the delivery address as it was on the order (the sale record, GST) |
| every session (they are signed out everywhere) | each prescription an order references, with its file (the dispensing record, Drugs Rules) |
| the cart | the audit rows (ids and counts only) |
| every notification sent to them | the `privacy_requests` row (ids and states), for 180 days after it closes |
| every prescription **no** order references, and its file | |
| every bulk-order enquiry whose phone **and** email are both the account's verified ones (B1), and its emails in the outbox; its copy in the `ENQUIRY_INBOX` mailbox is deleted by hand (step 4) | an enquiry that shares only one of them: the erase removes that phone or email from it (set to null), deletes the acknowledgement row if the email was theirs, and keeps the rest, another person's record; its inbox copy still shows the contact, so it is deleted by hand too (step 4) |

The same phone or email can sign up again afterwards; it is a new account with a new id.

## Bulk-order enquiries from someone with no account

An enquiry is not tied to an account, and anyone can type someone else's phone or email into the
form, so an enquiry belongs to an account only when both its phone and its email are the account's verified ones. A signed-in customer's export lists those in full (newest 100, with a note on
any older ones) and only counts the enquiries that share one of their contacts ("N other
enquiries use your phone number or email address with someone else’s details; contact us if you
need them"), with no content. Someone with no
account who asks for their enquiry data writes to customer care. Check that the request
comes from that email or phone (reply to it, or call the number back), then, in the shell set up
as below:

```sh
# The asker's own enquiries (both contacts), in full:
mongosh "$MONGODB_URI" --quiet --eval 'const d = db.getSiblingDB(process.env.MONGODB_DB); printjson(d.enquiries.find({ email: "<email, lowercase>", phone: "+91<10 digits>" }).toArray())'
# Enquiries that share only one contact: ids and dates only, never another person's name or text:
mongosh "$MONGODB_URI" --quiet --eval 'const d = db.getSiblingDB(process.env.MONGODB_DB); printjson(d.enquiries.find({ $or: [{ email: "<email, lowercase>" }, { phone: "+91<10 digits>" }] }, { _id: 1, createdAt: 1 }).toArray())'
```

Send only the first list, and only to the asker. To erase, delete those (`deleteMany` with both
fields), and set the asker's phone or email to `null` on the ones that share only one
(`updateMany({ phone: "+91…" }, { $set: { phone: null } })`, likewise `email`), as the erase does.
Then delete every one of those ids' emails from the inbox, as in step 4 below. Enquiries also
expire 180 days after they were sent.

## Before you start

- Run it from a checkout of `main` with dependencies installed.
- Point it at the right database: `read -rs MONGODB_URI && export MONGODB_URI MONGODB_DB=aarvion_prod`
  (Production) or `MONGODB_DB=aarvion_preview`. Never paste the URI into a file, a PR or a chat.
- For a real erase also set `FILE_STORE=blob` and `BLOB_READ_WRITE_TOKEN` in the same shell.
  Against production (or any database the guard treats as production) the command refuses with
  `file_store_required` before it deletes anything if either is missing, because the
  prescription files are not reachable from your machine otherwise. In development a memory or
  local store deletes nothing real, and the hourly sweep (`/api/cron/sweep`) removes any file
  left behind.
- After a deploy that changes indexes, run `pnpm db:indexes`, then drop the two superseded indexes by
  hand (`pnpm db:indexes --check` lists them as unregistered until you do), once per database, with
  the same shell variables as above (they are replaced by `status_updatedAt_id` and
  `userId_createdAt_id`):

  ```
  mongosh "$MONGODB_URI" --quiet --eval 'const d = db.getSiblingDB(process.env.MONGODB_DB); d.orders.dropIndex("status_updatedAt"); d.privacy_requests.dropIndex("userId_createdAt")'
  ```

  The same step is in the deploy checklist, [handoff.md](../../handoff.md) row 26.
- The file store and the providers are probed before an erase: if `getDeps()` would throw (a
  production shell also needs the SMS, email and `APP_URL` settings it validates) or the store
  cannot be listed, the command stops with `file_store_unavailable` and deletes nothing.
- Every run prints `database: <name>` on stderr first. If it says `aarvion` you forgot
  `MONGODB_DB`: stop. A write to production also needs `--confirm-production`.
- Use `pnpm -s privacy …` so pnpm does not echo the command line. The command prints request ids,
  user ids and counts only, never a phone, email, name or address.

## Steps

1. `pnpm -s privacy list` shows each open request: `<requestId>  user:<userId>  <created>`.
2. Check what the erase will refuse: it refuses `open_orders` while the customer has an order that
   is not `delivered` or `cancelled` (or a cancelled one still owing a refund), and `staff_account`
   for any staff role. Look the user up in the admin pages by order, not by guessing.
3. Erase: `pnpm -s privacy erase --request <requestId> --confirm <userId> [--confirm-production]`.
   `--confirm` must equal the user id printed by `list` for that request, or the command exits 1
   with `confirm_mismatch` and changes nothing. On success it prints
   `erased <userId> sessions:n carts:n prescriptions:n notifications:n enquiries:n enquiriesScrubbed:n files:n`
   and writes one `privacy.erase` audit row (counts only). When it touched bulk-order enquiries it
   also prints `enquiries deleted: <id> …` and `enquiries scrubbed: <id> …` (ids only).
4. **Clean the inbox.** Every enquiry was also emailed to the `ENQUIRY_INBOX` mailbox, with a
   `Ref: <id>` line. For each id printed in step 3, deleted or scrubbed, search the mailbox for
   `Ref: <id>` and delete that email, then empty the mailbox's trash. A scrubbed enquiry's email
   still shows the person's phone or email, so it goes too; the other person's record stays in the
   database. The email provider (Resend) also keeps a copy of sent mail for its own retention
   period (see its dashboard; delete it there if the dashboard allows). Note what you deleted, by
   id, in the request's handling notes. If the erase is ever slow because a contact has a very
   large number of enquiries on it (anyone can post with someone's details), run it again: it is
   one transaction and either did everything or nothing.
5. If it refuses, the request is closed `refused` with the reason and a `privacy.refuse` row, and
   the command exits 1 printing the code:
   - `open_orders`: tell the customer to ask again once their orders are delivered or cancelled
     (they can: a refused request does not block a new one; 3 requests a day).
   - `staff_account`: the person has a staff role. Demote them first (`pnpm staff grant --id … --role
     customer`, see [manage staff](manage-staff.md)), ask them to request again, then erase.
6. To decline for another reason (a legal hold, or anything else): `pnpm -s privacy refuse
   --request <requestId> --reason legal_hold` (or `other`). Tell the customer why.
7. Tell the customer. The account page shows the request's state (`open`, `done`, or `refused`
   with the reason); after an erase they are signed out and the page is gone, so email or message
   them yourself if they gave a contact, using only what you already hold outside the app.

## If something goes wrong

| Code | Meaning |
| --- | --- |
| `bad_usage` | a missing or malformed flag, an unknown command; the usage text follows |
| `not_found` / `not_open` | no such request, or it is already `done` or `refused` |
| `confirm_mismatch` | `--confirm` is not the request's user id |
| `production_confirm_required` | add `--confirm-production`, after checking `database:` |
| `file_store_required` | production without `FILE_STORE=blob` and `BLOB_READ_WRITE_TOKEN`: set both and rerun; nothing was deleted |
| `file_store_unavailable` | the file store or `getDeps()` cannot be used from this shell (see Before you start): fix the settings and rerun; nothing was deleted |
| `open_orders`, `staff_account` | refusals, above |

Exit codes: 0 done; 1 a usage or precondition failure (every code above except the two refusals);
2 refused by the rules (`open_orders`, `staff_account`); 3 an unexpected error, where the result may
be unknown (next paragraph).

- The database part of an erase is one transaction: it either did everything or nothing (the
  prescription files are deleted after it commits, one by one). If the command fails with an error
  other than the codes above (exit 3), the result may be unknown: a lost connection can happen
  after the database committed. Run `pnpm -s privacy list`. If the request is still listed, the
  erase did not commit: run it again. If it is no longer listed, it **closed, as erased or as
  refused** (an unknown result can also be a committed refusal such as `open_orders`). Find out
  which before you tell the customer anything, by the request's own state and the audit trail
  (`MONGODB_URI` and `MONGODB_DB` as above):

  ```
  mongosh "$MONGODB_URI" --quiet --eval 'const d = db.getSiblingDB(process.env.MONGODB_DB); printjson(d.privacy_requests.findOne({ _id: ObjectId("<requestId>") }, { status: 1, reason: 1, userId: 1 })); printjson(d.audit_logs.find({ action: { $in: ["privacy.erase", "privacy.refuse"] }, "target.type": "user", "target.id": "<userId>" }, { action: 1, at: 1, meta: 1 }).toArray())'
  ```

  Status `done` with a `privacy.erase` row means erased (its prescription files, if any, were not
  deleted here and the hourly sweep removes them); `refused` with a `privacy.refuse` row means
  refused, and `reason` says why.
- A prescription file that could not be deleted is logged by error name only and the sweep removes
  it; the printed `files:` count is lower than `prescriptions:`.
- An erase cannot be undone. There is no restore: do not run it on a hunch.

Tests: `pnpm exec vitest run --project int tests/int/privacy-erase.test.ts`.
