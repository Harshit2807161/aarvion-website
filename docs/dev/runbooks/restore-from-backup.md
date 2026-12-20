# Runbook: restore the database from the hourly backup

Every hour, at minute 7, the store copies its database into one encrypted file (an "archive") in
its own private Vercel Blob store (`aarvion-backups-prod`, not the prescription store), under
`backups/db/`, and deletes archives older than 7 days. Atlas
setup, alerts and the Atlas restore are in [back-up-and-restore.md](back-up-and-restore.md).

## Which copy to use

| You need | Use |
| --- | --- |
| Data from the last hour or two (a bad script, a mistaken bulk change) | **this backup**: the newest archive from before the mistake is at most an hour old |
| Everything as it was yesterday or earlier, on Atlas Flex | either; Atlas's daily snapshot also has the indexes and the collections this backup leaves out |
| A point to the second (dedicated Atlas tier with Continuous Cloud Backup) | Atlas point-in-time restore |
| Atlas itself is gone or locked | **this backup**: it lives outside Atlas |
| A prescription file | neither: files live only in Blob and are never copied |

## What is in an archive

Every collection holding a record the store must not lose (orders, prescription records, users,
carts, notifications, privacy requests, enquiries, order-number counters, audit logs, the catalogue,
payment event ids and the staff fence), each document exactly as stored, with a header holding the
time, the count per collection and a SHA-256 checksum. Left out: sessions (everyone signs in again;
a restore must not revive a signed-out session), sign-in codes, rate limits, unfinished uploads,
the file sweep's bookmark, the dev-only collections and the indexes (`restore` creates them). The
lists and the reasons are `BACKUP_COLLECTIONS` and `NOT_BACKED_UP` in
`src/server/backup/backup.ts`; a test fails if a new collection is in neither.

The archive is AES-256-GCM encrypted with `BACKUP_KEY`. Without that key nobody can read it, us
included: keep a copy of the Production key in the owner's password manager, not only in Vercel.
After a key change, older archives still need the old key for their 7 days.

## What you need

- A checkout of the repo with `pnpm install` done.
- In your shell (never in a file in the repo): `BACKUP_KEY` (Production's value), and either the
  backup store's `BACKUP_BLOB_READ_WRITE_TOKEN`, or an archive downloaded from the Vercel dashboard
  (Storage, `aarvion-backups-prod`, `backups/db/`) to pass with `--file`.
- For `restore`: `MONGODB_URI` of the cluster to restore into, and a **new, empty database** name
  (for example `aarvion_restore_0105`). Close the shell afterwards.

## Step by step

1. **Stop the damage.** Stop the script, or roll back the deploy
   ([deploy-to-production.md](deploy-to-production.md#8-roll-back)). Note the time of the mistake
   in UTC (`date -u`).
2. **List the archives:** `pnpm -s backup list`. Each line is the time (UTC), the size and the name.
3. **Check the one before the mistake:** `pnpm -s backup verify --at 2026-12-19T05:00:00Z` picks
   the newest archive at or before that time (or `--at latest`). It prints `ok:` and the count per
   collection. `wrong_key` means another `BACKUP_KEY`; `tampered`, `checksum_mismatch` or
   `count_mismatch` mean the file is damaged: try the archive before it.
4. **Restore into a new database:**
   `pnpm -s backup restore --at 2026-12-19T05:00:00Z --to aarvion_restore_0105`. It refuses a
   database that already holds data (`target_not_empty`; `--replace` empties the backed-up
   collections first) and `aarvion_prod` (`production_confirm_required`; see step 7). `--replace`
   is not atomic: it deletes, then inserts. If it fails partway, run the same command again.
   Rather than replacing a database in use, restore into a new name and switch `MONGODB_DB` to it.
5. **Look at what came back** with `mongosh` or Atlas's Data Explorer: the orders or documents you
   lost, and the counts.
6. **Re-apply later erasures.** Accounts erased after the archive's time are back in the copy. For
   each `privacy.erase` row in the live `audit_logs` after that time, delete that user's data from
   the copy again ([handle-a-privacy-request.md](handle-a-privacy-request.md) lists what an erase
   deletes) before copying anything back.
7. **Copy back only what was lost**, collection by collection, with `mongodump` and
   `mongorestore` (as in [back-up-and-restore.md](back-up-and-restore.md#3-restore-when-data-was-lost),
   step 5). Restoring over `aarvion_prod` as a whole (`--to aarvion_prod --replace
   --confirm-production`) removes every order placed since the archive: only when the live data is
   wrong throughout, with the site in maintenance.
8. Run `pnpm db:indexes --check` against `aarvion_prod`, drop the scratch database, and write down
   what happened and what was restored in the launch issue.

## Restore drill (once after launch, then every 6 months)

1. The day after launch, run `pnpm -s backup list`: there should be one archive per hour.
2. `pnpm -s backup verify --at latest`, and compare the counts with Atlas (orders, users).
3. Restore it into `aarvion_restore_drill`, time it, open a recent order in it, then drop the
   database.
4. Record the date, how long it took and who did it in the launch issue.

## If the job is not running

- No archive for over an hour: look in the Vercel logs for `backup skipped` (`no_key` or
  `no_store`: no `BACKUP_KEY` or `BACKUP_BLOB_READ_WRITE_TOKEN`) or
  `route error` (`EnvError` for a malformed key), and check the project's Cron Jobs tab.
- `backup snapshot unavailable` (a warning): the cluster refused a snapshot read, so each
  collection was read on its own; the header says `per_collection`. Still a usable copy, but a
  write during the run can show in one collection and not another. A refusal after 30 s is not
  retried (a second export could pass the time limit): that hour has no archive.
- `backup large` (a warning): the archive is built in memory; past 50 MB of raw data or a 10 MB
  archive, ask a developer to stream it (handoff).
- `backup prune failed`: an old archive could not be deleted; the next run tries again. If it
  keeps failing, delete archives older than 7 days by hand in the Blob dashboard (only under
  `backups/db/`).
- Run it by hand: `curl -H "Authorization: Bearer $CRON_SECRET" https://<host>/api/cron/backup`.
