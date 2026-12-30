import { it } from '@effect/vitest';
import {
  EncodedAggregateCommandSchema,
  EncodedServiceCommandSchema,
} from '@zerospin/core/contracts/CommandSchema';
import * as Schema from 'effect/Schema';
import { describe, expect } from 'vitest';

const common = {
  id: 'cmd_shape',
  commandName: 'example',
  contractVersion: 1,
  payload: '{}',
};
const principal = {
  kind: 'actor',
  actorName: 'operator',
  actorVersion: 1,
  claims: {
    identity: { userId: 'one' },
    claims: { level: 3 },
    expiresAt: 5000,
  },
};
const actor = {
  ...principal,
  origin: 'session',
  nodeId: 'node_shape',
  sessionName: 'operator',
  sessionId: 'sesn_shape',
  sessionIndex: 1,
  pushIndex: 1,
};
const agent = {
  kind: 'agent',
  agentName: 'expiry',
  agentVersion: 1,
  pushIndex: 1,
};
const system = {
  kind: 'system',
  origin: 'system',
};
const recorded = {
  ...system,
  origin: 'recorded',
  source: 'dispatcher',
  sourceIndex: 3,
  operationIndex: 0,
};
const selection = { ...system, origin: 'selection', sourceIndex: 0 };
const continuation = {
  kind: 'continuation',
  origin: 'command',
  sourceIndex: 1,
  operationIndex: 0,
  declaration: { commandName: 'reserve', operationKey: 'post' },
};
const external = {
  kind: 'continuation',
  origin: 'external',
  sourceIndex: 1,
  operationIndex: 0,
};
const observation = {
  _tag: 'Success',
  success: null,
  recordedAt: new Date(1000),
};

describe.each([
  {
    name: 'Aggregate',
    schema: EncodedAggregateCommandSchema,
    owner: {
      aggregateId: 'acc_shape',
      aggregateName: 'account',
      aggregateVersion: 1,
    },
  },
  {
    name: 'Service',
    schema: EncodedServiceCommandSchema,
    owner: { serviceName: 'reservations', serviceVersion: 1 },
  },
])('$name command', ({ schema, owner }) => {
  const decode = Schema.decodeUnknownSync(Schema.toType(schema), {
    onExcessProperty: 'error',
  });
  it.each([
    actor,
    agent,
    system,
    recorded,
    selection,
    continuation,
    external,
    { ...principal, origin: 'direct' },
  ])('round-trips $kind $origin', variant => {
    const command = decode({ ...common, ...owner, ...variant });
    expect(
      Schema.decodeUnknownSync(schema)(Schema.encodeSync(schema)(command)),
    ).toEqual(command);
  });

  it.each([
    ['absent position', principal],
    ['credentials', { ...actor, credentials: 'secret' }],
    ['forged origin', { ...actor, origin: 'direct' }],
    ['impersonated System', { ...actor, actorName: 'system' }],
    ['asserted System facts', { ...system, claims: {} }],
    ['asserted System Actor version', { ...system, actorVersion: 1 }],
    ['continuation branch', { ...external, branch: 'onFailure' }],
    ['continuation parent ID', { ...external, parentCommandId: 'cmd_parent' }],
    ['invalid continuation source', { ...external, sourceIndex: 0 }],
    ['invalid continuation operation', { ...external, operationIndex: -1 }],
    ['missing frozen continuation input', { ...external, payload: null }],
    [
      'null position',
      { ...principal, nodeId: null, sessionName: null, pushIndex: null },
    ],
    ['partial position', { ...principal, nodeId: 'node_partial' }],
    ['empty Node', { ...actor, nodeId: '' }],
    ['empty session', { ...actor, sessionName: '' }],
    ['missing session ID', { ...actor, sessionId: undefined }],
    ['missing session index', { ...actor, sessionIndex: undefined }],
    [
      'direct session ID',
      { ...principal, origin: 'direct', sessionId: 'sesn_other' },
    ],
    [
      'direct session index',
      { ...principal, origin: 'direct', sessionIndex: 1 },
    ],
    ['empty Actor', { ...actor, actorName: '' }],
    ['zero push', { ...actor, pushIndex: 0 }],
    ['fractional push', { ...actor, pushIndex: 1.5 }],
    ['unsafe push', { ...actor, pushIndex: Number.MAX_SAFE_INTEGER + 1 }],
    ['empty Agent', { ...agent, agentName: '' }],
    ['external outcome', { ...actor, externalOutcome: observation }],
    ['nested origin', { ...actor, origin: { kind: 'actor' } }],
    ['Agent and Actor', { ...actor, agentName: 'expiry' }],
    [
      'external command',
      {
        kind: 'external',
        originCommandId: 'cmd_parent',
        externalOutcome: observation,
      },
    ],
  ] as const)('rejects %s', (_, variant) => {
    expect(() => decode({ ...common, ...owner, ...variant })).toThrow(
      Schema.SchemaError,
    );
  });
});
