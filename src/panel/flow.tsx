import {
  CheckCircledIcon,
  ChevronDownIcon,
  ClockIcon,
  CrossCircledIcon,
  Pencil1Icon,
  ReloadIcon,
  UpdateIcon,
} from '@radix-ui/react-icons';
import { Collapsible } from 'radix-ui';
import { type ReactNode, useState } from 'react';
import { api, type Catalog, type Entry, useData } from './api';
import { ActionButton, Choice, day, FormDialog, Labeled, Loading, time } from './ui';

type Answer =
  | { type: 'choice'; choice: string; confidence: number; probabilities: Record<string, number> }
  | { type: 'score'; score: number; confidence: number; probabilities: Record<string, number> }
  | { type: 'noul'; noul: number };
type Applied = {
  attribute: string;
  value: string | number | null;
  applied: boolean;
  threshold: number;
  answer: Answer;
};
type Attempt = {
  id: number;
  createdAt: string;
  durationMs: number;
  model: string | null;
  request: { state: { preferences: string[] } } | null;
  answers: Record<string, Applied> | null;
  error: string | null;
};
type FlowItem = {
  id: string;
  kind: string;
  title: string;
  status: string;
  source: string;
  area: string | null;
  context: string | null;
  effort: number | null;
  importance: number | null;
  parentId: string | null;
  repeatEvery: number | null;
  repeatUnit: string | null;
  repeatFrom: string | null;
  plannedFor: string | null;
  dueAt: string | null;
  occurredAt: string | null;
  attempts: number;
  error: string | null;
  createdAt: string;
  nextAttemptAt: string;
  classifications: Attempt[];
};

/** Every capture with the questions sent to JEV, its answers and the attributes applied. */
export function Flow({ catalog }: { catalog: Catalog }) {
  const { data, error, reload } = useData<FlowItem[]>('/admin/flow?limit=100', 5000);
  const projects = useData<Entry[]>('/entries?kind=project&open=true&limit=200').data ?? [];
  return (
    <div>
      <div className="row spread" style={{ marginBottom: 12 }}>
        <span className="muted small">Refreshes every 5 seconds</span>
        <ActionButton
          className="button icon"
          label="Refresh"
          icon={<ReloadIcon />}
          action={reload}
        />
      </div>
      {error && <p className="error">{error}</p>}
      {!data && !error && <Loading />}
      {data?.length === 0 && <p className="empty">No captures yet.</p>}
      <div className="item-group">
        {data?.map((item) => (
          <FlowCard
            key={item.id}
            item={item}
            catalog={catalog}
            projects={projects}
            reload={reload}
          />
        ))}
      </div>
    </div>
  );
}

const statusIcons: Record<string, ReactNode> = {
  classified: <CheckCircledIcon />,
  processing: <UpdateIcon />,
  pending: <ClockIcon />,
  failed: <CrossCircledIcon />,
};

type CardProps = {
  item: FlowItem;
  catalog: Catalog;
  projects: Entry[];
  reload: () => unknown;
};

function FlowCard({ item, catalog, projects, reload }: CardProps) {
  const latest = item.classifications[0];
  const facts = {
    area: item.area,
    project: projects.find((project) => project.id === item.parentId)?.title ?? item.parentId,
    context: item.context,
    effort: item.effort,
    importance: item.importance,
    repeat:
      item.repeatEvery && `every ${item.repeatEvery} ${item.repeatUnit} from ${item.repeatFrom}`,
    plannedFor: item.plannedFor && day(item.plannedFor),
    dueAt: item.dueAt && time(item.dueAt),
    occurredAt: item.occurredAt && time(item.occurredAt),
  };
  return (
    <Collapsible.Root className="item outline sm">
      <Collapsible.Trigger className="item-trigger">
        <div className="item-content">
          <div className="item-title">{item.title}</div>
          <div className="item-description small">
            {time(item.createdAt)} · {item.source} · {item.attempts} attempt(s)
          </div>
        </div>
        <div className="item-actions">
          <span className="badge">{item.kind}</span>
          <span className={`badge status ${item.status}`}>
            {statusIcons[item.status]}
            {item.status}
          </span>
          <ChevronDownIcon className="chevron" />
        </div>
      </Collapsible.Trigger>
      <Collapsible.Content className="item-footer">
        <div className="stack">
          <div className="row small">
            {Object.entries(facts)
              .filter(([, value]) => value != null)
              .map(([key, value]) => (
                <span key={key} className="badge">
                  {key}: {String(value)}
                </span>
              ))}
          </div>
          {item.status === 'classified' && (
            <div className="row">
              <EntryCorrection item={item} catalog={catalog} projects={projects} reload={reload} />
            </div>
          )}
          {item.error && (
            <div className="row">
              <span className="error">{item.error}</span>
              <span className="muted small">next attempt {time(item.nextAttemptAt)}</span>
              <ActionButton
                icon={<ReloadIcon />}
                action={() => api(`/admin/entries/${item.id}/retry`, 'POST')}
                done={reload}
              >
                Retry now
              </ActionButton>
            </div>
          )}
          {latest?.request?.state.preferences.length ? (
            <div className="small">
              <span className="muted">Preferences sent:</span>
              <ul>
                {latest.request.state.preferences.map((preference) => (
                  <li key={preference}>{preference}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {latest?.answers && <Answers answers={latest.answers} />}
          {item.classifications.length > 0 && (
            <div className="small muted">
              {item.classifications.map((c) => (
                <div key={c.id}>
                  {time(c.createdAt)} · {c.durationMs} ms · {c.model ?? '—'}
                  {c.error && <span className="error"> · {c.error}</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      </Collapsible.Content>
    </Collapsible.Root>
  );
}

/**
 * Correct what JEV decided for one Entry. A correction can also be saved as a preference so
 * the next similar capture is classified that way.
 */
function EntryCorrection({ item, catalog, projects, reload }: CardProps) {
  const initial = {
    area: item.area ?? '',
    project: '',
    preference: '',
    repeatEvery: String(item.repeatEvery ?? ''),
    repeatUnit: item.repeatUnit ?? 'month',
    repeatFrom: item.repeatFrom ?? 'due',
  };
  const task = item.kind === 'task';
  const [form, setForm] = useState(initial);
  const titles = projects.map((project) => project.title);
  const current = projects.find((project) => project.id === item.parentId)?.title ?? '';
  const suggestion = [
    form.area !== (item.area ?? '') && `"${item.title}" belongs to ${form.area}`,
    form.project && form.project !== current && `"${item.title}" belongs to "${form.project}"`,
  ]
    .filter(Boolean)
    .join('; ');
  return (
    <FormDialog
      title={`Correct "${item.title}"`}
      onOpen={() => setForm({ ...initial, project: current })}
      trigger={
        <button className="button sm" type="button">
          <Pencil1Icon /> Correct
        </button>
      }
      onSubmit={async () => {
        const parentId = projects.find((project) => project.title === form.project)?.id ?? null;
        const every = form.repeatEvery.trim() ? Number(form.repeatEvery) : null;
        const repeat = {
          repeatEvery: every,
          repeatUnit: every ? form.repeatUnit : null,
          repeatFrom: every ? form.repeatFrom : null,
        };
        const repeated =
          repeat.repeatEvery !== item.repeatEvery ||
          repeat.repeatUnit !== item.repeatUnit ||
          repeat.repeatFrom !== item.repeatFrom;
        const patch = {
          ...(form.area && form.area !== item.area && { area: form.area }),
          ...(parentId !== item.parentId && { parentId }),
          ...(task && repeated && repeat),
        };
        if (Object.keys(patch).length) await api(`/entries/${item.id}`, 'PATCH', patch);
        if (form.preference.trim())
          await api('/admin/preferences', 'POST', { kind: item.kind, text: form.preference });
        await reload();
      }}
    >
      <Labeled label="Area" name="area">
        <Choice
          value={form.area}
          options={catalog.areas}
          onChange={(area) => setForm({ ...form, area })}
        />
      </Labeled>
      <Labeled label="Project" name="parentId">
        <Choice
          value={form.project}
          options={titles}
          placeholder="No project"
          onChange={(project) => setForm({ ...form, project })}
          onClear={() => setForm({ ...form, project: '' })}
        />
      </Labeled>
      {task && (
        <Labeled label="Repeat every (empty: does not repeat)" name="repeatEvery">
          <div className="row">
            <input
              className="input"
              type="number"
              min={1}
              style={{ width: 90 }}
              value={form.repeatEvery}
              onChange={(e) => setForm({ ...form, repeatEvery: e.target.value })}
            />
            <Choice
              value={form.repeatUnit}
              options={catalog.repeatUnits}
              onChange={(repeatUnit) => setForm({ ...form, repeatUnit })}
            />
            <span className="muted small">from</span>
            <Choice
              value={form.repeatFrom}
              options={catalog.repeatOrigins}
              onChange={(repeatFrom) => setForm({ ...form, repeatFrom })}
            />
          </div>
        </Labeled>
      )}
      <Labeled label="Save as preference (optional)" name="text">
        <textarea
          className="textarea"
          placeholder="A general rule JEV should follow, in English"
          value={form.preference}
          onChange={(e) => setForm({ ...form, preference: e.target.value })}
        />
      </Labeled>
      {suggestion && suggestion !== form.preference && (
        <button
          className="button sm"
          type="button"
          onClick={() => setForm({ ...form, preference: suggestion })}
        >
          Use: {suggestion}
        </button>
      )}
    </FormDialog>
  );
}

function Answers({ answers }: { answers: Record<string, Applied> }) {
  return (
    <div className="table-container">
      <table className="table">
        <thead>
          <tr>
            <th>Question</th>
            <th>Answer</th>
            <th>Strength</th>
            <th>Applied</th>
            <th>Probabilities</th>
          </tr>
        </thead>
        <tbody>
          {Object.entries(answers).map(([id, applied]) => {
            const answer = applied.answer;
            const strength = answer.type === 'noul' ? answer.noul : answer.confidence;
            const shown =
              answer.type === 'choice'
                ? answer.choice
                : answer.type === 'score'
                  ? answer.score.toFixed(2)
                  : answer.noul.toFixed(2);
            return (
              <tr key={id}>
                <td>{id}</td>
                <td>
                  {shown}
                  {applied.value != null && String(applied.value) !== shown && (
                    <span className="muted"> → {String(applied.value)}</span>
                  )}
                </td>
                <td>
                  {strength.toFixed(2)} <span className="muted">≥ {applied.threshold}</span>
                </td>
                <td>{applied.applied ? 'yes' : 'no (NULL)'}</td>
                <td>
                  {'probabilities' in answer &&
                    Object.entries(answer.probabilities)
                      .sort((a, b) => b[1] - a[1])
                      .slice(0, 4)
                      .map(([key, value]) => (
                        <div key={key} className="row">
                          <span className="bar">
                            <span style={{ width: `${value * 100}%` }} />
                          </span>
                          <span className="mono">
                            {key.slice(0, 24)} {value.toFixed(2)}
                          </span>
                        </div>
                      ))}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
