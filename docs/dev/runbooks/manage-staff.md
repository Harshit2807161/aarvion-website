# Runbook: manage staff with `pnpm staff`

Staff roles (`pharmacist`, `operations`, `admin`), suspensions and staff profiles change **only**
through `pnpm staff` (`scripts/staff.ts` on `src/server/admin/staff.ts`). The admin Staff page is
read-only by design. Never edit `users.role`, `users.status` or `users.staff` by hand: the command
writes the audit row (`staff.role`, `staff.status`, `staff.profile`, actor `system`) in the same
transaction, revokes the person's sessions after the commit, and refuses to leave the store with
no active admin.

**Planned for Vercel.** Nothing is deployed yet. The commands run in the integration tests
(`tests/int/admin-staff.test.ts`) against a local replica set; the Vercel and Atlas steps are
**not verified here**.

## Before you start

- Run it from a checkout of `main` with dependencies installed (`pnpm install`).
- Point it at the right database. It reads `MONGODB_URI` and `MONGODB_DB` from the environment
  (or `.env.local`). Export them for the one scope you mean, in this shell only:
  `export MONGODB_URI='…' MONGODB_DB=aarvion_prod` (Production) or `MONGODB_DB=aarvion_preview`
  (Preview). Never paste the URI into a file in the repo, a PR or a chat.
- Use `pnpm -s staff …` (`--silent`): without it pnpm echoes the whole command line, phone or
  email included, before running it. The command itself prints only user ids, roles and a
  masked identifier (`+91******3210`, `a***@e***.com`), and never a name or registration number.
- `--id` is an email if it contains `@`, otherwise an Indian mobile number (`+919876543210`,
  `98765 43210` and `09876543210` all work).
- On failure it prints one error code on stderr and exits 1 (table at the end).

## Create the first admin (once per database)

Do this on each database (`aarvion_preview`, `aarvion_prod`) after `pnpm db:indexes` and
`pnpm seed`, before anyone needs the admin pages.

1. `pnpm -s staff grant --id owner@example.com --role admin --name "Owner Name"`
   It prints `created <userId> (o***@e***.com) role:admin` for a new person, or `updated …` if
   they already shopped with that email or phone. A new user has no verified email or phone yet.
2. The owner signs in on the site with that email (or phone) and the OTP. The login is a staff
   session (30 minutes idle, 12 hours absolute), and `/admin` opens.
3. Check: `pnpm -s staff list` shows the id with `admin  active`.
4. Grant a second admin the same way soon: the last active admin can never be demoted or
   suspended (`last_admin`), so with one admin you cannot hand over.

## Grant a pharmacist with a registration number

`pnpm -s staff grant --id +919876543210 --role pharmacist --name "Asha Rao" --reg-no "DL/12345"`

- A pharmacist can approve or reject prescriptions (`rx.decide`) only with a registration number.
  The number is 3 to 32 letters, digits, spaces or `. / -`.
- Changing an existing staff member's role keeps their name and registration number unless you
  pass `--name`, `--reg-no` or `--no-reg-no`. A role change signs them out everywhere; they sign
  in again to get the new role.
- `--role operations` (orders, queues, returns, notifications) and `--role admin` (everything)
  work the same way; a registration number is optional for them.

## Change a name or registration number

`pnpm -s staff profile --id +919876543210 --name "Asha Rao" --reg-no "DL/67890"`

`--no-reg-no` clears the number (the pharmacist can then no longer decide prescriptions). Leaving
both out keeps the stored number. It does not sign them out: the next request reads the new
profile. The audit row records only whether a number is set.

## Suspend a leaver (and reinstate)

1. `pnpm -s staff suspend --id leaver@example.com`. Their sessions are revoked at once, and a
   later sign-in is refused with `account_suspended`.
2. Optional, once they will not return: `pnpm -s staff grant --id leaver@example.com --role customer`
   removes the staff role (the profile stays for the audit trail).
3. `pnpm -s staff reinstate --id …` lifts a suspension; it signs no one out and they sign in
   again as usual.

## Error codes

| Code | Meaning |
| --- | --- |
| `bad_usage` | unknown command or flag, or both `--reg-no` and `--no-reg-no` (usage is printed) |
| `bad_identifier` | `--id` is neither a valid email nor an Indian mobile number |
| `bad_role` | `--role` is not `pharmacist`, `operations`, `admin` or `customer` |
| `name_required` | a new staff member needs `--name`, and `profile` always does |
| `bad_profile` | the name or registration number fails the rules above |
| `not_found` | no user has that email or phone (`suspend`, `reinstate`, `profile`) |
| `last_admin` | the change would leave no active admin; grant another admin first |
| any other name (e.g. `MongoServerSelectionError`) | the database is unreachable or refused the write; nothing was changed unless `pnpm -s staff list` shows it |

## Afterwards

No code change, so no CHANGELOG line. Note the date, scope and user id (not the phone or email)
in your operations log. The audit trail (`audit_logs`, actions `staff.*`) has the full record.
