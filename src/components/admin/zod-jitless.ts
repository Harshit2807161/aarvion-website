import { z } from "zod";

/**
 * Keeps Zod from probing for `eval`. The admin pages' CSP has no `'unsafe-eval'`; Zod 4 tries
 * `new Function("")` the first time an object schema is built and catches the refusal, but the
 * browser still reports a `securitypolicyviolation`. With `jitless` set the probe is skipped and
 * Zod uses its plain parser, which is all a form's few fields need.
 *
 * Import this FIRST in any admin component that imports a module building Zod schemas (today
 * `@/server/admin/rules`): the probe runs when the schema is built, so this has to run before it
 * (`zod-jitless.test.ts` checks the order). It sets a setting of the client bundle's copy of Zod;
 * the server's copy is not touched.
 */
z.config({ jitless: true });
