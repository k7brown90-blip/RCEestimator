import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";

/**
 * Build plan M2: the migration folder prisma/migrations/20261201100000_commercial_m2 really applies - every migration in order, from nothing, into a
 * scratch database - and leaves the NECA tables with exact decimal columns. The test database itself is built with `db push`, which never runs
 * migration SQL, so without this the migration could be wrong and every other test would still pass.
 * It also holds the migration to what the feature asked for: nothing is dropped.
 */
const TEST_URL = process.env.TEST_DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/rce_crm_test";
const SCRATCH = "rce_crm_m2_migration_check";

function urlFor(database: string): string {
  const url = new URL(TEST_URL);
  url.pathname = `/${database}`;
  return url.toString();
}

describe("the commercial M2 migration", () => {
  it("asks for no DROP, TRUNCATE or table-level change nobody asked for", () => {
    const sql = readFileSync(path.join(__dirname, "../prisma/migrations/20261201100000_commercial_m2/migration.sql"), "utf8");
    const statements = sql.split("\n").filter((line) => !line.startsWith("--") && line.trim() !== "").join("\n");
    expect(statements).not.toMatch(/\bDROP\s+(TABLE|INDEX|COLUMN|TYPE|CONSTRAINT)\b/i);
    expect(statements).not.toMatch(/\bTRUNCATE\b/i);
    // The only ALTER TABLEs that touch an existing table: ComUpload's three new columns and its projectId allowed to be empty.
    const altered = [...statements.matchAll(/ALTER TABLE "(\w+)"/g)].map((m) => m[1]);
    expect(new Set(altered)).toEqual(new Set(["ComUpload", "NecaSection", "NecaHeading", "NecaLaborUnit", "NecaOverride"]));
    expect(statements).not.toMatch(/ALTER TABLE "(?!ComUpload|Neca)\w+"/);
  });

  it("applies after every earlier migration, into a scratch database, and builds the decimal columns", async () => {
    const admin = new PrismaClient({ datasources: { db: { url: urlFor("postgres") } } });
    try {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${SCRATCH}"`);
      await admin.$executeRawUnsafe(`CREATE DATABASE "${SCRATCH}"`);
    } finally {
      await admin.$disconnect();
    }
    const scratch = new PrismaClient({ datasources: { db: { url: urlFor(SCRATCH) } } });
    try {
      execSync("npx prisma migrate deploy", { stdio: "ignore", env: { ...process.env, DATABASE_URL: urlFor(SCRATCH) }, cwd: path.join(__dirname, "..") });
      const tables = await scratch.$queryRaw<Array<{ table_name: string }>>`
        SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('NecaEdition', 'NecaSection', 'NecaHeading', 'NecaLaborUnit', 'CompanyLaborUnit', 'NecaOverride') ORDER BY table_name`;
      expect(tables.map((t) => t.table_name)).toEqual(["CompanyLaborUnit", "NecaEdition", "NecaHeading", "NecaLaborUnit", "NecaOverride", "NecaSection"]);
      const columns = await scratch.$queryRaw<Array<{ column_name: string; data_type: string; numeric_precision: number; numeric_scale: number }>>`
        SELECT column_name, data_type, numeric_precision, numeric_scale FROM information_schema.columns
        WHERE table_name = 'NecaLaborUnit' AND column_name IN ('rawNormal', 'perUnitNormal', 'perUnitVeryDifficult')`;
      for (const column of columns) expect(column.data_type).toBe("numeric");
      expect(columns.find((c) => c.column_name === "rawNormal")).toMatchObject({ numeric_precision: 14, numeric_scale: 6 });
      expect(columns.find((c) => c.column_name === "perUnitNormal")).toMatchObject({ numeric_precision: 20, numeric_scale: 10 });
      const unique = await scratch.$queryRaw<Array<{ indexname: string }>>`
        SELECT indexname FROM pg_indexes WHERE tablename = 'NecaLaborUnit' AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexdef LIKE '%("editionId", "stableKey")%'`;
      expect(unique).toHaveLength(1);
      const upload = await scratch.$queryRaw<Array<{ column_name: string; is_nullable: string }>>`
        SELECT column_name, is_nullable FROM information_schema.columns WHERE table_name = 'ComUpload' AND column_name IN ('projectId', 'target', 'necaCode', 'necaTitle') ORDER BY column_name`;
      expect(upload).toEqual([
        { column_name: "necaCode", is_nullable: "YES" },
        { column_name: "necaTitle", is_nullable: "YES" },
        { column_name: "projectId", is_nullable: "YES" },
        { column_name: "target", is_nullable: "NO" },
      ]);
    } finally {
      await scratch.$disconnect();
      const admin2 = new PrismaClient({ datasources: { db: { url: urlFor("postgres") } } });
      await admin2.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${SCRATCH}"`).catch(() => undefined);
      await admin2.$disconnect();
    }
  }, 240_000);
});
