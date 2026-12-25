import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const counterV1 = makeModel({
  definition: defineModel({ name: 'counter', abbreviation: 'cnt' }),
  version: 1,
  attributes: { amount: primitives.integer() },
  indexes: [],
});
export const models = { counter: counterV1 };

export const baselineResource = {
  modelName: 'counter',
  version: 1,
  id: 'cnt_shared',
  createdAt: new Date('2026-10-26T00:00:00.000Z'),
  updatedAt: new Date('2026-10-26T00:00:00.000Z'),
  amount: 0,
};

export const assignedA: `cmd_${string}` =
  'cmd_account_019e0010-1234-7800-8000-000000000001';
export const assignedB: `cmd_${string}` =
  'cmd_account_019e0010-1234-7800-8000-000000000002';
