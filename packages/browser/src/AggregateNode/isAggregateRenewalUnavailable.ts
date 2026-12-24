/* Both the page resume callback and SharedWorker must keep the same producer on a temporary outage. */
export function isAggregateRenewalUnavailable(code: unknown) {
  return (
    code === 'node-credentials-unavailable' ||
    code === 'node-credentials-timeout' ||
    code === 'node-authentication-unavailable' ||
    code === 'user-authentication-transport-failed' ||
    code === 'node-backend-timeout' ||
    code === 'node-backend-unreachable'
  );
}
