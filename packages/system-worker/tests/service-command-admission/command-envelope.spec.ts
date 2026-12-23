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
  claims: { userId: 'one' },
};
const actor = {
  ...principal,
  nodeId: 'node_shape',
  sessionName: 'operator',
  pushIndex: 1,
};
const agent = {
  kind: 'agent',
  agentName: 'expiry',
  agentVersion: 1,
  pushIndex: 1,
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
  it.each([actor, agent, { kind: 'system' }])('round-trips $kind', variant => {
    const command = decode({ ...common, ...owner, ...variant });
    expect(
      Schema.decodeUnknownSync(schema)(Schema.encodeSync(schema)(command)),
    ).toEqual(command);
  });

  it.each([
    ['absent position', principal],
    [
      'null position',
      { ...principal, nodeId: null, sessionName: null, pushIndex: null },
    ],
    ['partial position', { ...principal, nodeId: 'node_partial' }],
    ['empty Node', { ...actor, nodeId: '' }],
    ['empty session', { ...actor, sessionName: '' }],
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
