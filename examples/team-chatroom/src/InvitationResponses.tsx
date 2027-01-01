import { useEffect, useState } from 'react';

import { Button } from '@base-ui/react/button';
import {
  stageAggregateSessionCommand,
  type ISubmission,
  type useSession,
} from '@zerospin/react';
import type { IInferResource } from '@zerospin/sdk';

import type { inviteeSession } from './zerospin/inviteeSession.ts';
import type { teamInvitationV1 } from './zerospin/models/teamInvitationV1.ts';

export type IInviteeSession = ReturnType<
  typeof useSession<typeof inviteeSession>
>;

export interface IStagedResponse {
  aggregateId: string;
  sessionId: string;
  sessionIndex: number;
  commandName: string;
  payload: { invitationId: string };
}

export interface ITeamOffers {
  pending: IStagedResponse[];
  onStaged: (submission: IStagedResponse) => void;
  onSettled: (submission: IStagedResponse, failure: string | null) => void;
  teamId: string;
  invitations: Pick<
    IInferResource<typeof teamInvitationV1>,
    'id' | 'role' | 'expiresAt'
  >[];
  online: boolean;
}

export function invitationResponseId(
  command: Pick<ISubmission, 'commandName' | 'payload'>,
) {
  if (
    command.commandName !== 'acceptInvitation' &&
    command.commandName !== 'declineInvitation'
  ) {
    return undefined;
  }
  const { payload } = command;
  return typeof payload === 'object' &&
    payload !== null &&
    'invitationId' in payload &&
    typeof payload.invitationId === 'string'
    ? payload.invitationId
    : undefined;
}

function responseFailure(outcome: ISubmission['outcome']) {
  if (outcome?._tag !== 'Failure') return null;
  const label = 'phase' in outcome ? 'Admission refused' : 'Execution failed';
  return label + '. ' + outcome.failure.message;
}

interface IResponseState {
  session: IInviteeSession | null;
  submissions?: readonly Pick<
    ISubmission,
    'commandName' | 'payload' | 'sessionId' | 'sessionIndex' | 'outcome'
  >[];
  retry?: () => void;
}

export function InvitationResponses(props: ITeamOffers & IResponseState) {
  const { teamId, invitations, pending, onSettled, ...state } = props;
  const { submissions } = state;
  // A refresh can hide an email offer while Team is still deciding. Finish
  // observing the exact submission even when there are no visible offers.
  useEffect(() => {
    for (const submission of pending) {
      const outcome = submissions?.find(
        command =>
          command.sessionId === submission.sessionId &&
          command.sessionIndex === submission.sessionIndex &&
          command.commandName === submission.commandName &&
          invitationResponseId(command) === submission.payload.invitationId,
      )?.outcome;
      if (outcome) {
        onSettled(submission, responseFailure(outcome));
      }
    }
  }, [submissions, pending, onSettled]);
  if (!invitations.length && state.retry && state.online) {
    return (
      <li role="alert">
        Could not check Team {teamId} responses.{' '}
        <Button onClick={state.retry}>Retry</Button>
      </li>
    );
  }
  return invitations.map(({ id, role, expiresAt }) => (
    <li key={id} className="invitation">
      <div>
        <strong>Team {teamId}</strong> · {role}
        <small>Expires {new Date(expiresAt).toLocaleString()}</small>
      </div>
      <ResponseControls
        {...state}
        invitationId={id}
        queued={
          pending.find(item => item.payload.invitationId === id)?.commandName
        }
      />
    </li>
  ));
}

function ResponseControls(
  props: IResponseState &
    Pick<ITeamOffers, 'onStaged'> & {
      queued: string | undefined;
      invitationId: ITeamOffers['invitations'][number]['id'];
      online: boolean;
    },
) {
  const {
    session,
    invitationId,
    online,
    submissions,
    retry,
    queued,
    onStaged,
  } = props;
  const [error, setError] = useState('');
  // Staged commands precede past attempts. Only the replicated Team invitation
  // can move this row to Past invitations and enable Open team.
  const response = submissions?.find(
    command => invitationResponseId(command) === invitationId,
  );
  const waiting =
    queued ?? (response?.outcome === null ? response.commandName : null);
  if (waiting && !retry) {
    if (online) return 'Waiting for the team…';
    return waiting === 'acceptInvitation'
      ? 'Acceptance queued'
      : 'Decline queued';
  }
  if (!session) {
    if (!online) return 'Connect to respond';
    if (!retry) return 'Preparing response…';
    return (
      <div role="alert">
        Could not open this invitation.{' '}
        <Button className="secondary" onClick={retry}>
          Retry
        </Button>
      </div>
    );
  }

  if (response?.outcome?._tag === 'Success') return 'Updating invitation…';

  const failure = error || responseFailure(response?.outcome ?? null);
  return (
    <div className="responses">
      {failure && <small role="alert">{failure}</small>}
      {(['acceptInvitation', 'declineInvitation'] as const).map(
        contractName => (
          <Button
            key={contractName}
            className={contractName === 'declineInvitation' ? 'secondary' : ''}
            onClick={() => {
              const result = stageAggregateSessionCommand({
                session,
                contractName,
                payload: { invitationId },
              });
              if (result._tag === 'Failure') {
                setError(result.failure.message);
                return;
              }
              setError('');
              onStaged(result.success);
            }}
          >
            {contractName === 'acceptInvitation' ? 'Accept' : 'Decline'}
          </Button>
        ),
      )}
    </div>
  );
}
