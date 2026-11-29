import * as chrono from 'chrono-node';
import { dayValid, Problem, type RepeatOrigin, type RepeatUnit } from './model.js';

/** The timezone is an IANA zone accepted by the runtime. */
export function timezoneValid(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone }).format();
    return true;
  } catch {
    return false;
  }
}

/** Minutes the zone is ahead of UTC at that instant. */
export function offsetMinutes(timezone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const local = Date.UTC(
    part('year'),
    part('month') - 1,
    part('day'),
    part('hour'),
    part('minute'),
    part('second'),
  );
  return Math.round((local - Math.floor(at.getTime() / 1000) * 1000) / 60000);
}

/** The local calendar day (YYYY-MM-DD) of an instant. */
export function localDay(at: Date, timezone: string): string {
  return new Date(at.getTime() + offsetMinutes(timezone, at) * 60000).toISOString().slice(0, 10);
}

/** Add whole days to a YYYY-MM-DD day. */
export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}

/** Parse a date or an instant with offset; a date means the start of that local day. */
export function instant(value: string, timezone: string): Date {
  const day = value.slice(0, 10);
  if (!dayValid(day)) throw new Problem(400, 'Invalid date');
  if (value.length > 10) {
    const parsed = new Date(value);
    if (!Number.isFinite(parsed.getTime())) throw new Problem(400, 'Invalid date');
    return parsed;
  }
  const midnight = Date.parse(`${day}T00:00:00Z`);
  return new Date(midnight - offsetMinutes(timezone, new Date(midnight)) * 60000);
}

/** The last instant of a local day (23:59:59). */
export function endOfDay(day: string, timezone: string): Date {
  return new Date(instant(addDays(day, 1), timezone).getTime() - 1000);
}

/** Parse a deadline: a date without a time is due at the end of that local day, never its start. */
export function deadline(value: string, timezone: string): Date {
  return value.length === 10 ? endOfDay(value, timezone) : instant(value, timezone);
}

/** Add calendar units to a YYYY-MM-DD day; a day past the end of the month becomes its last day. */
export function addToDay(day: string, amount: number, unit: RepeatUnit): string {
  if (unit === 'day' || unit === 'week') return addDays(day, amount * (unit === 'week' ? 7 : 1));
  const [year, month, date] = day.split('-').map(Number);
  const months = year * 12 + (month - 1) + amount * (unit === 'year' ? 12 : 1);
  const last = new Date(Date.UTC(Math.floor(months / 12), (months % 12) + 1, 0)).getUTCDate();
  return new Date(Date.UTC(Math.floor(months / 12), months % 12, Math.min(date, last)))
    .toISOString()
    .slice(0, 10);
}

export type RepeatingTask = {
  plannedFor: string | null;
  dueAt: Date | null;
  repeatEvery: number;
  repeatUnit: RepeatUnit;
  repeatFrom: RepeatOrigin;
};

/**
 * The dates of the task that follows a finished repeating one. Counting from 'finished' plans
 * it that long after the day it was finished. Counting from 'due' moves its own dates forward
 * by whole intervals until they are not in the past; a task without dates counts from 'finished'.
 */
export function nextOccurrence(
  task: RepeatingTask,
  finishedAt: Date,
  timezone: string,
): { plannedFor: string | null; dueAt: Date | null } {
  const today = localDay(finishedAt, timezone);
  const dueDay = task.dueAt && localDay(task.dueAt, timezone);
  const reference = dueDay ?? task.plannedFor;
  if (task.repeatFrom === 'finished' || !reference)
    return { plannedFor: addToDay(today, task.repeatEvery, task.repeatUnit), dueAt: null };
  let steps = 1;
  const shift = (day: string) => addToDay(day, steps * task.repeatEvery, task.repeatUnit);
  while (shift(reference) < today) steps++;
  return {
    plannedFor: task.plannedFor && shift(task.plannedFor),
    // Keep the local time of day of the deadline.
    dueAt:
      task.dueAt && dueDay
        ? new Date(
            instant(shift(dueDay), timezone).getTime() +
              (task.dueAt.getTime() - instant(dueDay, timezone).getTime()),
          )
        : null,
  };
}

export type DetectedDates = { occurredAt?: Date; plannedFor?: string; dueAt?: Date };
const deadlineWords = /(antes del?|hasta el|hasta|vence|para el|l[ií]mite|plazo)\s*$/i;

/**
 * Detect the first Spanish date in a capture: tasks get plannedFor (or dueAt after
 * deadline words), notes get occurredAt when the date is not in the future.
 */
export function detectDates(
  text: string,
  kind: string,
  now: Date,
  timezone: string,
): DetectedDates {
  const results = chrono.es.parse(
    text,
    { instant: now, timezone: offsetMinutes(timezone, now) },
    { forwardDate: kind === 'task' },
  );
  const found = results.find(writtenAsDate);
  if (!found) return {};
  let date = found.start.date();
  let timed = found.start.isCertain('hour');
  let day = localDay(date, timezone);
  // chrono-node reads «el lunes 19» as Monday at 19:00, «el lunes 7 a la 1 pm» as Monday at
  // 7 am, or drops the number. After a weekday, a bare number is the day of the month.
  const numbered =
    kind === 'task' && found.start.isCertain('weekday') && !found.start.isCertain('day')
      ? text
          .slice(found.index)
          .match(/^\p{L}+\s+(\d{1,2})\b(?![:.,]\d|\s*(?:[ap]\.?\s?m\b|h(?:rs?|oras?)?\b))/iu)
      : null;
  const dayOfMonth = Number(numbered?.[1]);
  if (dayOfMonth >= 1 && dayOfMonth <= 31) {
    day = nextDayOfMonth(dayOfMonth, localDay(now, timezone));
    // The time, if any, is the next result written as a time right after the number.
    const time = results.find(
      (r) =>
        r.index > found.index &&
        r.index - (found.index + found.text.length) < 12 &&
        r.start.isCertain('hour') &&
        !r.start.isCertain('day') &&
        writtenAsDate(r),
    );
    timed = Boolean(time);
    date = time
      ? new Date(
          instant(day, timezone).getTime() +
            (time.start.date().getTime() -
              instant(localDay(time.start.date(), timezone), timezone).getTime()),
        )
      : instant(day, timezone);
  }
  if (kind === 'note') {
    if (date.getTime() > now.getTime()) return {};
    return { occurredAt: timed ? date : instant(day, timezone) };
  }
  if (kind !== 'task') return {};
  if (deadlineWords.test(text.slice(0, found.index)))
    return { dueAt: timed ? date : endOfDay(day, timezone) };
  return timed ? { plannedFor: day, dueAt: date } : { plannedFor: day };
}

/**
 * Whether a chrono-node result is really a date or time. A bare number after an article
 * («antes del 5») is read as an hour, so a result without a day is kept only when it is
 * written as a time: «las 5», «5 pm», «5:30», «5 horas».
 */
function writtenAsDate(result: chrono.ParsedResult): boolean {
  if (result.start.isCertain('day') || result.start.isCertain('weekday')) return true;
  return /\blas?\b|:|\d\s*[ap]\.?\s?m\b|\bh(?:oras?)?\b/i.test(result.text);
}

/** A day of the month written alone, and whether deadline words come before it. */
export type DayMention = { day: number; deadline: boolean };

/**
 * Days of the month written alone («el 25», «día 8», «antes del 31»), which chrono-node does
 * not read as dates. They are only candidates: a number after an article may also be an amount
 * or a count, so JEV confirms which one, if any, is a date.
 */
export function dayMentions(text: string): DayMention[] {
  const found = new Map<number, boolean>();
  const pattern = /\b(?:del|el|d[ií]a|los)\s+(\d{1,2})(?![\d.,%:/-]|\s*(?:de|del)\s+[a-záéíóúñ])/gi;
  for (const match of text.matchAll(pattern)) {
    const day = Number(match[1]);
    if (day < 1 || day > 31) continue;
    const before = text.slice(0, match.index + match[0].length - match[1].length);
    const deadline = deadlineWords.test(before) || deadlineWords.test(text.slice(0, match.index));
    found.set(day, (found.get(day) ?? false) || deadline);
  }
  return [...found].map(([day, deadline]) => ({ day, deadline }));
}

/** The first day on or after `today` that falls on this day of the month (clamped in short months). */
export function nextDayOfMonth(day: number, today: string): string {
  const [year, month] = today.split('-');
  for (let months = 0; ; months++) {
    const candidate = addToDay(`${year}-${month}-${String(day).padStart(2, '0')}`, months, 'month');
    if (candidate >= today) return candidate;
  }
}
