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
  `read -rs MONGODB_URI && export MONGODB_URI MONGODB_DB=aarvion_prod` (Production) or
  `MONGODB_DB=aarvion_preview` (Preview); `read -rs` keeps the URI out of shell history. Never
  paste the URI into a file in the repo, a PR or a chat.
- Every run prints `database: <name>` on stderr first (the name only, never the URI). If it says
  `aarvion` you forgot `MONGODB_DB`: stop, nothing was written to the database you meant.
- A write to production (`aarvion_prod`, or any scope where mocks are refused) also needs
  `--confirm-production`; without it the command stops with `production_confirm_required` before
  touching the database. `list` needs no flag.
- Use `pnpm -s staff …` (`--silent`): without it pnpm echoes the whole command line, phone or
  email included, before running it. The command itself prints only user ids, roles and a
  masked identifier (`+91******3210`, `a***@e***.com`), and never a name or registration number.
- `--id` is an email if it contains `@`, otherwise an Indian mobile number (`+919876543210`,
  `98765 43210` and `09876543210` all work).
- On failure it prints one error code on stderr and exits 1 (table at the end).

## Create the first admin (once per database)

Do this on each database (`aarvion_preview`, `aarvion_prod`) after `pnpm db:indexes` and
`pnpm seed`, before anyone needs the admin pages.

1. `pnpm -s staff grant --id owner@example.com --role admin --name "Owner Name" --confirm-production`
   (drop `--confirm-production` on Preview)
   It prints `created <userId> (o***@e***.com) role:admin` for a new person, or `updated …` if
   they already shopped with that email or phone. A new user has no verified email or phone yet.
2. The owner signs in on the site with that email (or phone) and the OTP. While SMS is off
   (`SMS_PROVIDER=none`) always grant by **email**: a phone-only staff account cannot sign in, and
   `grant` refuses a phone for a staff role (`phone_sign_in_off`). The login is a staff
   session (30 minutes idle, 12 hours absolute), and `/admin` opens the dashboard. A
   granted user skips sign-up, so no name or consent is collected from staff at first login.
3. Check: `pnpm -s staff list` shows the id with `admin  active`.
4. Grant a second admin the same way soon: the last active admin can never be demoted or
   suspended (`last_admin`), so with one admin you cannot hand over. A typo'd identifier still
   counts as an admin, so before demoting yourself check the other admin's `last-login` in
   `list` is not `never`.

## Grant a pharmacist with a registration number

`pnpm -s staff grant --id +919876543210 --role pharmacist --name "Asha Rao" --reg-no "DL/12345"`

- A pharmacist can approve or reject prescriptions (`rx.decide`) only with a registration number;
  a pharmacist granted without one gets a `note: reg-no:none` line on stderr.
  The number is 3 to 32 letters, digits, spaces or `. / -`.
- Changing an existing staff member's role keeps their name and registration number unless you
  pass `--name`, `--reg-no` or `--no-reg-no`. A role change signs them out everywhere; they sign
  in again to get the new role.
- `--role operations` (orders, queues, returns, notifications) and `--role admin` (everything)
  work the same way. An admin decides prescriptions too, with no registration number: the decision
  records their name and role, and a number only if one is set.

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
| `bad_usage` | unknown command or flag, a missing `--id`, or both `--reg-no` and `--no-reg-no` (usage is printed) |
| `production_confirm_required` | a write to the production database without `--confirm-production`; nothing was written |
| `bad_identifier` | `--id` is neither a valid email nor an Indian mobile number |
| `bad_role` | `--role` is not `pharmacist`, `operations`, `admin` or `customer` |
| `name_required` | a new staff member needs `--name`, and `profile` always does |
| `bad_profile` | the name or registration number fails the rules above |
| `not_found` | no user has that email or phone (`suspend`, `reinstate`, `profile`) |
| `last_admin` | the change would leave no active admin; grant another admin first |
| `phone_sign_in_off` | `grant` to a staff role with a phone `--id` while SMS is off (`SMS_PROVIDER=none`): a phone cannot sign in, so grant by email. Nothing was written; `--role customer` still works |
| any other name (e.g. `MongoServerSelectionError`) | the database was unreachable or a step failed. Run `pnpm -s staff list` to see the state: the role or status may have changed even though the command failed, because sessions are revoked only after the change commits. If `list` shows the new role or status, the change stands; if the person still needs signing out, run `db.sessions.deleteMany({ userId: ObjectId("<id>") })` in mongosh against that database (their next request is refused anyway, since the role and status are read fresh) |

## Afterwards

No code change, so no CHANGELOG line. Note the date, scope and user id (not the phone or email)
in your operations log. The audit trail (`audit_logs`, actions `staff.*`) has the full record.
