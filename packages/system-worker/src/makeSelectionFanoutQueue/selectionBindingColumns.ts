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

type ISelectionBindingTable = {
  [K in keyof ISelectionBinding]: AnySQLiteColumn<{
    data: ISelectionBinding[K];
  }>;
};

function selectionWhere(
  table: ISelectionBindingTable,
  binding: ISelectionBinding,
) {
  return and(
    eq(table.systemId, binding.systemId),
    eq(table.aggregateName, binding.aggregateName),
    eq(table.aggregateId, binding.aggregateId),
    eq(table.serviceName, binding.serviceName),
    eq(table.actorName, binding.actorName),
    eq(table.actorVersion, binding.actorVersion),
    eq(table.namespace, binding.namespace),
  );
}

// The selection and destination Chain scope durable progress. The consuming
// release only identifies the exact declaration that authorized the binding.
export function aggregateSelectionWhere(
  table: ISelectionBindingTable,
  binding: ISelectionBinding,
) {
  return and(
    selectionWhere(table, binding),
    eq(table.aggregateVersion, binding.aggregateVersion),
  );
}

export function serviceSelectionWhere(
  table: ISelectionBindingTable,
  binding: ISelectionBinding,
) {
  return and(
    selectionWhere(table, binding),
    eq(table.serviceVersion, binding.serviceVersion),
  );
}
export type ISelectionStreamWhere = typeof aggregateSelectionWhere;

// Acknowledgement still checks the complete binding frozen in the offer.
export function subscriptionWhere(
  table: ISelectionBindingTable,
  binding: ISelectionBinding,
) {
  return and(
    selectionWhere(table, binding),
    eq(table.aggregateVersion, binding.aggregateVersion),
    eq(table.serviceVersion, binding.serviceVersion),
  );
}

export const selectionGraphColumns = [
  'actorName',
  'actorVersion',
  'aggregateName',
  'aggregateId',
  'serviceName',
] as const;

type ISelectionGraphField = (typeof selectionGraphColumns)[number];
type ISelectionGraphTable = Pick<ISelectionBindingTable, ISelectionGraphField>;
type ISelectionGraphKey = Pick<ISelectionBinding, ISelectionGraphField>;

/** Match the complete selection graph inside one publisher VersionRepo. */
export function selectionGraphWhere(
  table: ISelectionGraphTable,
  binding: ISelectionGraphKey | ISelectionGraphTable,
) {
  return and(
    eq(table.actorName, binding.actorName),
    eq(table.actorVersion, binding.actorVersion),
    eq(table.aggregateName, binding.aggregateName),
    eq(table.aggregateId, binding.aggregateId),
    eq(table.serviceName, binding.serviceName),
  );
}
