import type { QueryArrayConfig } from 'pg';
import type { Database } from '../platform/storage.js';
import { idSchema, Problem, type QueryInput, querySchema, validate } from './model.js';

/** Most rows one run returns; the result says when it was cut. */
const rowLimit = 1000;

/** Saved queries, by name. */
export async function listQueries(db: Database) {
  return (await db.query('SELECT * FROM queries WHERE "archivedAt" IS NULL ORDER BY name, id'))
    .rows;
}

/** Save a named SELECT; it is checked when run, not when saved. */
export async function createQuery(db: Database, input: QueryInput) {
  validate(querySchema, input);
  return (
    await db.query('INSERT INTO queries (name, sql) VALUES ($1,$2) RETURNING *', [
      input.name.trim(),
      input.sql,
    ])
  ).rows[0];
}

export async function updateQuery(db: Database, id: string, input: QueryInput) {
  validate(idSchema, id);
  validate(querySchema, input);
  const row = (
    await db.query(
      'UPDATE queries SET name=$2, sql=$3, "updatedAt"=clock_timestamp() WHERE id=$1 AND "archivedAt" IS NULL RETURNING *',
      [id, input.name.trim(), input.sql],
    )
  ).rows[0];
  if (!row) throw new Problem(404, 'Query not found');
  return row;
}

export async function archiveQuery(db: Database, id: string) {
  validate(idSchema, id);
  const result = await db.query(
    'UPDATE queries SET "archivedAt"=now() WHERE id=$1 AND "archivedAt" IS NULL',
    [id],
  );
  if (!result.rowCount) throw new Problem(404, 'Query not found');
  return { id, archived: true };
}

/** Run a saved query by id. */
export async function runQuery(db: Database, id: string) {
  validate(idSchema, id);
  const query = (
    await db.query('SELECT sql FROM queries WHERE id=$1 AND "archivedAt" IS NULL', [id])
  ).rows[0];
  if (!query) throw new Problem(404, 'Query not found');
  return runSql(db, query.sql);
}

/**
 * Run one SELECT and return its columns and rows. It cannot write: the transaction is read
 * only, the statement runs as a subquery through the extended protocol (so it is a single
 * SELECT) and it is rolled back. Bounded in time and rows.
 */
export async function runSql(db: Database, sql: string) {
  validate(querySchema.properties.sql, sql);
  const tx = await db.connect();
  try {
    await tx.query('BEGIN READ ONLY');
    await tx.query("SET LOCAL statement_timeout = '5s'");
    // pg supports queryMode, but its types do not declare it yet.
    const config: QueryArrayConfig & { queryMode: 'extended' } = {
      text: `SELECT * FROM (${sql.trim().replace(/;+$/, '')}\n) query LIMIT ${rowLimit + 1}`,
      rowMode: 'array',
      queryMode: 'extended',
    };
    const result = await tx.query(config);
    return {
      columns: result.fields.map((field) => field.name),
      rows: result.rows.slice(0, rowLimit),
      truncated: result.rows.length > rowLimit,
    };
  } catch (error) {
    throw new Problem(400, error instanceof Error ? error.message : 'Query failed', 'sql');
  } finally {
    await tx.query('ROLLBACK').catch(() => {});
    tx.release();
  }
}
