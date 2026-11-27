import { Component, type ReactNode } from 'react';

interface IOfflineBoundaryProps {
  children: ReactNode;
  unavailable: ReactNode;
}

// A missing local session affects only the view that reads it. The route handles other failures.
export class OfflineBoundary extends Component<
  IOfflineBoundaryProps,
  { missing: boolean }
> {
  override state = { missing: false };

  static getDerivedStateFromError(error: unknown) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'node-offline-identity-missing'
    ) {
      return { missing: true };
    }
    throw error;
  }

  override render() {
    return this.state.missing ? this.props.unavailable : this.props.children;
  }
}
