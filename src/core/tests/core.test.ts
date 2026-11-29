import { randomUUID } from 'node:crypto';
import { jwtVerify } from 'jose';
import { describe, expect, it, vi } from 'vitest';
import { createAccessToken } from '../../platform/auth.js';
import { createClassifier } from '../../platform/decisions.js';
import {
  addToDay,
  dayMentions,
  deadline,
  detectDates,
  instant,
  localDay,
  nextDayOfMonth,
  nextOccurrence,
} from '../dates.js';
import { canParent } from '../entries.js';
import { areas, fieldsValid, valuesValid } from '../model.js';
import { dayDates, decide } from '../processing.js';
import {
  buildQuestions,
  interpret,
  intervals,
  type JevAnswer,
  questionsOf,
  repeatOf,
} from '../questions.js';
import { deriveNotices, doable, rankTasks, type TaskFacts } from '../tasks.js';

const lima = 'America/Lima';
const now = new Date('2026-10-11T15:00:00Z');

describe('core validation', () => {
  it('preserves falsy values and rejects invalid fields', () => {
    const number = randomUUID(),
      boolean = randomUUID(),
      text = randomUUID(),
      url = randomUUID();
    const fields = [
      { id: number, name: 'Number', type: 'number' as const },
      { id: boolean, name: 'Boolean', type: 'boolean' as const },
      { id: text, name: 'Text', type: 'text' as const },
      { id: url, name: 'Link', type: 'url' as const },
    ];
    expect(() =>
      valuesValid(fields, { [number]: 0, [boolean]: false, [text]: '', [url]: null }),
    ).not.toThrow();
    expect(() => valuesValid(fields, { [url]: 'ftp://x' })).toThrow('HTTP');
    expect(() =>
      fieldsValid([
        { id: number, name: 'a', type: 'text' },
        { id: number, name: 'b', type: 'text' },
      ]),
    ).toThrow('Duplicate');
    expect(() =>
      valuesValid([{ id: number, name: 'Choice', type: 'select', options: ['a'] }], {
        [number]: 'b',
      }),
    ).toThrow('selection');
  });
  it('only lets projects parent non-project Entries', () => {
    expect(canParent('project', 'task')).toBe(true);
    expect(canParent('project', 'project')).toBe(false);
    expect(canParent('task', 'task')).toBe(false);
  });
  it('signs source as authenticated identity', async () => {
    const token = await createAccessToken('codex', 'test-secret');
    const { payload } = await jwtVerify(token, new TextEncoder().encode('test-secret'), {
      audience: 'wingman',
      subject: 'Marcelo',
    });
    expect(payload.source).toBe('codex');
    await expect(createAccessToken('not a source', 'test-secret')).rejects.toThrow();
  });
});

describe('dates', () => {
  it('converts local days and detects Spanish dates', () => {
    expect(localDay(new Date('2026-10-12T03:00:00Z'), lima)).toBe('2026-10-11');
    expect(instant('2026-10-11', lima).toISOString()).toBe('2026-10-11T05:00:00.000Z');
    expect(detectDates('Llamar al banco mañana', 'task', now, lima)).toEqual({
      plannedFor: '2026-10-12',
    });
    expect(detectDates('Pagar luz mañana a las 3 pm', 'task', now, lima).dueAt?.toISOString()).toBe(
      '2026-10-12T20:00:00.000Z',
    );
    expect(
      detectDates('Entregar informe antes del viernes', 'task', now, lima).dueAt,
    ).toBeDefined();
    expect(detectDates('Ayer fui al cine', 'note', now, lima).occurredAt?.toISOString()).toBe(
      '2026-10-10T05:00:00.000Z',
    );
    expect(detectDates('Comprar pan', 'task', now, lima)).toEqual({});
  });
  it('makes a date-only deadline end at 23:59:59 local time', () => {
    expect(deadline('2026-12-25', lima).toISOString()).toBe('2026-12-26T04:59:59.000Z');
    expect(deadline('2026-12-25T10:00:00-05:00', lima).toISOString()).toBe(
      '2026-12-25T15:00:00.000Z',
    );
  });
  it('finds days of the month written alone as candidates', () => {
    expect(dayMentions('Pagar la tarjeta de crédito todos los meses el 25')).toEqual([
      { day: 25, deadline: false },
    ]);
    expect(dayMentions('Pagar el alquiler antes del 5')).toEqual([{ day: 5, deadline: true }]);
    expect(detectDates('Pagar el alquiler antes del 5', 'task', now, lima)).toEqual({});
    // now is Sunday 2026-10-11: «el lunes 19» is the 19th, not the next Monday.
    expect(detectDates('Comida de negocios el lunes 19', 'task', now, lima)).toEqual({
      plannedFor: '2026-10-19',
    });
    expect(
      detectDates('Comida el lunes 19 a la 1 pm', 'task', now, lima).dueAt?.toISOString(),
    ).toBe('2026-10-19T18:00:00.000Z');
    expect(detectDates('Comida el lunes', 'task', now, lima)).toEqual({ plannedFor: '2026-10-12' });
    expect(detectDates('Comida el lunes 19 a la 1 pm', 'task', now, lima).plannedFor).toBe(
      '2026-10-19',
    );
    expect(detectDates('Llamar el lunes a las 7', 'task', now, lima).dueAt?.toISOString()).toBe(
      '2026-10-12T12:00:00.000Z',
    );
    expect(detectDates('Llamar a las 5 pm', 'task', now, lima).dueAt).toBeDefined();
    expect(dayMentions('Renovar el SOAT antes del 10 de diciembre')).toEqual([]);
    expect(dayMentions('Comprar el 50% de las cosas y los 3 focos')).toEqual([
      { day: 3, deadline: false },
    ]);
    expect(dayMentions('Llamar a las 10:30')).toEqual([]);
  });
  it('dates a confirmed day of the month from the capture day', () => {
    expect(nextDayOfMonth(25, '2026-11-28')).toBe('2026-12-25');
    expect(nextDayOfMonth(28, '2026-11-28')).toBe('2026-11-28');
    expect(nextDayOfMonth(31, '2027-02-10')).toBe('2027-02-28');
    const mentions = [
      { day: 25, deadline: false },
      { day: 5, deadline: true },
    ];
    expect(dayDates(mentions, 25, now, lima)).toEqual({ plannedFor: '2026-10-25' });
    expect(dayDates(mentions, 5, now, lima).dueAt?.toISOString()).toBe('2026-11-06T04:59:59.000Z');
    expect(dayDates(mentions, undefined, now, lima)).toEqual({});
  });
  it('adds calendar units and clamps to the end of the month', () => {
    expect(addToDay('2026-10-11', 2, 'week')).toBe('2026-10-25');
    expect(addToDay('2026-01-31', 1, 'month')).toBe('2026-02-28');
    expect(addToDay('2026-11-15', 3, 'month')).toBe('2027-02-15');
    expect(addToDay('2028-02-29', 1, 'year')).toBe('2029-02-28');
  });
  it('computes the next occurrence of a repeating task', () => {
    const monthly = { repeatEvery: 1, repeatUnit: 'month' as const };
    // Finished the 11th (Lima); a bill due the 15th at 18:00 local repeats the 15th of next month.
    const bill = {
      ...monthly,
      repeatFrom: 'due' as const,
      plannedFor: null,
      dueAt: new Date('2026-10-15T23:00:00Z'),
    };
    expect(nextOccurrence(bill, now, lima)).toEqual({
      plannedFor: null,
      dueAt: new Date('2026-11-15T23:00:00Z'),
    });
    // Finished two months late: skip the occurrences already in the past.
    expect(
      nextOccurrence({ ...bill, dueAt: new Date('2026-07-15T23:00:00Z') }, now, lima).dueAt,
    ).toEqual(new Date('2026-10-15T23:00:00Z'));
    const cleaning = {
      repeatEvery: 1,
      repeatUnit: 'week' as const,
      repeatFrom: 'finished' as const,
      plannedFor: '2026-10-01',
      dueAt: null,
    };
    expect(nextOccurrence(cleaning, now, lima)).toEqual({ plannedFor: '2026-10-18', dueAt: null });
    // Counting from its date without having one falls back to the finish day.
    expect(
      nextOccurrence({ ...monthly, repeatFrom: 'due', plannedFor: null, dueAt: null }, now, lima),
    ).toEqual({ plannedFor: '2026-11-11', dueAt: null });
  });
});

describe('tasks', () => {
  const task = (patch: Partial<TaskFacts>): TaskFacts => ({
    id: randomUUID(),
    title: 'Tarea',
    area: 'maintenance',
    parentId: null,
    plannedFor: null,
    dueAt: null,
    createdAt: now,
    context: null,
    effort: null,
    importance: null,
    postponed: 0,
    skippedToday: false,
    ...patch,
  });
  it('ranks overdue and planned tasks first and hides future plans', () => {
    const overdue = task({ title: 'overdue', dueAt: new Date('2026-10-10T00:00:00Z') });
    const today = task({ title: 'today', plannedFor: '2026-10-11' });
    const future = task({ title: 'future', plannedFor: '2026-10-20' });
    const skipped = task({ title: 'skipped', plannedFor: '2026-10-11', skippedToday: true });
    const ranked = rankTasks([skipped, future, today, overdue], { now, today: '2026-10-11' });
    expect(ranked.map((t) => t.title)).toEqual(['overdue', 'today', 'skipped']);
  });
  it('puts tasks of the area of the moment first', () => {
    const ranked = rankTasks(
      [task({ title: 'home', area: 'maintenance' }), task({ title: 'job', area: 'employment' })],
      { now, today: '2026-10-11', area: 'employment' },
    );
    expect(ranked.map((t) => t.title)).toEqual(['job', 'home']);
  });
  it('leaves out only what cannot be done in the moment', () => {
    const moment = { now, today: '2026-10-11', context: 'home' as const, minutes: 15 };
    expect(doable({ context: 'outside', effort: 0 }, moment)).toBe(false);
    expect(doable({ context: 'phone', effort: 0 }, moment)).toBe(true);
    expect(doable({ context: 'computer', effort: 0 }, moment)).toBe(true);
    expect(doable({ context: 'home', effort: 1 }, moment)).toBe(false);
    expect(doable({ context: null, effort: null }, moment)).toBe(true);
    expect(doable({ context: 'computer', effort: 3 }, { now, today: '2026-10-11' })).toBe(true);
    const ranked = rankTasks(
      [
        task({ title: 'bulb', context: 'outside' }),
        task({ title: 'bath', context: 'home', effort: 0 }),
        task({ title: 'call', context: 'phone' }),
      ],
      moment,
    );
    expect(ranked.map((t) => t.title)).toEqual(['bath', 'call']);
  });
  it('derives passive notices', () => {
    const base = {
      kind: 'task' as const,
      attempts: 1,
      error: null,
      finishedAt: null,
      createdAt: now,
    };
    const notices = deriveNotices(
      [
        { ...base, id: 'a', title: 'A', dueAt: new Date('2026-10-11T10:00:00Z') },
        { ...base, id: 'b', title: 'B', dueAt: new Date('2026-10-11T20:00:00Z') },
        { ...base, id: 'c', title: 'C', dueAt: null, attempts: 3, error: 'JEV HTTP 500' },
      ],
      now,
    );
    expect(notices.map((n) => n.type).sort()).toEqual(['dueSoon', 'overdue', 'processingFailed']);
  });
});

const probabilities = (keys: string[], selected: string) =>
  Object.fromEntries(keys.map((key) => [key, key === selected ? 1 : 0]));

describe('questions', () => {
  it('asks per kind, maps projects and applies thresholds', () => {
    const projectId = randomUUID();
    const definitions = buildQuestions('task', [
      { id: projectId, title: 'Casa nueva', text: 'Casa nueva' },
    ]);
    expect(Object.keys(definitions)).toEqual([
      'area',
      'context',
      'effort',
      'importance',
      'interval',
      'anchor',
      'project',
    ]);
    expect(Object.keys(buildQuestions('note', []))).toEqual(['area']);
    expect(Object.keys(buildQuestions('task', [], false, [25]))).toContain('day');
    expect(Object.keys(buildQuestions('note', [], false, [25]))).not.toContain('day');
    const answers: Record<string, JevAnswer> = {
      area: {
        type: 'choice',
        choice: 'maintenance',
        confidence: 0.1,
        probabilities: probabilities(Object.keys(areas), 'maintenance'),
      },
      context: { type: 'choice', choice: 'home', confidence: 0.3, probabilities: {} },
      effort: { type: 'score', score: 1.4, confidence: 0.9, probabilities: {} },
      importance: { type: 'score', score: 2.6, confidence: 0.2, probabilities: {} },
      interval: { type: 'choice', choice: 'none', confidence: 1, probabilities: {} },
      anchor: { type: 'choice', choice: 'calendar', confidence: 0.9, probabilities: {} },
      project: { type: 'choice', choice: 'Casa nueva', confidence: 0.9, probabilities: {} },
    };
    const { attributes, applied } = interpret(definitions, answers);
    expect(attributes).toEqual({ area: 'maintenance', effort: 1, parentId: projectId });
    expect(applied.context.applied).toBe(false);
    expect(applied.anchor.applied).toBe(false);
  });
  it('turns the interval and origin answers into a repeat rule', () => {
    const definitions = buildQuestions('task', []);
    const answers = (
      interval: string,
      confidence: number,
      anchor: string,
      anchorConfidence = 0.9,
    ) =>
      interpret(definitions, {
        area: { type: 'choice', choice: 'maintenance', confidence: 1, probabilities: {} },
        context: { type: 'choice', choice: 'home', confidence: 0, probabilities: {} },
        effort: { type: 'score', score: 1, confidence: 0, probabilities: {} },
        importance: { type: 'score', score: 1, confidence: 0, probabilities: {} },
        interval: { type: 'choice', choice: interval, confidence, probabilities: {} },
        anchor: { type: 'choice', choice: anchor, confidence: anchorConfidence, probabilities: {} },
      }).attributes;
    expect(repeatOf(answers('quarterly', 0.95, 'completion'), true)).toEqual({
      repeatEvery: 3,
      repeatUnit: 'month',
      repeatFrom: 'finished',
    });
    expect(repeatOf(answers('biweekly', 0.95, 'calendar', 0.4), true)?.repeatFrom).toBe('due');
    expect(repeatOf(answers('biweekly', 0.95, 'calendar', 0.4), false)).toEqual({
      repeatEvery: 2,
      repeatUnit: 'week',
      repeatFrom: 'finished',
    });
    expect(repeatOf(answers('monthly', 0.8, 'calendar'), true)).toBeUndefined();
    expect(repeatOf(answers('none', 1, 'calendar'), true)).toBeUndefined();
  });
  it('decides the kind of a capture without one and drops task answers for notes', () => {
    const definitions = buildQuestions('note', [], true);
    expect(Object.keys(definitions)).toEqual([
      'destination',
      'area',
      'context',
      'effort',
      'importance',
      'interval',
      'anchor',
    ]);
    const answers = (task: number): Record<string, JevAnswer> => ({
      destination: {
        type: 'choice',
        choice: task >= 0.5 ? 'task' : 'note',
        confidence: 0.9,
        probabilities: { task, note: 1 - task },
      },
      area: { type: 'choice', choice: 'maintenance', confidence: 0.9, probabilities: {} },
      context: { type: 'choice', choice: 'home', confidence: 0.9, probabilities: {} },
      effort: { type: 'score', score: 1, confidence: 0.9, probabilities: {} },
      importance: { type: 'score', score: 2, confidence: 0.9, probabilities: {} },
      interval: { type: 'choice', choice: 'weekly', confidence: 0.95, probabilities: {} },
      anchor: { type: 'choice', choice: 'completion', confidence: 0.9, probabilities: {} },
    });
    expect(interpret(definitions, answers(0.5)).attributes).toEqual({
      kind: 'task',
      area: 'maintenance',
      context: 'home',
      effort: 1,
      importance: 2,
      repeatInterval: 'weekly',
      repeatFrom: 'finished',
    });
    const note = interpret(definitions, answers(0.2));
    expect(note.attributes).toEqual({ kind: 'note', area: 'maintenance' });
    expect(note.applied.effort.applied).toBe(false);
  });
  it('reads the dates of an undecided capture once its kind is known', () => {
    const entry = { text: 'Llamar al banco mañana', request: {}, createdAt: now };
    expect(decide(entry, 'task', lima)).toEqual({
      kind: 'task',
      plannedFor: '2026-10-12',
      dueAt: undefined,
    });
    expect(decide(entry, 'note', lima)).toEqual({ kind: 'note', occurredAt: undefined });
    expect(
      decide({ ...entry, request: { plannedFor: '2026-11-01' } }, 'task', lima).plannedFor,
    ).toBe('2026-11-01');
    expect(
      decide({ ...entry, text: 'Ayer fui al cine' }, 'note', lima).occurredAt?.toISOString(),
    ).toBe('2026-10-10T05:00:00.000Z');
  });
});

describe('JEV transport', () => {
  it('sends state and questions and validates each answer type', async () => {
    const definitions = buildQuestions('task', []);
    const body = {
      model: 'jev-1.13.0',
      answers: {
        area: {
          type: 'choice',
          choice: 'maintenance',
          confidence: 0.95,
          probabilities: probabilities(Object.keys(areas), 'maintenance'),
        },
        context: {
          type: 'choice',
          choice: 'outside',
          confidence: 0.9,
          probabilities: probabilities(['home', 'computer', 'outside', 'phone'], 'outside'),
        },
        effort: {
          type: 'score',
          score: 0.2,
          confidence: 0.8,
          probabilities: probabilities(['0', '1', '2', '3'], '0'),
        },
        importance: {
          type: 'score',
          score: 1,
          confidence: 0.8,
          probabilities: probabilities(['0', '1', '2', '3'], '1'),
        },
        interval: {
          type: 'choice',
          choice: 'none',
          confidence: 1,
          probabilities: probabilities([...Object.keys(intervals), 'none'], 'none'),
        },
        anchor: {
          type: 'choice',
          choice: 'none',
          confidence: 1,
          probabilities: probabilities(['calendar', 'completion', 'none'], 'none'),
        },
      },
    };
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify(body)))
      .mockResolvedValueOnce(new Response('{}', { status: 429 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ...body,
            answers: { ...body.answers, area: { type: 'noul', noul: 1 } },
          }),
        ),
      );
    const classify = createClassifier('test-key', 'jev-1.13.0', request);
    const state = { kind: 'task', text: 'Comprar pan', preferences: [] };
    const result = await classify(state, questionsOf(definitions));
    expect(interpret(definitions, result.answers).attributes).toEqual({
      area: 'maintenance',
      context: 'outside',
      effort: 0,
      importance: 1,
    });
    const sent = JSON.parse(request.mock.calls[0][1]?.body as string);
    expect(sent.state.text).toBe('Comprar pan');
    await expect(classify(state, questionsOf(definitions))).rejects.toThrow('429');
    await expect(classify(state, questionsOf(definitions))).rejects.toThrow('Invalid JEV');
  });
});
