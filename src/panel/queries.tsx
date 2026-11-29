import { CheckIcon, PlayIcon, PlusIcon, TrashIcon } from '@radix-ui/react-icons';
import { useState } from 'react';
import { api, useData } from './api';
import { ActionButton, confirm, Loading } from './ui';

type Query = { id: string; name: string; sql: string };
type Result = { columns: string[]; rows: unknown[][]; truncated: boolean };

/** Saved read-only queries: a named SELECT, tested here before saving. */
export function Queries() {
  const { data, error, reload } = useData<Query[]>('/queries');
  const [selected, setSelected] = useState<string>('new');
  const current = data?.find((query) => query.id === selected);
  if (!data && !error) return <Loading />;
  return (
    <div className="grid-2">
      <div>
        <div className="list">
          {data?.map((query) => (
            <button
              key={query.id}
              type="button"
              className="list-item"
              data-active={query.id === selected}
              onClick={() => setSelected(query.id)}
            >
              {query.name}
            </button>
          ))}
        </div>
        <div style={{ marginTop: 12 }}>
          <button
            className="button"
            type="button"
            disabled={selected === 'new'}
            onClick={() => setSelected('new')}
          >
            <PlusIcon /> Query
          </button>
        </div>
        {error && <p className="error">{error}</p>}
      </div>
      <QueryEditor
        key={current?.id ?? 'new'}
        query={current}
        onSaved={async (id) => {
          await reload();
          setSelected(id);
        }}
      />
    </div>
  );
}

function QueryEditor(props: { query?: Query; onSaved: (id: string) => unknown }) {
  const [name, setName] = useState(props.query?.name ?? '');
  const [sql, setSql] = useState(props.query?.sql ?? '');
  const [result, setResult] = useState<Result>();
  const { query } = props;
  const changed = name !== (query?.name ?? '') || sql !== (query?.sql ?? '');
  return (
    <div className="stack" style={{ minWidth: 0 }}>
      <input
        className="input"
        placeholder="Name, e.g. Spending by month"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <textarea
        className="textarea mono"
        rows={10}
        spellCheck={false}
        placeholder="SELECT ... (read only, one statement, up to 1000 rows)"
        value={sql}
        onChange={(e) => setSql(e.target.value)}
      />
      <div className="row">
        <ActionButton
          icon={<PlayIcon />}
          disabled={!sql.trim()}
          action={async () => setResult(await api<Result>('/admin/queries/test', 'POST', { sql }))}
        >
          Test
        </ActionButton>
        <ActionButton
          icon={<CheckIcon />}
          disabled={!changed || !name.trim() || !sql.trim()}
          action={async () => {
            const saved = await api<Query>(
              query ? `/admin/queries/${query.id}` : '/admin/queries',
              query ? 'PATCH' : 'POST',
              { name, sql },
            );
            await props.onSaved(saved.id);
          }}
        >
          Save
        </ActionButton>
        {query && (
          <ActionButton
            className="button icon"
            label="Delete query"
            icon={<TrashIcon />}
            action={async () => {
              if (!(await confirm(`Delete query "${query.name}"?`))) return;
              await api(`/admin/queries/${query.id}`, 'DELETE');
              await props.onSaved('new');
            }}
          />
        )}
      </div>
      {result && <ResultTable result={result} />}
    </div>
  );
}

const shown = (value: unknown) =>
  value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);

function ResultTable({ result }: { result: Result }) {
  return (
    <div>
      <p className="muted small">
        {result.rows.length} row(s){result.truncated && ', more were cut'}
      </p>
      <div className="table-container">
        <table className="table">
          <thead>
            <tr>
              {result.columns.map((column, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: columns may repeat names and never reorder
                <th key={i}>{column}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {result.rows.map((row, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: result rows have no identity
              <tr key={i}>
                {row.map((value, j) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: cells follow the column order
                  <td key={j}>{shown(value)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
