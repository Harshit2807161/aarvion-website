import type { Page } from "@playwright/test";

export type CspViolation = { directive: string; blocked: string };

/**
 * Records every `securitypolicyviolation` the page fires, across client and full navigations.
 * Await it BEFORE `page.goto`; call the returned function at any time (it is synchronous) to read
 * what has been recorded so far. An empty list is the pass condition, so a test using it should
 * also prove the watcher can fail: see the positive control in `e2e/headers.spec.ts`.
 *
 * An init script (so it is in place before any page script runs) listens on `document` and pushes
 * into `window.__csp` and, through an exposed binding, into a Node-side list that survives full
 * document navigations (a sign-in that ends in `location.assign`, say).
 */
export async function watchCspViolations(page: Page): Promise<() => CspViolation[]> {
  const seen: CspViolation[] = [];
  await page.exposeFunction("__cspReport", (v: CspViolation) => void seen.push(v));
  await page.addInitScript(() => {
    const w = window as unknown as {
      __csp: { directive: string; blocked: string }[];
      __cspReport: (v: { directive: string; blocked: string }) => void;
    };
    w.__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      const v = { directive: e.violatedDirective, blocked: e.blockedURI || "inline" };
      w.__csp.push(v);
      w.__cspReport(v);
    });
  });
  return () => [...seen];
}
