import { useEffect, useEffectEvent, useMemo, useState } from 'react';

import { Button } from '@base-ui/react/button';
import { CatchBoundary } from '@tanstack/react-router';
import {
  stageServiceSessionCommand,
  useConnectedAggregateSession,
  useLiveQuery,
  useSession,
  useSubmissions,
} from '@zerospin/react';

import {
  invitationResponseId,
  InvitationResponses,
  type IInviteeSession,
  type IStagedResponse,
  type ITeamOffers,
} from './InvitationResponses.tsx';
import { layer } from './zerospin/browserLayer.ts';
// oxlint-disable-next-line import/default -- Vite emits a URL for this SharedWorker.
import inviteeWorker from './zerospin/invitee.worker?sharedworker&url';
import { inviteeSession } from './zerospin/inviteeSession.ts';
import { emailCheckV1 } from './zerospin/models/emailCheckV1.ts';
import { teamInvitationV1 } from './zerospin/models/teamInvitationV1.ts';
import { usersSession } from './zerospin/usersSession.ts';

export function InvitationInbox(props: {
  onOpenTeam: (teamId: string) => void;
  clearError: () => void;
}) {
  const { onOpenTeam, clearError } = props;
  const session = useSession(usersSession);
  const { data: check } = useLiveQuery({
    session,
    query: db => db.findFirst(emailCheckV1),
  });
  const { data: invitations } = useLiveQuery({
    session,
    query: db =>
      db.findMany(teamInvitationV1, {
        orderBy: { createdAt: 'desc' },
      }),
  });
  const [online, setOnline] = useState(() => navigator.onLine);
  const checking = check?.status === 'pending';
  function refresh() {
    if (!navigator.onLine || checking) return;
    clearError();
    stageServiceSessionCommand({
      session,
      contractName: 'refreshInvitations',
      payload: {},
    });
  }
  const checkOnFocus = useEffectEvent(refresh);
  useEffect(() => {
    function updateConnection() {
      setOnline(navigator.onLine);
      if (navigator.onLine) checkOnFocus();
    }
    updateConnection();
    window.addEventListener('focus', checkOnFocus);
    window.addEventListener('online', updateConnection);
    window.addEventListener('offline', updateConnection);
    return () => {
      window.removeEventListener('focus', checkOnFocus);
      window.removeEventListener('online', updateConnection);
      window.removeEventListener('offline', updateConnection);
    };
  }, [session]);

  // Keep the owning Session mounted through a lost or expired offer. The
  // Session owns delivery. React only tracks which outcome to wait for.
  const [responseState, setResponseState] = useState<{
    session: typeof session;
    submissions: (IStagedResponse & { failure?: string })[];
  }>(() => ({ session, submissions: [] }));
  const responses =
    responseState.session === session ? responseState.submissions : [];
  function onStaged(submission: IStagedResponse) {
    const { aggregateId, sessionId, sessionIndex, commandName, payload } =
      submission;
    setResponseState(current => ({
      session,
      submissions: [
        ...(current.session === session ? current.submissions : []).filter(
          item =>
            item.aggregateId !== aggregateId ||
            item.payload.invitationId !== payload.invitationId,
        ),
        {
          aggregateId,
          sessionId,
          sessionIndex,
          commandName,
          payload: { invitationId: payload.invitationId },
        },
      ],
    }));
  }
  function onSettled(submission: IStagedResponse, failure: string | null) {
    setResponseState(current =>
      current.session === session
        ? {
            session,
            submissions: current.submissions.flatMap(item => {
              if (item !== submission) return [item];
              return failure === null ? [] : [{ ...item, failure }];
            }),
          }
        : current,
    );
  }

  // Invitations from the same Team share one invitee Session.
  const [now, setNow] = useState(Date.now);
  let nextExpiry = Infinity;
  const offers = new Map<string, ITeamOffers['invitations']>();
  const past = [];
  for (const { aggregateId, resource } of invitations) {
    if (resource.status !== 'pending' || resource.expiresAt <= now) {
      past.push({ teamId: aggregateId, invitation: resource });
      continue;
    }
    nextExpiry = Math.min(nextExpiry, resource.expiresAt);
    const group = offers.get(aggregateId) ?? [];
    group.push(resource);
    offers.set(aggregateId, group);
  }
  const pending = responses.filter(item => item.failure === undefined);
  for (const { aggregateId } of pending) {
    if (!offers.has(aggregateId)) offers.set(aggregateId, []);
  }
  const hidden = responses.filter(
    item =>
      !invitations.some(
        ({ aggregateId, resource }) =>
          item.aggregateId === aggregateId &&
          item.payload.invitationId === resource.id,
      ),
  );
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      nextExpiry - Date.now(),
    );
    return () => window.clearTimeout(timer);
  }, [nextExpiry, now]);

  return (
    <>
      {check?.status === 'failed' && (
        <p role="alert">Could not check your verified email addresses.</p>
      )}
      {online ? (
        <Button className="secondary" disabled={checking} onClick={refresh}>
          {checking
            ? 'Checking email…'
            : check?.status === 'failed'
              ? 'Retry email check'
              : 'Refresh invitations'}
        </Button>
      ) : (
        <p>
          Offline. Reconnect to check your email addresses and send queued
          responses.
        </p>
      )}
      {!checking && offers.size === 0 && <p>No new invitations.</p>}
      <ul aria-live="polite">
        {Array.from(offers, ([teamId, group]) => {
          const props = {
            teamId,
            invitations: group,
            online,
            onStaged,
            onSettled,
            pending: pending.filter(item => item.aggregateId === teamId),
          };
          return (
            <CatchBoundary
              key={teamId}
              getResetKey={() => online}
              errorComponent={({ reset }) => (
                <InvitationResponses {...props} session={null} retry={reset} />
              )}
            >
              <TeamOffers {...props} />
            </CatchBoundary>
          );
        })}
        {hidden.map(item => (
          <li
            className="invitation"
            key={JSON.stringify([item.sessionId, item.sessionIndex])}
          >
            <strong>Team {item.aggregateId}</strong>
            {item.failure === undefined ? (
              'Waiting for the team…'
            ) : (
              <div role="alert">
                {item.failure}{' '}
                <Button
                  className="secondary"
                  onClick={() => onSettled(item, null)}
                >
                  Dismiss
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {past.length > 0 && <h2>Past invitations</h2>}
      <ul aria-live="polite">
        {past.map(({ teamId, invitation }) => (
          <li
            className="invitation"
            key={JSON.stringify([teamId, invitation.id])}
          >
            <div>
              <strong>Team {teamId}</strong> · {invitation.role}
              <small>
                {invitation.status === 'pending'
                  ? 'Expired'
                  : invitation.status}
              </small>
            </div>
            {invitation.status === 'accepted' && (
              <Button onClick={() => onOpenTeam(teamId)}>Open team</Button>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

function TeamOffers(props: ITeamOffers) {
  const invitee = useConnectedAggregateSession(inviteeSession, {
    layer,
    aggregateId: props.teamId,
    sharedWorkerUrl: inviteeWorker,
  });
  if (invitee.error) throw invitee.error;
  if (!invitee.session) {
    return <InvitationResponses {...props} session={null} />;
  }
  return <ReadyOffers {...props} session={invitee.session} />;
}

function ReadyOffers(props: ITeamOffers & { session: IInviteeSession }) {
  const { session, invitations, pending } = props;
  const reader = useMemo(
    () => ({
      async readSubmissions(
        request: Parameters<NonNullable<IInviteeSession['readSubmissions']>>[0],
      ) {
        const { initialized, nodeState } = session.store.getState();
        const client = initialized?.db.$client;
        const nodeId = nodeState?.nodeId;
        const visible = new Set<string>(
          invitations.map(invitation => invitation.id),
        );
        const awaiting = new Set(pending);
        const matches = [];
        let page = request;
        while (visible.size > 0 || awaiting.size > 0) {
          const rows = (await session.readSubmissions?.(page)) ?? [];
          const current = session.store.getState();
          if (
            current.initialized?.db.$client !== client ||
            current.nodeState?.nodeId !== nodeId
          ) {
            return [];
          }
          for (const row of rows) {
            const invitationId = invitationResponseId(row);
            if (invitationId === undefined) continue;
            const staged = [...awaiting].find(
              item =>
                item.sessionId === row.sessionId &&
                item.sessionIndex === row.sessionIndex &&
                item.commandName === row.commandName &&
                item.payload.invitationId === invitationId,
            );
            if (visible.delete(invitationId) || staged) matches.push(row);
            if (staged) awaiting.delete(staged);
          }
          const last = rows.at(-1);
          if (!last || rows.length < page.limit) break;
          page = { limit: page.limit, beforePushIndex: last.pushIndex };
        }
        return matches;
      },
      subscribe: session.store.subscribe,
      getClient: () => session.store.getState().initialized?.db.$client ?? null,
      getNodeId: () => session.store.getState().nodeState?.nodeId ?? null,
    }),
    [invitations, pending, session],
  );
  const { data: submissions } = useSubmissions(reader);
  return <InvitationResponses {...props} submissions={submissions} />;
}
