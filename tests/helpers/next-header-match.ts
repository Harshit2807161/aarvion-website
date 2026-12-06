import { createRequire } from "node:module";

/**
 * Applies `next.config.ts` `headers()` rules to a path the way Next 16.4 does, using Next's own
 * matcher with the options `filesystem.js` `buildCustomRoute("header", …)` passes: `strict`,
 * `removeUnnamedParams`, an optional trailing slash (`modifyRouteRegex`), case-insensitive. A
 * later matching rule overrides an earlier one with the same key, as in `resolve-routes.js`.
 * Tests only: these are Next internals, pinned by the exact `next` version in the lockfile.
 */
const require = createRequire(import.meta.url);
const { getPathMatch } = require("next/dist/shared/lib/router/utils/path-match") as {
  getPathMatch: (source: string, opts: object) => (path: string) => false | Record<string, unknown>;
};
const { modifyRouteRegex } = require("next/dist/lib/redirect-status") as {
  modifyRouteRegex: (regex: string) => string;
};

export type HeaderRule = { source: string; headers: { key: string; value: string }[] };

export function nextMatcher(source: string): (path: string) => false | Record<string, unknown> {
  return getPathMatch(source, {
    strict: true,
    removeUnnamedParams: true,
    regexModifier: (r: string) => modifyRouteRegex(r),
  });
}

/** Every matching rule's headers for `path`, in rule order, with the params each match produced. */
export function matchingRules(
  rules: HeaderRule[],
  path: string,
): { rule: HeaderRule; params: Record<string, unknown> }[] {
  return rules.flatMap((rule) => {
    const params = nextMatcher(rule.source)(path);
    return params ? [{ rule, params }] : [];
  });
}

/** Key (lower case) → every value the matching rules set for it, in order. */
export function headerValues(rules: HeaderRule[], path: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const { rule } of matchingRules(rules, path))
    for (const { key, value } of rule.headers) {
      const k = key.toLowerCase();
      out.set(k, [...(out.get(k) ?? []), value]);
    }
  return out;
}
