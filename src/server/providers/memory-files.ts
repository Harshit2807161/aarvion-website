import {
  assertListLimit,
  assertListPrefix,
  assertSafeKey,
  assertStoredType,
  assertWithinCap,
  FileExistsError,
  pageOfSortedKeys,
} from "./file-keys.ts";
import type { FileStore } from "./types.ts";

/**
 * Per-process store for tests and e2e. Refused on Vercel and in production (deps.ts). `now`
 * stamps each put's `uploadedAt` for `list`; its `new Date()` default is the one clock read
 * allowed under src/server outside `getDeps().now`, because this store is a test fake.
 */
export function createMemoryFiles(opts?: { now?: () => Date }): FileStore {
  const now = opts?.now ?? (() => new Date());
  const store = new Map<string, { body: Uint8Array; contentType: string; uploadedAt: Date }>();
  return {
    kind: "memory",
    async put(path, body, contentType) {
      assertSafeKey(path);
      assertStoredType(contentType);
      if (store.has(path)) throw new FileExistsError();
      store.set(path, { body: body.slice(), contentType, uploadedAt: now() });
    },
    async get(path, opts) {
      assertSafeKey(path);
      const hit = store.get(path);
      if (!hit) return null;
      assertWithinCap(hit.body.byteLength, opts?.maxBytes);
      return { body: hit.body.slice(), contentType: hit.contentType };
    },
    async delete(path) {
      assertSafeKey(path);
      store.delete(path);
    },
    async list(prefix, { cursor, limit }) {
      assertListPrefix(prefix);
      assertListLimit(limit);
      const sorted = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
      const page = pageOfSortedKeys(sorted, cursor, limit);
      return {
        items: page.keys.map((key) => ({ key, uploadedAt: new Date(store.get(key)!.uploadedAt) })),
        cursor: page.cursor,
      };
    },
  };
}
