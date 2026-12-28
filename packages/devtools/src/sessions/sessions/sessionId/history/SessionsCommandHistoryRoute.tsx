import { useState } from 'react';

import type { ICommandHistoryEntry } from '@zerospin/core/commandHistory/types';

import type {
  IDevtoolsAggregateSessionEntry,
  IDevtoolsServiceSessionEntry,
} from '../../../../types.js';
import { useCommandHistory } from '../../../../useCommandHistory.js';
import { sessionsDatabaseTabStyles } from '../database/sessionsDatabaseTabStyles.js';
import { useAggregateSession, useServiceSession } from '../useSession.js';

export function SessionsCommandHistoryRoute() {
  const aggregate = useAggregateSession();
  const service = useServiceSession();
  const session = aggregate ?? service;
  if (session?.commandHistory === undefined) {
    return (
      <p style={sessionsDatabaseTabStyles.dbEmptyState}>
        Command history is unavailable for this Session.
      </p>
    );
  }
  return <CommandHistory key={session.sessionId} session={session} />;
}

function CommandHistory(props: {
  readonly session:
    | IDevtoolsAggregateSessionEntry
    | IDevtoolsServiceSessionEntry;
}) {
  const { session } = props;
  const { data, hasOlder, loadOlder, loading, error } = useCommandHistory({
    session,
    limit: 50,
  });
  return (
    <section
      aria-label="Command History"
      aria-busy={loading}
      style={{ ...sessionsDatabaseTabStyles.tableScroll, fontSize: 12 }}
    >
      {error !== null && (
        <p
          role="alert"
          style={{ ...sessionsDatabaseTabStyles.errorText, padding: 10 }}
        >
          Could not load command history. {error.message}
        </p>
      )}
      {!loading && !error && data.length === 0 && (
        <p style={sessionsDatabaseTabStyles.dbEmptyState}>No commands yet.</p>
      )}
      {data.map(entry => (
        <HistoryRow
          key={
            entry.sessionId === null
              ? entry.id
              : `${entry.sessionId}:${entry.sessionIndex}`
          }
          entry={entry}
          sessionId={session.sessionId}
        />
      ))}
      {loading ? (
        <output style={{ padding: 10 }}>Loading command history…</output>
      ) : hasOlder ? (
        <div style={{ padding: 10 }}>
          <button
            type="button"
            style={sessionsDatabaseTabStyles.tableToolbarButton}
            onClick={loadOlder}
          >
            Load older commands
          </button>
        </div>
      ) : null}
    </section>
  );
}

function HistoryRow(props: {
  readonly entry: ICommandHistoryEntry;
  readonly sessionId: string;
}) {
  const { entry, sessionId } = props;
  const { outcome } = entry;
  const [expanded, setExpanded] = useState(false);
  const source =
    entry.sessionId === null
      ? 'Direct'
      : entry.sessionId === sessionId
        ? 'This Session'
        : 'Other Session';
  return (
    <details
      onToggle={event => setExpanded(event.currentTarget.open)}
      style={{ borderBottom: '1px solid var(--zs-devtools-border)' }}
    >
      <summary
        style={{
          display: 'list-item',
          padding: '7px 12px',
          cursor: 'pointer',
          backgroundColor: expanded ? 'var(--zs-devtools-selected)' : undefined,
        }}
      >
        <span
          style={{
            display: 'inline-flex',
            verticalAlign: 'middle',
            width: 'calc(100% - 2em)',
            flexWrap: 'wrap',
            alignItems: 'baseline',
            gap: '4px 16px',
          }}
        >
          <code style={{ flex: '1 1 12em', overflowWrap: 'anywhere' }}>
            {entry.commandName}@{entry.contractVersion}
          </code>
          <span style={{ color: 'var(--zs-devtools-muted)' }}>{source}</span>
          <strong style={{ flexBasis: '10em', textAlign: 'right' }}>
            {outcome === null ? (
              <span style={{ color: 'var(--zs-devtools-warning)' }}>
                Pending
              </span>
            ) : outcome._tag === 'Failure' ? (
              <span style={{ color: 'var(--zs-devtools-danger)' }}>
                {outcome.phase === 'admission'
                  ? 'Admission refused'
                  : 'Execution failed'}
              </span>
            ) : (
              <span style={{ color: 'var(--zs-devtools-success)' }}>
                Succeeded
              </span>
            )}
          </strong>
        </span>
      </summary>
      {expanded && (
        <pre
          style={{
            margin: 0,
            padding: '8px 12px',
            fontSize: 11,
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
            backgroundColor: 'var(--zs-devtools-surface-muted)',
          }}
        >
          {JSON.stringify(entry, null, 2)}
        </pre>
      )}
    </details>
  );
}
