'use client';

import { Component, Suspense, type ReactNode } from 'react';

import {
  sessionAttempt,
  type IManagedFacade,
  type ISessionDefinition,
} from './managedSession/types.js';
import { useSessionBinding } from './SessionProvider.js';
import { SessionQueryError } from './SessionQueryError.js';

type IReadyBoundaryProps = {
  session: IManagedFacade;
  children: ReactNode;
};
type IReadyBoundaryState = {
  failure: { error: unknown } | null;
};

class ReadyBoundary extends Component<
  IReadyBoundaryProps,
  IReadyBoundaryState
> {
  override state: IReadyBoundaryState = { failure: null };

  static getDerivedStateFromError(error: unknown): IReadyBoundaryState {
    return { failure: { error } };
  }

  override componentDidCatch(error: unknown) {
    if (
      error instanceof SessionQueryError &&
      error.session === this.props.session
    ) {
      this.props.session.reportFailure({
        origin: 'session',
        error: error.error,
      });
    }
  }

  override render() {
    const { failure } = this.state;
    if (failure === null) return this.props.children;
    const { error } = failure;
    if (
      !(error instanceof SessionQueryError) ||
      error.session !== this.props.session
    ) {
      throw error;
    }
    // Commit the matching catch so componentDidCatch can publish the terminal failure.
    return null;
  }
}

/** Gate readers on the readiness of their exact session declaration. */
export function SessionReady(props: {
  definition: ISessionDefinition;
  children: ReactNode;
  fallback?: ReactNode;
}) {
  const handle = useSessionBinding(props.definition);
  if (!handle.isEnabled) return null;
  if (handle.error !== null) {
    throw handle.error;
  }
  if (!handle.isReady || handle.session === null) return props.fallback ?? null;
  return (
    <ReadyBoundary
      key={handle[sessionAttempt].generation}
      session={handle.session}
    >
      <Suspense fallback={props.fallback ?? null}>{props.children}</Suspense>
    </ReadyBoundary>
  );
}
