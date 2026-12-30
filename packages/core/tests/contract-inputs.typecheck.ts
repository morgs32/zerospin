import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import type {
  IAggregateCommand,
  IServiceCommand,
} from '@zerospin/core/contracts/types';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import { assert, type Equals } from 'tsafe';

import { messageV1 } from './fixtures/messageV1.ts';

// Only extensions see the admitted command ID. Only programs can record operations.
type IGuardKeys = 'db' | 'failures' | 'payload';
type IProgramKeys = IGuardKeys | 'operations';
type IExtensionKeys = IProgramKeys | 'commandId';
type IAggregateId = IAggregateCommand['aggregateId'];

export function contractInputTypes() {
  const payload = { value: primitives.text() };
  const aggregate = makeContract({
    definition: defineAggregateContract('aggregateInput'),
    version: 1,
    payload,
    operations: { create: messageV1.operations.create },
    guard: input => {
      assert<Equals<keyof typeof input, IGuardKeys | 'aggregateId'>>();
      assert<Equals<typeof input.aggregateId, IAggregateId>>();
      assert<Equals<typeof input.payload, { value: string }>>();
      return Effect.void;
    },
    program: input => {
      assert<Equals<keyof typeof input, IProgramKeys | 'aggregateId'>>();
      assert<Equals<typeof input.aggregateId, IAggregateId>>();
      assert<Equals<typeof input.payload, { value: string }>>();
      assert<Equals<keyof typeof input.operations, 'create'>>();
      return input.operations.create({
        resourceId: 'msg_input',
        attributes: { author: 'member', body: input.payload.value },
      });
    },
  });
  makeAggregateContractExtension(aggregate, {
    models: {},
    operations: { create: messageV1.operations.create },
    program: input => {
      assert<Equals<keyof typeof input, IExtensionKeys | 'aggregateId'>>();
      assert<Equals<typeof input.aggregateId, IAggregateId>>();
      assert<Equals<typeof input.commandId, IAggregateCommand['id']>>();
      assert<Equals<typeof input.payload, { readonly value: string }>>();
      assert<Equals<keyof typeof input.operations, 'create'>>();
      return input.operations.create({
        resourceId: 'msg_input',
        attributes: { author: 'member', body: input.payload.value },
      });
    },
  });

  const service = makeContract({
    definition: defineServiceContract('serviceInput'),
    version: 1,
    payload,
    operations: { create: messageV1.operations.create },
    guard: input => {
      assert<Equals<keyof typeof input, IGuardKeys>>();
      assert<Equals<typeof input.payload, { value: string }>>();
      return Effect.void;
    },
    program: input => {
      assert<Equals<keyof typeof input, IProgramKeys>>();
      assert<Equals<typeof input.payload, { value: string }>>();
      assert<Equals<keyof typeof input.operations, 'create'>>();
      return input.operations.create({
        resourceId: 'msg_input',
        attributes: { author: 'member', body: input.payload.value },
      });
    },
  });
  makeServiceContractExtension(service, {
    models: {},
    operations: { create: messageV1.operations.create },
    program: input => {
      assert<Equals<keyof typeof input, IExtensionKeys>>();
      assert<Equals<typeof input.commandId, IServiceCommand['id']>>();
      assert<Equals<typeof input.payload, { readonly value: string }>>();
      assert<Equals<keyof typeof input.operations, 'create'>>();
      return input.operations.create({
        resourceId: 'msg_input',
        attributes: { author: 'member', body: input.payload.value },
      });
    },
  });
}
