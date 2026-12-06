import { expectTypeOf } from '@effect/vitest';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import type {
  IAggregateCommand,
  IServiceCommand,
} from '@zerospin/core/contracts/types';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

export function contractInputTypes() {
  const aggregate = makeAggregateContractRelease(
    defineAggregateContract('aggregateInput'),
    {
      version: 1,
      payload: { value: primitives.text() },
      guard: input => {
        expectTypeOf(input.kind).toEqualTypeOf<
          'actor' | 'agent' | 'system'
        >();
        expectTypeOf(input.payload).toEqualTypeOf<{ value: string }>();
        expectTypeOf(input.aggregateId).toEqualTypeOf<
          IAggregateCommand['aggregateId']
        >();
        // @ts-expect-error Ordinary inputs do not receive nested commands.
        void input.command;
        // @ts-expect-error Ordinary inputs do not receive admitted IDs.
        void input.commandId;
        // @ts-expect-error Guards cannot record operations.
        void input.operations;
        return Effect.void;
      },
      program: input => {
        expectTypeOf(input.operations).toEqualTypeOf<{}>();
        expectTypeOf(input.aggregateId).toEqualTypeOf<
          IAggregateCommand['aggregateId']
        >();
        // @ts-expect-error Ordinary inputs do not receive nested commands.
        void input.command;
        // @ts-expect-error Ordinary inputs do not receive admitted IDs.
        void input.commandId;
        return Effect.void;
      },
    },
  );
  makeAggregateContractExtension(aggregate, {
    models: {},
    operations: {},
    program: input => {
      expectTypeOf(input.commandId).toEqualTypeOf<
        IAggregateCommand['id']
      >();
      expectTypeOf(input.kind).toEqualTypeOf<
        'actor' | 'agent' | 'system'
      >();
      expectTypeOf(input.aggregateId).toEqualTypeOf<
        IAggregateCommand['aggregateId']
      >();
      expectTypeOf(input.operations).toEqualTypeOf<{}>();
      // @ts-expect-error Extension inputs do not receive nested commands.
      void input.command;
      return Effect.void;
    },
  });

  const service = makeServiceContractRelease(
    defineServiceContract('serviceInput'),
    {
      version: 1,
      payload: { value: primitives.text() },
      guard: input => {
        expectTypeOf(input.kind).toEqualTypeOf<
          'actor' | 'agent' | 'system'
        >();
        expectTypeOf(input.payload).toEqualTypeOf<{ value: string }>();
        // @ts-expect-error Service inputs do not have Aggregate scope.
        void input.aggregateId;
        // @ts-expect-error Ordinary inputs do not receive nested commands.
        void input.command;
        // @ts-expect-error Ordinary inputs do not receive admitted IDs.
        void input.commandId;
        // @ts-expect-error Guards cannot record operations.
        void input.operations;
        return Effect.void;
      },
      program: input => {
        expectTypeOf(input.operations).toEqualTypeOf<{}>();
        // @ts-expect-error Service inputs do not have Aggregate scope.
        void input.aggregateId;
        // @ts-expect-error Ordinary inputs do not receive nested commands.
        void input.command;
        // @ts-expect-error Ordinary inputs do not receive admitted IDs.
        void input.commandId;
        return Effect.void;
      },
    },
  );
  makeServiceContractExtension(service, {
    models: {},
    operations: {},
    program: input => {
      expectTypeOf(input.commandId).toEqualTypeOf<IServiceCommand['id']>();
      expectTypeOf(input.kind).toEqualTypeOf<
        'actor' | 'agent' | 'system'
      >();
      expectTypeOf(input.operations).toEqualTypeOf<{}>();
      // @ts-expect-error Service extensions do not have Aggregate scope.
      void input.aggregateId;
      // @ts-expect-error Extension inputs do not receive nested commands.
      void input.command;
      return Effect.void;
    },
  });
}
