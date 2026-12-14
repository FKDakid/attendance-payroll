import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

/** Works for both node-postgres (production) and PGlite (tests): both extend PgDatabase. */
export type Db = import("drizzle-orm/pg-core").PgDatabase<
  import("drizzle-orm/pg-core").PgQueryResultHKT,
  typeof schema
>;

let cached: Db | undefined;
export function getDb(): Db {
  if (!cached) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set (see apps/web/.env.example)");
    cached = drizzle(new Pool({ connectionString: url }), { schema }) as unknown as Db;
  }
  return cached;
}
export { schema };
