import type { Db, IndexDescription } from "mongodb";
import { isMockForbidden } from "../providers/guard.ts";

export type NamedIndex = IndexDescription & { name: string };

const registry = new Map<string, NamedIndex[]>();

/** Modules register the indexes their collection needs; `ensureIndexes` applies them. */
export function registerIndexes(collection: string, specs: NamedIndex[]): void {
  const current = registry.get(collection) ?? [];
  const next = [...current];
  for (const spec of specs) {
    if (typeof spec.name !== "string" || spec.name === "") {
      throw new Error(`Index on "${collection}" needs an explicit name`);
    }
    const prior = next.find((s) => s.name === spec.name);
    if (!prior) {
      next.push(spec);
    } else if (JSON.stringify(prior) !== JSON.stringify(spec)) {
      throw new Error(`Index "${spec.name}" is already registered on "${collection}"`);
    }
  }
  registry.set(collection, next);
}

export function getRegisteredIndexes(collection: string): readonly NamedIndex[] {
  return registry.get(collection) ?? [];
}

/** Every collection a module has registered, sorted: the data inventory is checked against it. */
export function getRegisteredCollections(): string[] {
  return [...registry.keys()].sort();
}

export function resetIndexRegistryForTests(): void {
  registry.clear();
}

/**
 * Replaced indexes that block their replacement: MongoDB refuses a second TTL on the same key
 * (IndexOptionsConflict). Reviewed by hand; one is dropped only while it is exactly this.
 */
const SUPERSEDED = [
  { collection: "privacy_requests", name: "closedAt_ttl", key: { closedAt: 1 }, ttl: 94_672_800 },
] as const;

/** Idempotent: drops the `SUPERSEDED` indexes, then creates only what is missing. */
export async function ensureIndexes(
  db: Db,
): Promise<{ collection: string; created: string[]; dropped: string[] }[]> {
  // Dev-only collections (`dev_outbox`, `dev_fake_gateway`) are never created where mocks are
  // forbidden. Decided here, when it runs, not when the module loads.
  const skipDev = isMockForbidden();
  const snapshot = [...registry.entries()]
    .filter(([name]) => !(skipDev && name.startsWith("dev_")))
    .map(([name, specs]) => [name, [...specs]] as const);
  const results: Awaited<ReturnType<typeof ensureIndexes>> = [];

  for (const [collection, specs] of snapshot) {
    const existing = new Set<string>();
    const dropped: string[] = [];
    try {
      for (const idx of await db.collection(collection).indexes()) {
        if (idx.name) existing.add(idx.name);
        const old = SUPERSEDED.find((s) => s.collection === collection && s.name === idx.name);
        if (old && keyString(idx.key) === keyString(old.key) && idx.expireAfterSeconds === old.ttl)
          dropped.push(old.name);
      }
    } catch (err) {
      // NamespaceNotFound: the collection does not exist yet; createIndexes will make it.
      if ((err as { code?: number }).code !== 26) throw err;
    }
    for (const name of dropped) {
      try {
        await db.collection(collection).dropIndex(name);
      } catch (err) {
        // IndexNotFound: a run at the same time dropped it first.
        if ((err as { code?: number }).code !== 27) throw err;
      }
    }
    const missing = specs.filter((s) => !existing.has(s.name));
    if (missing.length > 0) {
      await db.collection(collection).createIndexes(missing);
    }
    results.push({ collection, created: missing.map((s) => s.name), dropped });
  }
  return results;
}

export type IndexDrift = {
  collection: string;
  name: string;
  problem: "missing" | "options_differ" | "key_differs" | "unregistered";
  detail: string;
};

/** Key order matters to MongoDB, so a key is its ordered `[field, direction]` pairs. */
const keyString = (key: unknown) => JSON.stringify(Object.entries((key ?? {}) as object));

/** JSON with object keys sorted, so two equal filters compare equal whatever their key order. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, v]) => [k, canonical(v)]),
    );
  }
  return value;
}

/** The options `findIndexDrift` compares, with MongoDB's defaults (unique, sparse: false) filled in. */
function comparedOptions(spec: {
  unique?: boolean;
  sparse?: boolean;
  expireAfterSeconds?: number;
  partialFilterExpression?: unknown;
}) {
  return {
    unique: spec.unique === true,
    sparse: spec.sparse === true,
    expireAfterSeconds: spec.expireAfterSeconds,
    partialFilterExpression: canonical(spec.partialFilterExpression),
  };
}

/**
 * Compares the live indexes of every registered collection with the registry, by name, and reports
 * each difference. It writes nothing. `ensureIndexes` creates only what is missing by name, so a
 * changed `unique`, TTL or partial filter under an old name never lands; this is how that is seen
 * (`pnpm db:indexes --check`). Compared: `key`, `unique`, `partialFilterExpression`,
 * `expireAfterSeconds` and `sparse`. The built-in `_id_` is ignored, an index on a registered
 * collection that nothing registers is `unregistered`, and collections nobody registers are not
 * looked at. Dev-only `dev_*` collections are skipped where mocks are forbidden, like `ensureIndexes`.
 */
export async function findIndexDrift(db: Db): Promise<IndexDrift[]> {
  const skipDev = isMockForbidden();
  const drift: IndexDrift[] = [];
  const collections = [...registry.entries()]
    .filter(([name]) => !(skipDev && name.startsWith("dev_")))
    .sort(([a], [b]) => (a < b ? -1 : 1));

  for (const [collection, specs] of collections) {
    let live: Awaited<ReturnType<ReturnType<Db["collection"]>["indexes"]>> = [];
    try {
      live = await db.collection(collection).indexes();
    } catch (err) {
      if ((err as { code?: number }).code !== 26) throw err; // no collection yet: all missing
    }
    const byName = new Map(
      live.filter((i) => i.name && i.name !== "_id_").map((i) => [i.name!, i]),
    );

    for (const spec of specs) {
      const found = byName.get(spec.name);
      byName.delete(spec.name);
      if (!found) {
        drift.push({
          collection,
          name: spec.name,
          problem: "missing",
          detail: "not in the database",
        });
        continue;
      }
      if (keyString(found.key) !== keyString(spec.key)) {
        drift.push({
          collection,
          name: spec.name,
          problem: "key_differs",
          detail: `database ${keyString(found.key)}, registry ${keyString(spec.key)}`,
        });
        continue;
      }
      const have = comparedOptions(found);
      const want = comparedOptions(spec);
      const differing = (Object.keys(want) as (keyof typeof want)[]).filter(
        (k) => JSON.stringify(have[k]) !== JSON.stringify(want[k]),
      );
      if (differing.length > 0) {
        drift.push({
          collection,
          name: spec.name,
          problem: "options_differ",
          detail: differing
            .map(
              (k) =>
                `${k}: database ${JSON.stringify(have[k])}, registry ${JSON.stringify(want[k])}`,
            )
            .join("; "),
        });
      }
    }
    for (const name of [...byName.keys()].sort()) {
      drift.push({
        collection,
        name,
        problem: "unregistered",
        detail: "in the database, not registered",
      });
    }
  }
  return drift;
}
