import {
  actorSocketAccessCodes,
  ActorSocketReadinessSchema,
  isActorSocketAccessReason,
} from '@zerospin/core/Node/ActorSocketReadinessSchema';
import { makeZerospinError } from '@zerospin/error';
import * as Schema from 'effect/Schema';

import { awaitConnectionStep } from './awaitConnectionStep.ts';

export type IReadyActorSocket = Disposable & {
  take(): WebSocket | undefined;
};

export function actorSocketAccessFailure(event: CloseEvent) {
  if (
    isActorSocketAccessReason(event.reason) &&
    event.code === actorSocketAccessCodes[event.reason]
  ) {
    return makeZerospinError(event.reason);
  }
  return undefined;
}

const decodeReadiness = Schema.decodeUnknownSync(
  Schema.fromJsonString(ActorSocketReadinessSchema),
);

/** Authenticate before fetching a baseline. A confirmed import may outlive an individual socket. */
export async function openActorSocket(
  apiUrl: string,
  path: 'ws-service-session-commands' | 'ws-aggregate-session-commands',
  issueTicket: () => Promise<string>,
  signal: AbortSignal,
  initialTicket?: string,
): Promise<IReadyActorSocket> {
  const url = new URL(apiUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = `${url.pathname.replace(/\/$/, '')}/${path}`;
  url.search = '';
  const endpoint = url.origin + url.pathname;
  for (;;) {
    if (signal.aborted) throw makeZerospinError('node-tab-detached');
    const usedInitialTicket = initialTicket !== undefined;
    const ticket =
      initialTicket ?? (await awaitConnectionStep(issueTicket(), signal));
    initialTicket = undefined;
    url.searchParams.set('ticket', ticket);
    const socket = new WebSocket(url);
    let initializing = false;
    let transferred = false;
    const closed = () =>
      makeZerospinError({
        code: 'node-subscription-closed',
        extra: { endpoint, phase: 'waiting-for-ready' },
      });
    const admission = Promise.withResolvers<boolean>();
    const timeout = setTimeout(
      () => admission.reject(makeZerospinError('node-subscription-timeout')),
      15000,
    );
    const onMessage = (event: MessageEvent) => {
      try {
        const message = decodeReadiness(event.data);
        if (message.type === 'ready') {
          admission.resolve(true);
        } else if (message.type === 'initializing') {
          initializing = true;
          clearTimeout(timeout);
        } else {
          admission.reject(
            makeZerospinError({
              code: 'node-projection-initialization-failed',
              extra: { code: message.code },
            }),
          );
        }
      } catch {
        admission.reject(
          makeZerospinError('node-subscription-message-invalid'),
        );
      }
    };
    // The ticket acquired during identity resolution can expire while another tab holds the Node lease.
    const onClose = (event: CloseEvent) => {
      const failure = actorSocketAccessFailure(event);
      if (failure) {
        admission.reject(failure);
      } else if (initializing || usedInitialTicket) {
        admission.resolve(false);
      } else {
        admission.reject(closed());
      }
    };
    const onError = () => socket.close();
    socket.addEventListener('message', onMessage);
    socket.addEventListener('close', onClose);
    socket.addEventListener('error', onError);
    try {
      if (await awaitConnectionStep(admission.promise, signal)) {
        transferred = true;
        let available: WebSocket | undefined = socket;
        return {
          take() {
            const current = available;
            available = undefined;
            return current?.readyState === WebSocket.OPEN ? current : undefined;
          },
          [Symbol.dispose]() {
            available?.close();
            available = undefined;
          },
        };
      }
    } finally {
      clearTimeout(timeout);
      socket.removeEventListener('message', onMessage);
      socket.removeEventListener('close', onClose);
      socket.removeEventListener('error', onError);
      if (!transferred) socket.close();
    }
    await awaitConnectionStep(
      new Promise(resolve => setTimeout(resolve, 500)),
      signal,
    );
  }
}
