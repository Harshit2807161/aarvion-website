import { config } from "zod/v4/core";

/**
 * Keeps Zod from probing for `eval` on the admin pages. Their CSP has no `'unsafe-eval'`; Zod 4
 * tries `new Function("")` when it builds its first object schema and catches the refusal, but the
 * browser still reports a `securitypolicyviolation`. With `jitless` set the probe is skipped and
 * Zod uses its plain parser, which is all a form's few fields need. The setting lives on
 * `globalThis`, so it covers every copy of Zod in the page.
 *
 * `admin-gate.tsx` (the admin layout's client root, loaded before any page's client code) imports
 * this FIRST, because the probe runs when a schema is built and its answer is cached.
 * `zod-jitless.test.ts` pins that and the effect; the store has no such switch (it would cost the
 * store's first load about 5 kB): `src/components/zod-store-guard.test.ts` keeps the store's
 * client code from building a schema at all.
 */
config({ jitless: true });
