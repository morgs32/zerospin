/*
 * Tabs with the same authenticated session key share a Node. Distinct keys
 * need separate SQLite files and leases, even behind the same SharedWorker.
 * Keep the build version in the worker handshake. Including it here would strand
 * pending commands in the previous database after an upgrade.
 */
export const makeAggregateNodeNamespace = (sessionKey: string) =>
  `/zerospin/aggregate/${sessionKey}`;

export const aggregateApplicationLock = (sessionKey: string) =>
  makeAggregateNodeNamespace(sessionKey) + ':application';

export const makeServiceNodeNamespace = (sessionKey: string) =>
  `/zerospin/service/${sessionKey}`;
