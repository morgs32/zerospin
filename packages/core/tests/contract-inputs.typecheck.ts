import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import type {
  IAggregateCommand,
  IServiceCommand,
} from '@zerospin/core/contracts/types';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import { assert, type Equals } from 'tsafe';

export function contractInputTypes() {
  const aggregate = makeAggregateContractRelease(
    defineAggregateContract('aggregateInput'),
    {
      version: 1,
      payload: { value: primitives.text() },
      guard: input => {
        assert<Equals<typeof input.kind, 'actor' | 'agent' | 'system'>>();
        assert<Equals<typeof input.payload, { value: string }>>();
        assert<
          Equals<typeof input.aggregateId, IAggregateCommand['aggregateId']>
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
        assert<Equals<typeof input.operations, {}>>();
        assert<
          Equals<typeof input.aggregateId, IAggregateCommand['aggregateId']>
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
      assert<Equals<typeof input.commandId, IAggregateCommand['id']>>();
      assert<Equals<typeof input.kind, 'actor' | 'agent' | 'system'>>();
      assert<
        Equals<typeof input.aggregateId, IAggregateCommand['aggregateId']>
      >();
      assert<Equals<typeof input.operations, {}>>();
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
        assert<Equals<typeof input.kind, 'actor' | 'agent' | 'system'>>();
        assert<Equals<typeof input.payload, { value: string }>>();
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
        assert<Equals<typeof input.operations, {}>>();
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
      assert<Equals<typeof input.commandId, IServiceCommand['id']>>();
      assert<Equals<typeof input.kind, 'actor' | 'agent' | 'system'>>();
      assert<Equals<typeof input.operations, {}>>();
      // @ts-expect-error Service extensions do not have Aggregate scope.
      void input.aggregateId;
      // @ts-expect-error Extension inputs do not receive nested commands.
      void input.command;
      return Effect.void;
    },
  });
}
