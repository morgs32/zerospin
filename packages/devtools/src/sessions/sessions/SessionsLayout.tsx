import { useEffect, useState, type CSSProperties } from 'react';

import type { ISessionId } from '@zerospin/core/aggregateSession/types';
import { Outlet, useMatch, useNavigate } from 'react-router';
import { useStore } from 'zustand/react';
import { useShallow } from 'zustand/react/shallow';

import type {
  IDevtoolsAggregateSessionEntry,
  IDevtoolsServiceSessionEntry,
} from '../../types.js';
import { zerospinDevtoolsStore } from '../../zerospinDevtoolsStore.js';
import {
  ServiceSessionsClaimsCell,
  SessionsClaimsCell,
} from '../SessionsClaimsCell.js';
import { SessionsDataCell } from '../SessionsDataCell.js';

const styles = {
  root: {
    fontFamily: 'system-ui, sans-serif',
    display: 'flex',
    alignItems: 'stretch',
    minHeight: 200,
    height: '100%',
    boxSizing: 'border-box',
  } satisfies CSSProperties,
  sessionsPane: {
    flex: '0 0 25%',
    minWidth: 0,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
    borderRight: '1px solid var(--zs-devtools-border)',
  } satisfies CSSProperties,
  tableScroll: {
    flex: 1,
    minHeight: 0,
    overflowX: 'auto',
    overflowY: 'auto',
  } satisfies CSSProperties,
  table: {
    width: 'max-content',
    minWidth: '100%',
    tableLayout: 'fixed',
    fontSize: 12,
    borderCollapse: 'collapse',
  } satisfies CSSProperties,
  tableHeader: {
    whiteSpace: 'nowrap',
    backgroundColor: 'var(--zs-devtools-surface-muted)',
    position: 'sticky',
    top: 0,
    zIndex: 1,
  } satisfies CSSProperties,
  tr: {
    borderBottom: '1px solid var(--zs-devtools-border)',
    cursor: 'pointer',
  } satisfies CSSProperties,
  td: {
    padding: '4px 12px',
  } satisfies CSSProperties,
  thSession: {
    padding: '4px 12px',
    fontWeight: 500,
    textAlign: 'left',
    color: 'var(--zs-devtools-muted)',
    width: 100,
  } satisfies CSSProperties,
  thKind: {
    padding: '4px 12px',
    fontWeight: 500,
    textAlign: 'left',
    color: 'var(--zs-devtools-muted)',
    width: 70,
  } satisfies CSSProperties,
  thSessionName: {
    padding: '4px 12px',
    fontWeight: 500,
    textAlign: 'left',
    color: 'var(--zs-devtools-muted)',
    width: 220,
  } satisfies CSSProperties,
  thActor: {
    padding: '4px 12px',
    fontWeight: 500,
    textAlign: 'left',
    color: 'var(--zs-devtools-muted)',
    width: 220,
  } satisfies CSSProperties,
  tdSession: {
    padding: '4px 12px',
    color: 'var(--zs-devtools-identity)',
    fontFamily: 'ui-monospace, monospace',
    width: 100,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    verticalAlign: 'middle',
  } satisfies CSSProperties,
  tdKind: {
    padding: '4px 12px',
    color: 'var(--zs-devtools-text)',
    fontFamily: 'ui-monospace, monospace',
    width: 70,
    verticalAlign: 'middle',
  } satisfies CSSProperties,
  tdCopyCell: {
    padding: '4px 12px',
    color: 'var(--zs-devtools-text)',
    fontFamily: 'ui-monospace, monospace',
    width: 220,
    overflow: 'hidden',
    verticalAlign: 'middle',
    boxSizing: 'border-box',
  } satisfies CSSProperties,
  tdActorCell: {
    padding: '4px 12px',
    color: 'var(--zs-devtools-text)',
    fontFamily: 'ui-monospace, monospace',
    width: 220,
    overflow: 'hidden',
    verticalAlign: 'middle',
    boxSizing: 'border-box',
  } satisfies CSSProperties,
  detailPane: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
  } satisfies CSSProperties,
} as const;

export function SessionsLayout() {
  const aggregateSessions = useStore(
    zerospinDevtoolsStore,
    useShallow(
      (state): Array<IDevtoolsAggregateSessionEntry> =>
        Array.from(state.aggregateSessionsById.values()),
    ),
  );
  const serviceSessions = useStore(
    zerospinDevtoolsStore,
    useShallow(
      (state): Array<IDevtoolsServiceSessionEntry> =>
        Array.from(state.serviceSessionsById.values()),
    ),
  );

  const sessionMatch = useMatch('/sessions/:sessionId/*');
  const sessionIdParam =
    typeof sessionMatch?.params.sessionId === 'string'
      ? sessionMatch.params.sessionId
      : undefined;

  const navigate = useNavigate();
  const [hoveredRowSessionId, setHoveredRowSessionId] =
    useState<ISessionId | null>(null);

  useEffect(() => {
    if (aggregateSessions.length === 0 && serviceSessions.length === 0) {
      if (sessionIdParam !== undefined) {
        void navigate('/sessions', { replace: true });
      }
      return;
    }

    if (sessionIdParam === undefined) {
      const firstAggregateSession = aggregateSessions[0];
      if (firstAggregateSession !== undefined) {
        void navigate(`/sessions/${firstAggregateSession.sessionId}/commands`, {
          replace: true,
        });
        return;
      }

      const firstServiceSession = serviceSessions[0];
      if (firstServiceSession !== undefined) {
        void navigate(`/sessions/${firstServiceSession.sessionId}/database`, {
          replace: true,
        });
      }
      return;
    }

    const idIsValid =
      aggregateSessions.some(x => x.sessionId === sessionIdParam) ||
      serviceSessions.some(x => x.sessionId === sessionIdParam);
    if (!idIsValid) {
      const firstAggregateSession = aggregateSessions[0];
      if (firstAggregateSession !== undefined) {
        void navigate(`/sessions/${firstAggregateSession.sessionId}/commands`, {
          replace: true,
        });
        return;
      }

      const firstServiceSession = serviceSessions[0];
      if (firstServiceSession !== undefined) {
        void navigate(`/sessions/${firstServiceSession.sessionId}/database`, {
          replace: true,
        });
      }
    }
  }, [aggregateSessions, serviceSessions, sessionIdParam, navigate]);

  return (
    <div style={styles.root}>
      <div style={styles.sessionsPane}>
        <div style={styles.tableScroll}>
          <table style={styles.table}>
            <colgroup>
              <col style={{ width: 70 }} />
              <col style={{ width: 100 }} />
              <col style={{ width: 100 }} />
              <col style={{ width: 220 }} />
              <col style={{ width: 220 }} />
            </colgroup>
            <thead style={styles.tableHeader}>
              <tr>
                <th style={styles.thKind}>Kind</th>
                <th style={styles.thSession}>Actor name</th>
                <th style={styles.thSession}>Session name</th>
                <th style={styles.thSessionName}>Session ID</th>
                <th style={styles.thActor}>Claims</th>
              </tr>
            </thead>
            <tbody>
              {aggregateSessions.length === 0 &&
              serviceSessions.length === 0 ? (
                <tr style={styles.tr}>
                  <td
                    colSpan={5}
                    style={{ ...styles.td, color: 'var(--zs-devtools-muted)' }}
                  >
                    No sessions
                  </td>
                </tr>
              ) : (
                <>
                  {aggregateSessions.map(session => {
                    const isSelected =
                      sessionIdParam !== undefined &&
                      session.sessionId === sessionIdParam;
                    const isRowHovered =
                      hoveredRowSessionId !== null &&
                      hoveredRowSessionId === session.sessionId;
                    return (
                      <tr
                        key={`aggregate:${session.sessionId}`}
                        onClick={() => {
                          void navigate(
                            `/sessions/${session.sessionId}/commands`,
                          );
                        }}
                        onMouseEnter={() =>
                          setHoveredRowSessionId(session.sessionId)
                        }
                        onMouseLeave={() => setHoveredRowSessionId(null)}
                        style={{
                          ...styles.tr,
                          backgroundColor: isSelected
                            ? 'var(--zs-devtools-selected)'
                            : isRowHovered
                              ? 'var(--zs-devtools-hover)'
                              : 'transparent',
                        }}
                      >
                        <td style={styles.tdKind}>aggregate</td>
                        <td
                          style={styles.tdSession}
                          title={session.sessionDefinition.actorName}
                        >
                          {session.sessionDefinition.actorName}
                        </td>
                        <td
                          style={styles.tdSession}
                          title={`${session.sessionDefinition.aggregateName}/${session.sessionDefinition.sessionName}`}
                        >
                          {session.sessionDefinition.sessionName}
                        </td>
                        <SessionsDataCell
                          text={session.sessionId}
                          ariaLabel="Copy session id"
                          tdStyle={styles.tdCopyCell}
                        />
                        <SessionsClaimsCell
                          session={session}
                          tdStyle={styles.tdActorCell}
                        />
                      </tr>
                    );
                  })}
                  {serviceSessions.map(session => {
                    const isSelected =
                      sessionIdParam !== undefined &&
                      session.sessionId === sessionIdParam;
                    const isRowHovered =
                      hoveredRowSessionId !== null &&
                      hoveredRowSessionId === session.sessionId;
                    return (
                      <tr
                        key={`service:${session.sessionId}`}
                        onClick={() => {
                          void navigate(
                            `/sessions/${session.sessionId}/database`,
                          );
                        }}
                        onMouseEnter={() =>
                          setHoveredRowSessionId(session.sessionId)
                        }
                        onMouseLeave={() => setHoveredRowSessionId(null)}
                        style={{
                          ...styles.tr,
                          backgroundColor: isSelected
                            ? 'var(--zs-devtools-selected)'
                            : isRowHovered
                              ? 'var(--zs-devtools-hover)'
                              : 'transparent',
                        }}
                      >
                        <td style={styles.tdKind}>service</td>
                        <td style={styles.tdSession} title={session.actorName}>
                          {session.actorName}
                        </td>
                        <td
                          style={styles.tdSession}
                          title={`${session.serviceName}/${session.sessionName}`}
                        >
                          {session.sessionName}
                        </td>
                        <SessionsDataCell
                          text={session.sessionId}
                          ariaLabel="Copy session id"
                          tdStyle={styles.tdCopyCell}
                        />
                        <ServiceSessionsClaimsCell
                          session={session}
                          tdStyle={styles.tdActorCell}
                        />
                      </tr>
                    );
                  })}
                </>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div style={styles.detailPane}>
        <Outlet />
      </div>
    </div>
  );
}
