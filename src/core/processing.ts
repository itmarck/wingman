import { randomUUID } from 'node:crypto';
import type { Classify } from '../platform/decisions.js';
import { type Database, transaction } from '../platform/storage.js';
import { readSettings } from './collections.js';
import {
  type DayMention,
  dayMentions,
  deadline,
  detectDates,
  endOfDay,
  localDay,
  nextDayOfMonth,
} from './dates.js';
import {
  type Entry,
  idSchema,
  type Kind,
  type PreferenceInput,
  Problem,
  preferenceSchema,
  validate,
} from './model.js';
import {
  type AppliedAnswer,
  type Attributes,
  buildQuestions,
  interpret,
  questionsOf,
  repeatOf,
} from './questions.js';

/** Claim one pending Entry, ask JEV outside SQL, and publish attributes and reasons together. */
export async function run(
  db: Database,
  classify: Classify,
  signal?: AbortSignal,
): Promise<boolean> {
  const token = randomUUID();
  const entry = (
    await db.query<Entry>(
      `UPDATE entries SET "claimToken"=$1, "leaseUntil"=now()+interval '2 minutes', attempts=attempts+1
      WHERE id=(SELECT id FROM entries WHERE "classifiedAt" IS NULL AND "archivedAt" IS NULL AND "nextAttemptAt"<=now()
        AND ("leaseUntil" IS NULL OR "leaseUntil"<now()) ORDER BY "createdAt", id FOR UPDATE SKIP LOCKED LIMIT 1)
      RETURNING *`,
      [token],
    )
  ).rows[0];
  if (!entry) return false;
  const started = Date.now();
  const projects = (
    await db.query(
      `SELECT id, title, text FROM entries
      WHERE kind='project' AND "finishedAt" IS NULL AND "archivedAt" IS NULL ORDER BY "createdAt"`,
    )
  ).rows;
  // A capture without a kind waits as a note until JEV decides its destination.
  const undecided = entry.kind === 'note' && entry.request != null && !entry.request.kind;
  const preferences = (
    await db.query(
      'SELECT text FROM preferences WHERE kind=ANY($1) AND "archivedAt" IS NULL ORDER BY "createdAt"',
      [undecided ? ['note', 'task'] : [entry.kind]],
    )
  ).rows.map((row) => row.text as string);
  const { timezone } = await readSettings(db);
  // A task without any date may still name a day of the month alone («el 25»); JEV confirms it.
  const mentions =
    (entry.kind === 'task' || undecided) &&
    !entry.plannedFor &&
    !entry.dueAt &&
    !Object.keys(detectDates(entry.text, 'task', entry.createdAt, timezone)).length
      ? dayMentions(entry.text)
      : [];
  const definitions = buildQuestions(
    entry.kind,
    projects,
    undecided,
    mentions.map((mention) => mention.day),
  );
  const state = { ...(!undecided && { kind: entry.kind }), text: entry.text, preferences };
  const questions = questionsOf(definitions);
  const request = { state, questions };
  let model: string;
  let applied: Record<string, AppliedAnswer>;
  let attributes: Attributes;
  try {
    const result = await classify(state, questions, signal);
    model = result.model;
    ({ applied, attributes } = interpret(definitions, result.answers));
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 500) : 'Classification failed';
    await transaction(db, async (tx) => {
      const updated = await tx.query(
        `UPDATE entries SET error=$3, "claimToken"=NULL, "leaseUntil"=NULL,
        "nextAttemptAt"=now()+make_interval(secs => LEAST(3600, power(2, LEAST(attempts, 10))::integer))
        WHERE id=$1 AND "claimToken"=$2 RETURNING id`,
        [entry.id, token, message],
      );
      if (updated.rowCount)
        await tx.query(
          'INSERT INTO telemetry.classifications ("entryId", "durationMs", request, error) VALUES ($1,$2,$3,$4)',
          [entry.id, Date.now() - started, JSON.stringify(request), message],
        );
    });
    return true;
  }
  await transaction(db, async (tx) => {
    const current = await tx.query(
      'SELECT id FROM entries WHERE id=$1 AND "claimToken"=$2 AND "classifiedAt" IS NULL FOR UPDATE',
      [entry.id, token],
    );
    if (!current.rowCount) return;
    const decided = undecided ? decide(entry, attributes.kind ?? 'note', timezone) : undefined;
    const day = dayDates(mentions, attributes.dayOfMonth, entry.createdAt, timezone);
    const repeat = repeatOf(
      attributes,
      Boolean(
        entry.plannedFor ??
          entry.dueAt ??
          decided?.plannedFor ??
          decided?.dueAt ??
          day.plannedFor ??
          day.dueAt,
      ),
    );
    const parentId = attributes.parentId;
    const parentOpen =
      parentId &&
      (
        await tx.query(
          `SELECT 1 FROM entries WHERE id=$1 AND kind='project' AND "finishedAt" IS NULL AND "archivedAt" IS NULL`,
          [parentId],
        )
      ).rowCount;
    await tx.query(
      `UPDATE entries SET area=coalesce(area, $3), "parentId"=coalesce("parentId", $4),
        context=coalesce(context, $5), effort=coalesce(effort, $6), importance=coalesce(importance, $7),
        kind=coalesce($8, kind), "occurredAt"=coalesce("occurredAt", $9),
        "plannedFor"=coalesce("plannedFor", $10), "dueAt"=coalesce("dueAt", $11),
        "repeatUnit"=CASE WHEN "repeatEvery" IS NULL THEN $13 ELSE "repeatUnit" END,
        "repeatFrom"=CASE WHEN "repeatEvery" IS NULL THEN $14 ELSE "repeatFrom" END,
        "repeatEvery"=coalesce("repeatEvery", $12),
        "classifiedAt"=now(), "claimToken"=NULL, "leaseUntil"=NULL, error=NULL
      WHERE id=$1 AND "claimToken"=$2`,
      [
        entry.id,
        token,
        attributes.area ?? null,
        parentOpen ? parentId : null,
        attributes.context ?? null,
        attributes.effort ?? null,
        attributes.importance ?? null,
        decided?.kind ?? null,
        decided?.occurredAt ?? null,
        decided?.plannedFor ?? day.plannedFor ?? null,
        decided?.dueAt ?? day.dueAt ?? null,
        repeat?.repeatEvery ?? null,
        repeat?.repeatUnit ?? null,
        repeat?.repeatFrom ?? null,
      ],
    );
    await tx.query(
      'INSERT INTO telemetry.classifications ("entryId", "durationMs", model, request, answers) VALUES ($1,$2,$3,$4,$5)',
      [entry.id, Date.now() - started, model, JSON.stringify(request), JSON.stringify(applied)],
    );
  });
  return true;
}

/**
 * The kind and dates of a capture that came without a kind, once JEV decided its destination.
 * Dates are read as of the capture time; the ones sent with the capture win over detected ones.
 */
export function decide(
  entry: Pick<Entry, 'text' | 'request' | 'createdAt'>,
  kind: Kind,
  timezone: string,
): { kind: Kind; occurredAt?: Date; plannedFor?: string; dueAt?: Date } {
  const detected = detectDates(entry.text, kind, entry.createdAt, timezone);
  if (kind !== 'task') return { kind, occurredAt: detected.occurredAt };
  const { plannedFor, dueAt } = entry.request ?? {};
  return {
    kind,
    plannedFor: plannedFor ?? detected.plannedFor,
    dueAt: dueAt ? deadline(dueAt, timezone) : detected.dueAt,
  };
}

/**
 * The date of a day of the month confirmed by JEV: the next such day from the capture, as a
 * deadline (end of day) after deadline words, otherwise as the planned day.
 */
export function dayDates(
  mentions: DayMention[],
  day: number | undefined,
  capturedAt: Date,
  timezone: string,
): { plannedFor?: string; dueAt?: Date } {
  const mention = mentions.find((m) => m.day === day);
  if (!mention) return {};
  const date = nextDayOfMonth(mention.day, localDay(capturedAt, timezone));
  return mention.deadline ? { dueAt: endOfDay(date, timezone) } : { plannedFor: date };
}

/** Retry a failed classification now, without waiting for its backoff. */
export async function retry(db: Database, id: string): Promise<{ id: string }> {
  validate(idSchema, id);
  const result = await db.query(
    `UPDATE entries SET "nextAttemptAt"=now() WHERE id=$1 AND "classifiedAt" IS NULL AND "claimToken" IS NULL RETURNING id`,
    [id],
  );
  if (!result.rowCount) throw new Problem(409, 'Nothing to retry');
  return { id };
}

/** The processing flow for the panel: latest Entries with their state and classification attempts. */
export async function flow(db: Database, limit = 50) {
  return (
    await db.query(
      `SELECT e.id, e.kind, e.title, e.area, e."parentId", e.context, e.effort, e.importance,
        e."repeatEvery", e."repeatUnit", e."repeatFrom", e."previousId",
        e."plannedFor", e."dueAt", e."occurredAt", e."finishedAt", e.source, e."createdAt",
        e."classifiedAt", e.attempts, e.error, e."nextAttemptAt",
        CASE WHEN e."classifiedAt" IS NOT NULL THEN 'classified' WHEN e."leaseUntil" > now() THEN 'processing'
          WHEN e.error IS NOT NULL THEN 'failed' ELSE 'pending' END AS status,
        coalesce((SELECT jsonb_agg(row_to_json(c) ORDER BY c.id DESC) FROM
          (SELECT id, "createdAt", "durationMs", model, request, answers, error FROM telemetry.classifications WHERE "entryId"=e.id) c), '[]') AS classifications
      FROM entries e WHERE e.kind <> 'project' ORDER BY e."createdAt" DESC, e.id DESC LIMIT $1`,
      [limit],
    )
  ).rows;
}

/** Run one Processor alongside HTTP, with interruptible shutdown. */
export function startProcessor(
  db: Database,
  classify: Classify,
  onError: (error: unknown) => void,
) {
  const abort = new AbortController();
  let wake: (() => void) | undefined;
  const done = (async () => {
    while (!abort.signal.aborted) {
      try {
        if (await run(db, classify, abort.signal)) continue;
      } catch (error) {
        onError(error);
      }
      if (abort.signal.aborted) break;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 1000);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  })();
  return async () => {
    abort.abort();
    wake?.();
    await done;
  };
}

/** Natural-language classification preferences, edited only from the panel. */
export async function listPreferences(db: Database) {
  return (
    await db.query(
      'SELECT * FROM preferences WHERE "archivedAt" IS NULL ORDER BY kind, "createdAt"',
    )
  ).rows;
}
export async function createPreference(db: Database, input: PreferenceInput) {
  validate(preferenceSchema, input);
  return (
    await db.query('INSERT INTO preferences (kind, text) VALUES ($1,$2) RETURNING *', [
      input.kind,
      input.text.trim(),
    ])
  ).rows[0];
}
export async function updatePreference(db: Database, id: string, input: PreferenceInput) {
  validate(idSchema, id);
  validate(preferenceSchema, input);
  const row = (
    await db.query(
      'UPDATE preferences SET kind=$2, text=$3, "updatedAt"=clock_timestamp() WHERE id=$1 RETURNING *',
      [id, input.kind, input.text.trim()],
    )
  ).rows[0];
  if (!row) throw new Problem(404, 'Preference not found');
  return row;
}
export async function archivePreference(db: Database, id: string) {
  validate(idSchema, id);
  const result = await db.query(
    'UPDATE preferences SET "archivedAt"=now() WHERE id=$1 AND "archivedAt" IS NULL',
    [id],
  );
  if (!result.rowCount) throw new Problem(404, 'Preference not found');
  return { id, archived: true };
}
