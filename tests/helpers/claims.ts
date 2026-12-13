/**
 * The claims check lives in `src/lib/claims.ts` since Phase D: the admin write path screens
 * staff-entered product copy with the same list the tests use. Kept as a re-export so the test
 * files that import `tests/helpers/claims` do not change.
 */
export { BANNED_CLAIMS, RX_UNIVERSAL_CLAIMS, findClaims } from "../../src/lib/claims";
