import { useSyncExternalStore, type CSSProperties } from 'react';

import { NavLink, Outlet, useOutletContext } from 'react-router';

import type {
  IDevtoolsAggregateSessionEntry,
  IDevtoolsServiceSessionEntry,
} from '../../../types.js';

import { SessionPushControls } from './SessionPushControls.js';
import { useAggregateSession, useServiceSession } from './useSession.js';

const styles = {
  paneRoot: {
    flex: 1,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
  } satisfies CSSProperties,
  tabsHeader: {
    display: 'flex',
    alignItems: 'center',
    flexShrink: 0,
    backgroundColor: 'var(--zs-devtools-surface-muted)',
    borderBottom: '1px solid var(--zs-devtools-border)',
  } satisfies CSSProperties,
  tab: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    padding: '4px 12px 2px',
    fontSize: 12,
    fontWeight: 500,
    border: 'none',
    borderBottomWidth: 2,
    borderBottomStyle: 'solid',
    borderBottomColor: 'transparent',
    marginBottom: -1,
    backgroundColor: 'transparent',
    cursor: 'pointer',
    color: 'var(--zs-devtools-muted)',
    fontFamily: 'inherit',
    textDecoration: 'none',
  } satisfies CSSProperties,
  tabActive: {
    borderBottomColor: 'var(--zs-devtools-accent)',
    color: 'var(--zs-devtools-text)',
  } satisfies CSSProperties,
  tabContent: {
    flex: 1,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
  } satisfies CSSProperties,
} as const;

function FileJsonIcon(props: { readonly color: string }) {
  const { color } = props;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <path d="M10 12h4" />
      <path d="M10 16h7" />
    </svg>
  );
}

export function SessionPane() {
  const aggregateSession = useAggregateSession();
  const serviceSession = useServiceSession();

  if (aggregateSession !== undefined) {
    return <AggregateSessionPane session={aggregateSession} />;
  }

  if (serviceSession !== undefined) {
    return <ServiceSessionPane session={serviceSession} />;
  }

  throw new Error('Session not found');
}

type ISessionStateRows = readonly { key: string; value: unknown }[];

export function SessionStateRoute() {
  const rows = useOutletContext<ISessionStateRows>();
  return <SessionStateTable rows={rows} />;
}

function SessionStateTable({ rows }: { readonly rows: ISessionStateRows }) {
  const cellStyle = {
    padding: '8px 12px',
    borderBottom: '1px solid var(--zs-devtools-border)',
    textAlign: 'left',
  } satisfies CSSProperties;
  const codeStyle = {
    fontFamily: 'ui-monospace, monospace',
    fontSize: 11,
    backgroundColor: 'var(--zs-devtools-surface-muted)',
    borderRadius: 3,
    padding: '2px 4px',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  } satisfies CSSProperties;
  return (
    <div style={{ overflow: 'auto' }}>
      <table
        data-testid="session-state"
        style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}
      >
        <thead>
          <tr>
            <th scope="col" style={cellStyle}>
              Key
            </th>
            <th scope="col" style={cellStyle}>
              Value
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ key, value }) => (
            <tr key={key}>
              <th scope="row" style={{ ...cellStyle, fontWeight: 400 }}>
                <code style={codeStyle}>{key}</code>
              </th>
              <td style={cellStyle}>
                <code style={codeStyle}>
                  {typeof value === 'string'
                    ? value
                    : JSON.stringify(value, null, 2)}
                </code>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AggregateSessionPane(props: {
  readonly session: IDevtoolsAggregateSessionEntry;
}) {
  const { session } = props;

  const initialized = useSyncExternalStore(
    session.subscribe,
    session.getInitialized,
    session.getInitialized,
  );
  const isInitialized = initialized !== null;
  const nodeState = useSyncExternalStore(
    session.subscribe,
    session.getNodeState,
    session.getNodeState,
  );
  const aggregateIndex = useSyncExternalStore(
    session.subscribe,
    session.getAggregateIndex,
    session.getAggregateIndex,
  );
  const pushIndex = useSyncExternalStore(
    session.subscribe,
    session.getPushIndex,
    session.getPushIndex,
  );

  const rows: ISessionStateRows = [
    { key: 'initialized', value: isInitialized },
    { key: 'aggregateIndex', value: aggregateIndex },
    ...(nodeState == null ? [{ key: 'pushIndex', value: pushIndex }] : []),
    ...Object.entries(nodeState ?? {}).map(([key, value]) => ({
      key: `nodeState.${key}`,
      value,
    })),
  ];

  if (!isInitialized) return <SessionStateTable rows={rows} />;

  return (
    <div style={styles.paneRoot}>
      <SessionPushControls key={session.sessionId} />
      <div style={styles.tabsHeader}>
        <NavLink
          to="state"
          style={({ isActive }) => ({
            ...styles.tab,
            ...(isActive ? styles.tabActive : {}),
          })}
        >
          State
        </NavLink>
        <NavLink
          to="commands"
          style={({ isActive }) => ({
            ...styles.tab,
            ...(isActive ? styles.tabActive : {}),
          })}
        >
          <FileJsonIcon color="var(--zs-devtools-accent)" />
          Commands
        </NavLink>
        <NavLink
          to="database"
          style={({ isActive }) => ({
            ...styles.tab,
            ...(isActive ? styles.tabActive : {}),
          })}
        >
          <FileJsonIcon color="var(--zs-devtools-success)" />
          Database
        </NavLink>
        <NavLink
          to="logs"
          style={({ isActive }) => ({
            ...styles.tab,
            ...(isActive ? styles.tabActive : {}),
          })}
        >
          Logs
        </NavLink>
      </div>
      <div style={styles.tabContent}>
        <Outlet context={rows} />
      </div>
    </div>
  );
}

function ServiceSessionPane(props: {
  readonly session: IDevtoolsServiceSessionEntry;
}) {
  const { session } = props;

  const initialized = useSyncExternalStore(
    session.subscribe,
    session.getInitialized,
    session.getInitialized,
  );
  const nodeState = useSyncExternalStore(
    session.subscribe,
    session.getNodeState,
    session.getNodeState,
  );
  const serviceIndex = useSyncExternalStore(
    session.subscribe,
    session.getServiceIndex,
    session.getServiceIndex,
  );
  const rows: ISessionStateRows = [
    { key: 'initialized', value: initialized !== null },
    { key: 'serviceIndex', value: serviceIndex },
    ...Object.entries(nodeState ?? {}).map(([key, value]) => ({
      key: `nodeState.${key}`,
      value,
    })),
  ];
  if (initialized === null) return <SessionStateTable rows={rows} />;

  return (
    <div style={styles.paneRoot}>
      <div style={styles.tabsHeader}>
        <NavLink
          to="state"
          style={({ isActive }) => ({
            ...styles.tab,
            ...(isActive ? styles.tabActive : {}),
          })}
        >
          State
        </NavLink>
        <NavLink
          to="commands"
          style={({ isActive }) => ({
            ...styles.tab,
            ...(isActive ? styles.tabActive : {}),
          })}
        >
          Commands
        </NavLink>
        <NavLink
          to="database"
          style={({ isActive }) => ({
            ...styles.tab,
            ...(isActive ? styles.tabActive : {}),
          })}
        >
          <FileJsonIcon color="var(--zs-devtools-success)" />
          Database
        </NavLink>
        <NavLink
          to="logs"
          style={({ isActive }) => ({
            ...styles.tab,
            ...(isActive ? styles.tabActive : {}),
          })}
        >
          Logs
        </NavLink>
      </div>
      <div style={styles.tabContent}>
        <Outlet context={rows} />
      </div>
    </div>
  );
}
