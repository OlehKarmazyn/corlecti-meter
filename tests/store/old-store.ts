import type { DatabaseSync } from "node:sqlite";
import {
  TABLES_V1,
  TABLES_V2,
  TABLES_V3,
  TABLES_V4,
  TABLES_V5,
  TABLES_V6,
  TABLES_V7,
  TABLES_V8,
  TABLES_V9,
  TABLES_V10,
} from "../../src/store/schema.js";

// A store of an older format, as an older Meter left it: the statements of every format up to `version`, and one request.

const FORMATS = [
  TABLES_V1,
  TABLES_V2,
  TABLES_V3,
  TABLES_V4,
  TABLES_V5,
  TABLES_V6,
  TABLES_V7,
  TABLES_V8,
  TABLES_V9,
  TABLES_V10,
];

export function oldStore(db: DatabaseSync, version: number): void {
  for (const statement of FORMATS.slice(0, version).flat()) db.exec(statement);
  db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?), ('host_id', 'old-mac')").run(
    String(version),
  );
  db.exec("INSERT INTO meta (key, value) VALUES ('pricing_version', '')");
  db.exec(
    `INSERT INTO requests (host_id, ts_utc, tool, session_id, model, message_id, request_key, input, project_root)
     VALUES ('old-mac', '2026-12-01T10:00:00.000Z', 'claude_code', 's1', 'claude-opus-5-5', 'm0', 'r0', 7, '/work/alpha')`,
  );
}

/**
 * Turns a store of the newest format back into one of format 10: its requests as that format kept them. What format 11 no
 * longer keeps (the raw usage) is not there again.
 */
export function toFormat10(db: DatabaseSync): void {
  db.exec("CREATE TABLE kept AS SELECT * FROM requests");
  db.exec(
    "CREATE TABLE prices AS SELECT model, input, output, cache_read, cache_w5m, cache_w1h, version FROM pricing",
  );
  db.exec(
    "DROP VIEW requests; DROP TABLE request_rows; DROP TABLE texts; DROP TABLE usage_quarters; DROP TABLE pricing",
  );
  for (const statement of [...TABLES_V1, ...TABLES_V3]) {
    if (/TABLE (requests|pricing)\b|ON requests\b/.test(statement)) db.exec(statement);
  }
  const columns = db
    .prepare("SELECT name FROM pragma_table_info('kept') WHERE name <> 'usage_rest'")
    .all()
    .map((row) => String(row.name))
    .join(", ");
  db.exec(`INSERT INTO requests (${columns}) SELECT ${columns} FROM kept`);
  db.exec("INSERT INTO pricing SELECT * FROM prices");
  db.exec("DROP TABLE kept; DROP TABLE prices");
  db.exec("UPDATE meta SET value = '10' WHERE key = 'schema_version'");
}
