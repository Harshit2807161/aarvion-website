/**
 * The database the e2e server and every spec that reads it use. It comes from `E2E_MONGODB_DB`,
 * never from `MONGODB_DB`: that one is the app's own setting, and a shell that exports it for
 * `pnpm dev` (or a real database) must not become the target of specs that insert users, move
 * orders and edit prices. The name must say `e2e`, so a typo cannot aim them at a real database.
 */
export function e2eDbName(env: Record<string, string | undefined> = process.env): string {
  const name = env.E2E_MONGODB_DB ?? "aarvion_e2e";
  if (!name.includes("e2e")) {
    throw new Error(
      `E2E_MONGODB_DB "${name}" has no "e2e" in it: the e2e specs write to this database`,
    );
  }
  return name;
}
