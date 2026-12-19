# Database decisions

## Indexes

- Indexes are registered in code (`registerIndexes`) and applied by `pnpm db:indexes`
  (`ensureIndexes`), which only creates indexes that are missing by name.
- **Rename, never change in place.** `ensureIndexes` matches on index name, so
  changing an index's keys or options under the same name reports "up to date" and
  changes nothing. To change an index, give it a new name and drop the old one in a
  later release. A new TTL on the **same key** cannot wait: MongoDB refuses it beside the old one
  (`IndexOptionsConflict`), so list the old index in `SUPERSEDED` (`src/server/db/indexes.ts`) and
  `ensureIndexes` drops it first, only while its key and TTL are exactly the reviewed ones (D1). Unique constraints and TTLs must never silently fail to land.
- **Drift detection** (H11): `pnpm db:indexes --check` writes nothing and exits 1 when a live
  index differs from the registry (`findIndexDrift`). It compares, by name, `key`, `unique`,
  `partialFilterExpression`, `expireAfterSeconds` and `sparse`, and reports `missing`,
  `key_differs`, `options_differ` or `unregistered` (an index on a registered collection that
  nothing registers). `_id_` is ignored, collections nobody registers are not looked at, and
  `dev_*` collections are skipped where mocks are forbidden, like `ensureIndexes`. Run it before
  and after every deploy (the H5 runbook's step 3). The fix for `options_differ` or `key_differs`
  is still rename-and-drop: the check only makes the silent case loud.
- TTL expiry is not a security boundary: MongoDB deletes expired documents about
  every 60 seconds, so OTP, session and rate-limit expiry must also be checked in code.
