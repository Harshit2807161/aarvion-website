# Runbook: back up, restore and alert

The production database (`aarvion_prod`) holds records the law makes Aarvion keep: orders (GST
and sales records) and the prescriptions they reference (dispensing records). The erase and the
retention job keep exactly those ([handle-a-privacy-request.md](handle-a-privacy-request.md)), so
losing them is not recoverable from anywhere else. This page is the owner's setup before launch
(H16 I3), the restore drill, and who hears about errors.

Besides Atlas, the store backs itself up every hour into private Blob storage (encrypted, kept 7
days): [restore-from-backup.md](restore-from-backup.md). Everything else here is not code: Atlas and Vercel are configured by hand by whoever holds those
accounts. Atlas and Vercel change their plans and menus; check their current docs for the exact
clicks, and correct this page when they differ.

## 1. Choose a backup tier (owner, before launch)

Pick the production cluster's tier in Atlas (Mumbai, owner gate G4) with backups in mind:

| Tier | What Atlas keeps | Enough? |
| --- | --- | --- |
| Free (M0) | no backup | **No.** Never run production on it. |
| Flex | one snapshot a day, at most two kept; restore only from those snapshots | Only together with the store's own hourly backup to Blob ([restore-from-backup.md](restore-from-backup.md)), which cuts the loss to about an hour and keeps 7 days outside Atlas. |
| Dedicated (M10 or above) with **Continuous Cloud Backup** | scheduled snapshots plus the oplog, so a restore can go to any second in the restore window (point-in-time restore) | **Recommended.** A mistaken script can be undone to the second before it ran. |

Then, in the cluster's Backup settings:

1. Turn on Cloud Backup and **Continuous Cloud Backup** (point-in-time restore). Set the restore
   window (at least 2 days; 7 is a good default).
2. Set the snapshot retention. How long snapshots are kept is a legal call: a snapshot holds
   personal data after an erase deleted it from the live database. The privacy policy says
   backups keep deleted data at most 7 days (`BACKUP_RETENTION_DAYS`, for the lawyer to confirm,
   handoff row 53): keep Atlas snapshots no longer than that.
3. Keep snapshots in the Mumbai region (the same residency call as the cluster and the Blob store,
   G5).
4. The Preview database needs no backup: it holds test data only.

Vercel Blob (the prescription files) has no snapshot or restore. A deleted file is gone. Only the
app deletes files (the sweep, the retention job and the erase, each with an audit row or a log
line), so do not delete from the Blob dashboard by hand.

## 2. Before any risky hand-run command

Run these first whenever you are about to touch `aarvion_prod` by hand: a `mongosh` command (the
index drops in [deploy-to-production.md](deploy-to-production.md#3-database)),
`pnpm catalogue:migrate --confirm-production`, or anything not in a runbook.

1. Note the time in UTC (`date -u`). With point-in-time restore, that is your restore point.
2. On Flex, or if in doubt, take an on-demand snapshot first (Backup, Take Snapshot Now; Flex
   cannot: run the backup cron by hand instead, `curl -H "Authorization: Bearer $CRON_SECRET"
   https://<host>/api/cron/backup`, and check `pnpm -s backup list` shows the new archive).
3. Run the read-only `--check` form first where one exists.

## 3. Restore (when data was lost)

Atlas **erases everything on the target cluster** before it restores into it. Never restore over
`aarvion_prod` as a first step.

1. Stop the damage: if a script is still running, stop it. If the app itself is writing bad data,
   roll back the deployment ([deploy-to-production.md](deploy-to-production.md#8-roll-back)).
2. Create a scratch cluster in the same project (any dedicated tier; delete it afterwards).
3. Restore into the scratch cluster: Backup, Restore, choose the snapshot or the point in time
   (the UTC time from step 2 above, a few seconds before the mistake), target the scratch cluster.
4. Connect to the scratch cluster and check the data you lost is there (counts of `orders`,
   `prescriptions`, `audit_logs`, and the documents you care about).
5. Copy back only what was lost, collection by collection, with `mongodump` from the scratch
   cluster and `mongorestore` into `aarvion_prod` (without `--drop` unless the whole collection
   was lost). Orders and prescriptions written after the restore point stay as they are.
6. Run `pnpm db:indexes --check` against `aarvion_prod`; it must be clean.
7. Write down what happened, what was restored and from when, in the launch issue or a new one.
   A restore must never bring back a customer's erased data: if you copied back `users`,
   `sessions`, `carts`, `notifications`, `enquiries` or `prescriptions`, look in `audit_logs` for
   `privacy.erase` rows after the restore point and delete what the erase deleted for those users
   again ([handle-a-privacy-request.md](handle-a-privacy-request.md) lists what it deletes).
8. Delete the scratch cluster.

Restoring the whole cluster to a point in time (target: `aarvion_prod` itself) is the last resort:
it also removes every order placed after that point. Take it only when the live data is wrong
throughout, and put the site in maintenance first.

## 4. Restore drill (once before launch, then once a year)

Do this on the production cluster before launch, with the seeded catalogue and a few test
orders in it, so the first real restore is not the first try:

1. Restore the latest snapshot, then a point in time an hour ago, into a scratch cluster
   (section 3, steps 2–4).
2. Time it, and check `products`, `orders` and `audit_logs` counts match what you expect.
3. Delete the scratch cluster, and record the date, how long it took and who did it in the launch
   issue.

## 5. Alerts and who reads them

Vercel keeps runtime logs only for a short time, and production CSP violations are not reported
anywhere (ruling: no CSP report endpoint in v1). Someone has to see errors while they matter.
Choose at least one of these before launch and name the person:

1. **A Vercel log drain** (or Vercel's own alerting, if the plan has it) to a log service that can
   alert. Alert on any line with `"level":"error"`. Every server log line is one JSON object
   (`src/server/log.ts`) with no personal data, so the drain receives only shapes and ids. The
   events that need a person soonest:
   - money: `refund failed`, `refund blocked`, `refund unconfirmed`, `payment mismatch`,
     `late payment refund`, `return refund threw`, `staff cancel refund threw`;
   - messages: `notify` (an SMS or email that died), `otp delivery failed`;
   - files and privacy: `rx sweep failed`, `rx file cleanup failed`, `erase file delete failed`,
     `retention file delete failed`, `retention audit failed`, `audit write failed`;
   - anything with event `route error` or `reconcile`.
2. **Atlas alerts** (Project, Alerts): send them to a named person's email or phone, not only the
   project owner's. At least: host down, replication lag, disk over 80 %, and a backup or restore
   failure.
3. **A named daily reader** of `/admin/queues` (payment mismatches, refunds, returns, COD,
   Rx lapsed), `/admin/notifications` (failed messages) and `/admin/enquiries`, if no drain is set
   up yet. Write their name in the launch issue.

Vercel's uptime and function error-rate graphs are on the project's Observability tab; check them
in the first week together with the OTP volume and 429s
([deploy-to-production.md](deploy-to-production.md#6-smoke)).
