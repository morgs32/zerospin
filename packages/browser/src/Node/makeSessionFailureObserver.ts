import type { IAggregateNodeSnapshot } from '@zerospin/core/AggregateNode/AggregateNode';
import type { IBrowserCommand } from '@zerospin/core/contracts/BrowserCommandSchema';
import type { IFailure } from '@zerospin/core/contracts/failureCodec';
import { sessionSubmissionKey } from '@zerospin/core/Node/sessionSubmissionKey';
import type { ISessionFailureReporter } from '@zerospin/core/sessionFailure/types';
import {
  ensureZerospinError,
  makeZerospinError,
  type IAnyError,
  type IRecognizedFailure,
} from '@zerospin/error';

type IRecognizedCommandFailure = IRecognizedFailure<IAnyError>;

/** A lifetime reports each originating command failure once and suppresses repeated blocked-state notices. */
export function makeSessionFailureObserver(props: {
  isCurrent(): boolean;
  originatingCommands: Map<string, string>;
  reportFailure: ISessionFailureReporter;
  recognizeFailure(
    commandName: string,
    failure: IFailure,
  ): IRecognizedCommandFailure;
}) {
  const { isCurrent, originatingCommands, reportFailure, recognizeFailure } =
    props;
  let blockedNotified = false;
  const notifyCommandFailure = (event: {
    sessionId: string;
    sessionIndex: number;
    commandName: string;
    failure: IFailure;
  }) => {
    const { commandName, failure } = event;
    const key = sessionSubmissionKey(event);
    if (!isCurrent() || originatingCommands.get(key) !== commandName) {
      return;
    }
    let recognized: IRecognizedCommandFailure;
    try {
      recognized = recognizeFailure(commandName, failure);
    } catch (error) {
      reportFailure({ origin: 'session', error });
      return;
    }
    originatingCommands.delete(key);
    reportFailure({ origin: 'command', error: recognized });
  };
  return {
    recoveryWarning: (event: { error: unknown }) => {
      if (!isCurrent()) return;
      reportFailure({
        origin: 'recovery',
        error: ensureZerospinError({
          code: 'node-recovery-work-unconfirmed',
          error: event.error,
        }),
      });
    },
    observeCommand: (
      submission: { sessionId: string; sessionIndex: number },
      command: Pick<IBrowserCommand, 'commandName' | 'failure'>,
    ) => {
      if (command.failure !== null) {
        notifyCommandFailure({
          ...submission,
          commandName: command.commandName,
          failure: command.failure,
        });
      } else {
        originatingCommands.delete(sessionSubmissionKey(submission));
      }
    },
    observeNodeState: (state: IAggregateNodeSnapshot['state']) => {
      if (!isCurrent()) return;
      if (!state.blockedWork) {
        blockedNotified = false;
        return;
      }
      if (state.localAvailability !== 'failed') {
        if (state.authentication === 'signed-out') return;
        if (state.admissionRejection != null) {
          notifyCommandFailure(state.admissionRejection);
          return;
        }
      }
      if (blockedNotified || !state.failure) return;
      if (state.localAvailability === 'failed') {
        blockedNotified = true;
        reportFailure({
          origin: 'session',
          error: makeZerospinError(state.failure),
        });
      } else if (state.authentication === 'rejected') {
        blockedNotified = true;
        reportFailure({
          origin: 'session',
          error: makeZerospinError(state.failure),
        });
      } else if (
        state.localAvailability === 'available' &&
        state.synchronization === 'blocked'
      ) {
        blockedNotified = true;
        reportFailure({
          origin: 'session',
          error: makeZerospinError(state.failure),
        });
      }
    },
    sharedWorkerConnectionFailed: (event: { error: unknown }) => {
      if (!isCurrent() || blockedNotified) return;
      blockedNotified = true;
      reportFailure({ origin: 'session', error: event.error });
    },
  };
}

/** The shared Node may be blocked by another tab's rejection. Only its Session sees the failure. */
export function sessionNodeState<S extends IAggregateNodeSnapshot['state']>(
  state: S,
  sessionId: string,
) {
  if (
    !state.admissionRejection ||
    state.admissionRejection.sessionId === sessionId
  ) {
    return state;
  }
  return { ...state, admissionRejection: null, failure: null };
}
