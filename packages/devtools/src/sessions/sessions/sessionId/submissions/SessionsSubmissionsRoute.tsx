import { useState } from 'react';

import type { ISubmission } from '@zerospin/core/submission/types';

import type {
  IDevtoolsAggregateSessionEntry,
  IDevtoolsServiceSessionEntry,
} from '../../../../types.js';
import { useSubmissions } from '../../../../useSubmissions.js';
import { sessionsDatabaseTabStyles } from '../database/sessionsDatabaseTabStyles.js';
import { useAggregateSession, useServiceSession } from '../useSession.js';

export function SessionsSubmissionsRoute() {
  const aggregate = useAggregateSession();
  const service = useServiceSession();
  const session = aggregate ?? service;
  if (session?.readSubmissions === undefined) {
    return (
      <p style={sessionsDatabaseTabStyles.dbEmptyState}>
        Submissions are unavailable for this Session.
      </p>
    );
  }
  return <Submissions key={session.sessionId} session={session} />;
}

function Submissions(props: {
  readonly session:
    | IDevtoolsAggregateSessionEntry
    | IDevtoolsServiceSessionEntry;
}) {
  const { session } = props;
  const { data, hasOlder, hasNewer, loadOlder, loadNewer, loading, error } =
    useSubmissions({
      readSubmissions: session.readSubmissions!,
      subscribe: session.subscribe,
      getClient: () => session.getCommandDb()?.$client ?? null,
      getNodeId: () => session.getNodeState()?.nodeId ?? null,
    });
  return (
    <section
      aria-label="Submissions"
      aria-busy={loading}
      style={{ ...sessionsDatabaseTabStyles.tableScroll, fontSize: 12 }}
    >
      {error !== null && (
        <p
          role="alert"
          style={{ ...sessionsDatabaseTabStyles.errorText, padding: 10 }}
        >
          Could not load submissions. {error}
        </p>
      )}
      {!loading && !error && data.length === 0 && (
        <p style={sessionsDatabaseTabStyles.dbEmptyState}>No submissions.</p>
      )}
      {data.map(entry => (
        <SubmissionRow key={entry.pushIndex} entry={entry} />
      ))}
      {loading && <output style={{ padding: 10 }}>Loading submissions…</output>}
      {(hasNewer || hasOlder) && (
        <div style={{ padding: 10 }}>
          {hasNewer && (
            <button
              type="button"
              style={sessionsDatabaseTabStyles.tableToolbarButton}
              onClick={loadNewer}
            >
              Newer submissions
            </button>
          )}
          {hasOlder && (
            <button
              type="button"
              style={sessionsDatabaseTabStyles.tableToolbarButton}
              onClick={loadOlder}
            >
              Older submissions
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function SubmissionRow(props: { readonly entry: ISubmission }) {
  const { entry } = props;
  const { outcome } = entry;
  const [expanded, setExpanded] = useState(false);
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
          <strong style={{ flexBasis: '10em', textAlign: 'right' }}>
            {outcome === null ? (
              <span style={{ color: 'var(--zs-devtools-warning)' }}>
                Pending
              </span>
            ) : outcome._tag === 'Failure' ? (
              <span style={{ color: 'var(--zs-devtools-danger)' }}>
                {'phase' in outcome && outcome.phase === 'admission'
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
