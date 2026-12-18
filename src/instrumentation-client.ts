import { config } from "zod/v4/core";

/**
 * Runs in the browser before the app's own code, on every page (Next's client instrumentation
 * hook). It keeps Zod from probing for `eval`: Zod 4 tries `new Function("")` when it builds its
 * first object schema and catches the refusal, but the store's and the admin's CSP have no
 * `'unsafe-eval'`, so the browser still reports a `securitypolicyviolation` for it. With `jitless`
 * set the probe is skipped and Zod uses its plain parser, which is all a form's few fields need.
 *
 * The probe runs when a schema is BUILT and the answer is cached, so the switch has to be set
 * before any module that builds one is evaluated: that is why it is here and not in a component.
 * The setting lives on `globalThis`, so it covers every copy of Zod in the page. Server code is
 * not touched (this file is not loaded there). `src/instrumentation-client.test.ts` pins it and
 * `e2e/admin.spec.ts` watches the real pages.
 */
config({ jitless: true });
