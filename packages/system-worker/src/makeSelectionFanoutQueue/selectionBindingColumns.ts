import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import { primitives } from '@zerospin/shapes';
import { and, eq } from 'drizzle-orm';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';

export const selectionBindingShape = {
  systemId: primitives.text(),
  aggregateName: primitives.text(),
  aggregateVersion: primitives.integer(),
  aggregateId: primitives.text(),
  serviceName: primitives.text(),
  serviceVersion: primitives.integer(),
  actorName: primitives.text(),
  actorVersion: primitives.integer(),
  namespace: primitives.text(),
};

export const selectionBindingColumns = [
  'systemId',
  'aggregateName',
  'aggregateVersion',
  'aggregateId',
  'serviceName',
  'serviceVersion',
  'actorName',
  'actorVersion',
  'namespace',
] as const;

export function subscriptionWhere(
  table: {
    [K in keyof ISelectionBinding]: AnySQLiteColumn<{
      data: ISelectionBinding[K];
    }>;
  },
  binding: ISelectionBinding,
) {
  return and(
    eq(table.systemId, binding.systemId),
    eq(table.aggregateName, binding.aggregateName),
    eq(table.aggregateVersion, binding.aggregateVersion),
    eq(table.aggregateId, binding.aggregateId),
    eq(table.serviceName, binding.serviceName),
    eq(table.serviceVersion, binding.serviceVersion),
    eq(table.actorName, binding.actorName),
    eq(table.actorVersion, binding.actorVersion),
    eq(table.namespace, binding.namespace),
  );
}
