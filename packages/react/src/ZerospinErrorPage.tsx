'use client';

import { getErrorDiagnostic } from './errorPage/errorDiagnostic.js';
import { ErrorPage } from './errorPage/ErrorPage.js';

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
