'use client';

import { getErrorDiagnostic } from './errorDiagnostic.js';
import { ErrorPage } from './ErrorPage.js';

export function ZerospinErrorPage(props: {
  error: unknown;
  onRetry: () => void;
  retryLabel?: string;
  defaultDetailsOpen?: boolean;
}) {
  const { error, ...pageProps } = props;
  return (
    <ErrorPage diagnostic={getErrorDiagnostic({ error })} {...pageProps} />
  );
}
