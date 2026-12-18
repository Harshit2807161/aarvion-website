import type { CatalogueMigration } from "./migrate.ts";

/**
 * Every catalogue migration, oldest first. `pnpm catalogue:migrate` runs them all after the seed's
 * inserts; each is a compare-and-set (see `migrate.ts`), so a migration that has already run is
 * reported as done. Add one when a change to `data/products.json` or `CATEGORY_LIST` must reach
 * databases that already hold the product or category; never remove one.
 */
export const CATALOGUE_MIGRATIONS: readonly CatalogueMigration[] = [];
