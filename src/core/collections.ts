import { Type } from 'typebox';
import { type Database, lockForms, type Transaction, transaction } from '../platform/storage.js';
import { deadline, instant, timezoneValid } from './dates.js';
import { insertLink } from './links.js';
import {
  type Area,
  areas,
  type CollectionFilter,
  type CollectionInput,
  type CollectionPatch,
  type Context,
  collectionFilterSchema,
  collectionPatchSchema,
  collectionSchema,
  contexts,
  type Field,
  fieldsValid,
  idSchema,
  Problem,
  placeFields,
  placesCollectionId,
  type RecordInput,
  type RecordPatch,
  recordPatchSchema,
  recordSchema,
  settingsCollectionId,
  urlValid,
  validate,
  valuesValid,
  visibleValid,
} from './model.js';

/** Valid setting keys, their defaults and validation; Records of Settings hold the values. */
export const settingDefinitions = {
  timezone: {
    default: 'America/Lima',
    description: "The user's IANA timezone, for local days (today, tomorrow, journal days)",
    parse: (value: string) => (timezoneValid(value) ? value : undefined),
  },
  nowLimit: {
    default: 5,
    description: 'How many tasks the now view shows (1-20)',
    parse: (value: string) => {
      const number = Number(value);
      return Number.isInteger(number) && number >= 1 && number <= 20 ? number : undefined;
    },
  },
  snackbarSide: {
    default: 'right',
    description: 'Side of the screen where the panel shows snackbars (right or left)',
    options: ['right', 'left'],
    parse: (value: string) => (['right', 'left'].includes(value) ? value : undefined),
  },
};
export type SettingKey = keyof typeof settingDefinitions;
export type Settings = { [K in SettingKey]: (typeof settingDefinitions)[K]['default'] };

/** Resolve every setting; a missing or invalid value falls back to its default. */
export async function readSettings(db: Database | Transaction): Promise<Settings> {
  const rows = (
    await db.query(
      'SELECT title, body FROM records WHERE "collectionId"=$1 AND "archivedAt" IS NULL',
      [settingsCollectionId],
    )
  ).rows as { title: string; body: string | null }[];
  const settings: Record<string, unknown> = {};
  for (const [key, definition] of Object.entries(settingDefinitions)) {
    const row = rows.find((row) => row.title === key);
    settings[key] =
      (row?.body != null ? definition.parse(row.body) : undefined) ?? definition.default;
  }
  return settings as Settings;
}

/** Save one setting as a Settings Record; only known keys with valid values. */
export async function saveSetting(db: Database, key: string, value: string) {
  const definition = settingDefinitions[key as SettingKey];
  if (!definition) throw new Problem(400, 'Unknown setting');
  if (definition.parse(value) === undefined) throw new Problem(400, 'Invalid setting value');
  await db.query(
    `INSERT INTO records ("collectionId", title, body) VALUES ($1,$2,$3)
    ON CONFLICT (title) WHERE "collectionId"='${settingsCollectionId}' AND "archivedAt" IS NULL
    DO UPDATE SET body=excluded.body, "updatedAt"=clock_timestamp()`,
    [settingsCollectionId, key, value],
  );
  return readSettings(db);
}

/**
 * List active Collections with their Record counts and project. Those of a finished or archived
 * project leave the main list without being archived; a project filter or `all` shows them.
 */
export async function listCollections(db: Database, filter: CollectionFilter = {}) {
  validate(collectionFilterSchema, filter);
  return (
    await db.query(
      `SELECT c.*, p.title AS "projectTitle",
        (p.id IS NOT NULL AND (p."finishedAt" IS NOT NULL OR p."archivedAt" IS NOT NULL)) AS "projectClosed",
        (SELECT count(*) FROM records r WHERE r."collectionId"=c.id AND r."archivedAt" IS NULL) AS records
      FROM collections c LEFT JOIN entries p ON p.id=c."projectId"
      WHERE c."archivedAt" IS NULL AND ($1::uuid IS NULL OR c."projectId"=$1)
        AND ($1::uuid IS NOT NULL OR $2 OR p.id IS NULL OR (p."finishedAt" IS NULL AND p."archivedAt" IS NULL))
      ORDER BY c.name, c.id`,
      [filter.projectId ?? null, filter.all ?? false],
    )
  ).rows;
}

async function projectValid(tx: Transaction, projectId: string | null | undefined) {
  if (!projectId) return;
  const found = await tx.query(
    `SELECT 1 FROM entries WHERE id=$1 AND kind='project' AND "archivedAt" IS NULL`,
    [projectId],
  );
  if (!found.rowCount) throw new Problem(400, 'Project not found', 'projectId');
}

/** Create a Collection; definitions only describe the general columns. */
export async function createCollection(db: Database, input: CollectionInput) {
  validate(collectionSchema, input);
  fieldsValid(input.fields ?? []);
  visibleValid(input.visible ?? [], input.fields ?? []);
  return transaction(db, async (tx) => {
    await lockForms(tx);
    await referenceTargets(tx, input.fields ?? []);
    await projectValid(tx, input.projectId);
    return (
      await tx.query(
        'INSERT INTO collections (name, area, "projectId", definitions, fields, visible) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
        [
          input.name.trim(),
          input.area ?? null,
          input.projectId ?? null,
          JSON.stringify(input.definitions ?? {}),
          JSON.stringify(input.fields ?? []),
          JSON.stringify(input.visible ?? []),
        ],
      )
    ).rows[0];
  });
}

/** Update a Collection only if every existing value stays valid; removed fields lose their data. */
export async function updateCollection(db: Database, id: string, patch: CollectionPatch) {
  validate(idSchema, id);
  validate(collectionPatchSchema, patch);
  return transaction(db, async (tx) => {
    await lockForms(tx);
    const previous = (await tx.query('SELECT * FROM collections WHERE id=$1 FOR UPDATE', [id]))
      .rows[0];
    if (!previous) throw new Problem(404, 'Collection not found');
    const next = { ...previous, ...patch };
    if (patch.projectId !== previous.projectId) await projectValid(tx, patch.projectId);
    if (patch.fields) {
      fieldsValid(patch.fields);
      await referenceTargets(tx, patch.fields);
      const removed = (previous.fields as Field[]).filter(
        (field) => !patch.fields?.some((next) => next.id === field.id),
      );
      // Removed fields leave visible unless the patch sets it.
      if (!patch.visible)
        next.visible = next.visible.filter((key: string) => !removed.some((f) => f.id === key));
      for (const field of removed) {
        await tx.query('UPDATE records SET values=values-$1 WHERE "collectionId"=$2', [
          field.id,
          id,
        ]);
        await tx.query(
          `UPDATE links SET "archivedAt"=now() WHERE "fieldId"=$1 AND "archivedAt" IS NULL
          AND "fromId" IN (SELECT id FROM records WHERE "collectionId"=$2)`,
          [field.id, id],
        );
      }
      const records = await tx.query('SELECT values FROM records WHERE "collectionId"=$1', [id]);
      for (const record of records.rows) valuesValid(patch.fields, record.values);
    }
    visibleValid(next.visible, next.fields);
    return (
      await tx.query(
        `UPDATE collections SET name=$2, area=$3, "projectId"=$4, definitions=$5, fields=$6, visible=$7,
          "updatedAt"=clock_timestamp() WHERE id=$1 RETURNING *`,
        [
          id,
          next.name.trim(),
          next.area,
          next.projectId,
          JSON.stringify(next.definitions),
          JSON.stringify(next.fields),
          JSON.stringify(next.visible),
        ],
      )
    ).rows[0];
  });
}

async function referenceTargets(tx: Transaction, fields: Field[]) {
  for (const field of fields.filter((field) => field.collectionId)) {
    const found = await tx.query('SELECT id FROM collections WHERE id=$1', [field.collectionId]);
    if (!found.rowCount) throw new Problem(400, 'Reference target Collection not found');
  }
}

/** One Collection's Records with their reference links; Records use the Collection area. */
export async function listRecords(db: Database, collectionId: string, offset = 0) {
  validate(idSchema, collectionId);
  validate(Type.Integer({ minimum: 0 }), offset);
  const collection = (await db.query('SELECT * FROM collections WHERE id=$1', [collectionId]))
    .rows[0];
  if (!collection) throw new Problem(404, 'Collection not found');
  const records = (
    await db.query(
      `SELECT r.*, (SELECT coalesce(jsonb_object_agg(f."fieldId", f.ids), '{}') FROM
        (SELECT "fieldId", jsonb_agg("toId") AS ids FROM links WHERE "fromId"=r.id AND "fieldId" IS NOT NULL AND "archivedAt" IS NULL GROUP BY "fieldId") f) AS references
      FROM records r WHERE r."collectionId"=$1 AND r."archivedAt" IS NULL
      ORDER BY r."createdAt" DESC, r.id LIMIT 200 OFFSET $2`,
      [collectionId, offset],
    )
  ).rows;
  return { collection, records };
}

/** Create a Record in a Collection. */
export async function createRecord(db: Database, collectionId: string, input: RecordInput) {
  validate(recordSchema, input);
  return writeRecord(db, collectionId, undefined, input);
}

/** Patch a Record; null clears a column, omitted properties stay. */
export async function updateRecord(db: Database, id: string, patch: RecordPatch) {
  validate(idSchema, id);
  validate(recordPatchSchema, patch);
  const found = (await db.query('SELECT "collectionId" FROM records WHERE id=$1', [id])).rows[0];
  if (!found) throw new Problem(404, 'Record not found');
  return writeRecord(db, found.collectionId, id, patch);
}

const columns = [
  'title',
  'subtitle',
  'body',
  'category',
  'rating',
  'amount',
  'url',
  'checked',
] as const;

async function writeRecord(
  db: Database,
  collectionId: string,
  id: string | undefined,
  input: RecordPatch,
) {
  validate(idSchema, collectionId);
  urlValid(input.url);
  return transaction(db, async (tx) => {
    await lockForms(tx);
    const { timezone } = await readSettings(tx);
    const collection = (
      await tx.query('SELECT fields FROM collections WHERE id=$1 AND "archivedAt" IS NULL', [
        collectionId,
      ])
    ).rows[0];
    if (!collection) throw new Problem(404, 'Collection not found');
    const previous = id
      ? (await tx.query('SELECT * FROM records WHERE id=$1 FOR UPDATE', [id])).rows[0]
      : {};
    const values = { ...previous.values, ...input.values };
    valuesValid(collection.fields, values);
    const row: Record<string, unknown> = { ...previous };
    for (const column of columns) if (input[column] !== undefined) row[column] = input[column];
    for (const column of ['occurredAt', 'dueAt'] as const) {
      const value = input[column];
      if (value !== undefined)
        row[column] =
          value === null ? null : (column === 'dueAt' ? deadline : instant)(value, timezone);
    }
    const params = [
      ...columns.map((column) => row[column] ?? null),
      row.occurredAt ?? null,
      row.dueAt ?? null,
      JSON.stringify(values),
    ];
    const saved = id
      ? await tx.query(
          `UPDATE records SET title=$2, subtitle=$3, body=$4, category=$5, rating=$6, amount=$7, url=$8,
          checked=$9, "occurredAt"=$10, "dueAt"=$11, values=$12, "updatedAt"=clock_timestamp() WHERE id=$1 RETURNING *`,
          [id, ...params],
        )
      : await tx.query(
          `INSERT INTO records ("collectionId", title, subtitle, body, category, rating, amount, url, checked, "occurredAt", "dueAt", values)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
          [collectionId, ...params],
        );
    const record = saved.rows[0];
    for (const [fieldId, ids] of Object.entries(input.references ?? {})) {
      const field = (collection.fields as Field[]).find((field) => field.id === fieldId);
      if (field?.type !== 'reference') throw new Problem(400, 'Unknown reference field');
      if (!field.multiple && ids.length > 1) throw new Problem(400, 'Reference accepts one value');
      // Replaced references are archived; insertLink restores the ones chosen again.
      await tx.query(
        `UPDATE links SET "archivedAt"=now() WHERE "fromId"=$1 AND "fieldId"=$2 AND "archivedAt" IS NULL
        AND "toId" <> ALL($3::uuid[])`,
        [record.id, fieldId, ids],
      );
      for (const toId of ids) {
        if (field.collectionId) {
          const target = await tx.query(
            'SELECT id FROM records WHERE id=$1 AND "collectionId"=$2',
            [toId, field.collectionId],
          );
          if (!target.rowCount) throw new Problem(400, 'Reference belongs to another Collection');
        }
        await insertLink(tx, { fromId: record.id, toId, fieldId });
      }
    }
    return record;
  });
}

/** A known place as the launcher uses it; invalid or missing values are null. */
export type Place = {
  id: string;
  name: string;
  /** The Wi-Fi network name that means being here. */
  wifi: string | null;
  context: Context | null;
  area: Area | null;
  latitude: number | null;
  longitude: number | null;
  /** Geofence radius in meters. */
  radius: number | null;
};

function toPlace(row: {
  id: string;
  title: string;
  subtitle: string | null;
  values: Record<string, unknown>;
}): Place {
  const value = (id: string) => row.values[id];
  const number = (id: string) => (typeof value(id) === 'number' ? (value(id) as number) : null);
  const context = value(placeFields.context);
  const area = value(placeFields.area);
  return {
    id: row.id,
    name: row.title,
    wifi: row.subtitle?.trim() || null,
    context:
      typeof context === 'string' && Object.hasOwn(contexts, context) ? (context as Context) : null,
    area: typeof area === 'string' && Object.hasOwn(areas, area) ? (area as Area) : null,
    latitude: number(placeFields.latitude),
    longitude: number(placeFields.longitude),
    radius: number(placeFields.radius),
  };
}

/** Known places, edited in the panel as Records of the Places Collection, for the launcher. */
export async function listPlaces(db: Database): Promise<Place[]> {
  const rows = (
    await db.query(
      'SELECT id, title, subtitle, values FROM records WHERE "collectionId"=$1 AND "archivedAt" IS NULL ORDER BY title',
      [placesCollectionId],
    )
  ).rows;
  return rows.map(toPlace);
}

/** One known place by id. */
export async function readPlace(db: Database, id: string): Promise<Place> {
  validate(idSchema, id);
  const row = (
    await db.query(
      'SELECT id, title, subtitle, values FROM records WHERE id=$1 AND "collectionId"=$2 AND "archivedAt" IS NULL',
      [id, placesCollectionId],
    )
  ).rows[0];
  if (!row) throw new Problem(404, 'Place not found', 'place');
  return toPlace(row);
}
