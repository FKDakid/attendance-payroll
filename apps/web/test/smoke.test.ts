import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { makeTestDb } from "./testdb";

describe("migrations", () => {
  it("apply to a real Postgres and audit_log is append-only", async () => {
    const db = await makeTestDb();
    await db.execute(sql`insert into audit_log (actor_name, action, entity, entity_id) values ('t','X','e','1')`);
    await expect(db.execute(sql`update audit_log set action = 'Y'`)).rejects.toThrow();
    await expect(db.execute(sql`delete from audit_log`)).rejects.toThrow();
    await expect(db.execute(sql`truncate audit_log`)).rejects.toThrow();
  });
});
