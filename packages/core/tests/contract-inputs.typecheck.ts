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

// Only extensions see the admitted command ID. Only programs can record operations.
type IGuardKeys = 'kind' | 'claims' | 'db' | 'failures' | 'payload';
type IProgramKeys = IGuardKeys | 'operations';
type IExtensionKeys = IProgramKeys | 'commandId';
type IKind = 'actor' | 'agent' | 'system';
type IAggregateId = IAggregateCommand['aggregateId'];

export function contractInputTypes() {
  const payload = { value: primitives.text() };
  const aggregate = makeAggregateContractRelease(
    defineAggregateContract('aggregateInput'),
    {
      version: 1,
      payload,
      guard: input => {
        assert<Equals<keyof typeof input, IGuardKeys | 'aggregateId'>>();
        assert<Equals<typeof input.aggregateId, IAggregateId>>();
        assert<Equals<typeof input.kind, IKind>>();
        assert<Equals<typeof input.payload, { value: string }>>();
        return Effect.void;
      },
      program: input => {
        assert<Equals<keyof typeof input, IProgramKeys | 'aggregateId'>>();
        assert<Equals<typeof input.aggregateId, IAggregateId>>();
        assert<Equals<typeof input.kind, IKind>>();
        assert<Equals<typeof input.payload, { value: string }>>();
        assert<Equals<typeof input.operations, {}>>();
        return Effect.void;
      },
    },
  );
  makeAggregateContractExtension(aggregate, {
    models: {},
    operations: {},
    program: input => {
      assert<Equals<keyof typeof input, IExtensionKeys | 'aggregateId'>>();
      assert<Equals<typeof input.aggregateId, IAggregateId>>();
      assert<Equals<typeof input.commandId, IAggregateCommand['id']>>();
      assert<Equals<typeof input.kind, IKind>>();
      assert<Equals<typeof input.payload, { readonly value: string }>>();
      assert<Equals<typeof input.operations, {}>>();
      return Effect.void;
    },
  });

  const service = makeServiceContractRelease(
    defineServiceContract('serviceInput'),
    {
      version: 1,
      payload,
      guard: input => {
        assert<Equals<keyof typeof input, IGuardKeys>>();
        assert<Equals<typeof input.kind, IKind>>();
        assert<Equals<typeof input.payload, { value: string }>>();
        return Effect.void;
      },
      program: input => {
        assert<Equals<keyof typeof input, IProgramKeys>>();
        assert<Equals<typeof input.kind, IKind>>();
        assert<Equals<typeof input.payload, { value: string }>>();
        assert<Equals<typeof input.operations, {}>>();
        return Effect.void;
      },
    },
  );
  makeServiceContractExtension(service, {
    models: {},
    operations: {},
    program: input => {
      assert<Equals<keyof typeof input, IExtensionKeys>>();
      assert<Equals<typeof input.commandId, IServiceCommand['id']>>();
      assert<Equals<typeof input.kind, IKind>>();
      assert<Equals<typeof input.payload, { readonly value: string }>>();
      assert<Equals<typeof input.operations, {}>>();
      return Effect.void;
    },
  });
}
