import { expect, it } from '@effect/vitest';
import {
  makeAggregateSessionDefinition,
  makeMockAggregateSession,
  makeMockServiceSession,
  makeServiceSessionDefinition,
} from '@zerospin/browser';
import {
  stageServiceSessionCommand,
  validateServiceSessionCommand,
} from '@zerospin/sdk';
import * as Schema from 'effect/Schema';
import { onTestFinished } from 'vitest';

import { allowOnlyLocalSqliteWasm } from '../../../tests/support/allowOnlyLocalSqliteWasm.ts';
import { memberTeamSession } from '../../system-worker/tests/team-chatroom-identity/memberTeamSession.ts';

import { inbox, inboxSession } from './local-identity/inboxSession.ts';
import { predictions } from './local-identity/sendMessageV2.ts';

const aggregate = {
  definition: memberTeamSession,
  aggregateId: 'red',
  identity: { userId: 'alice' },
};
const service = {
  definition: inboxSession,
  identity: { handle: 'alice', organizationId: 'org' },
};

it.each([
  ['empty address', { aggregateId: '' }, 'aggregateId'],
  ['missing identity field', { identity: {} }, 'userId'],
  ['supplied claims', { claims: {} }, 'claims'],
  ['implicit account', { userId: 'alice' }, 'userId'],
] as const)(
  'rejects %s before acquiring an Aggregate replica',
  (_, change, field) => {
    const input = { ...aggregate, ...change };
    // @ts-expect-error An untyped caller can also omit identity fields or supply claims.
    expect(() => makeMockAggregateSession(input)).toThrow('["' + field + '"]');
  },
);

it.each([
  [
    'missing identity field',
    { identity: { handle: 'alice' } },
    'organizationId',
  ],
  ['supplied claims', { claims: {} }, 'claims'],
  ['implicit account', { userId: 'alice' }, 'userId'],
] as const)(
  'rejects %s before acquiring a Service replica',
  (_, change, field) => {
    const input = { ...service, ...change };
    // @ts-expect-error An untyped caller can also omit identity fields or supply claims.
    expect(() => makeMockServiceSession(input)).toThrow('["' + field + '"]');
  },
);

it('keeps the verified identity in a read-only Aggregate Session', () => {
  const {
    identity,
    systemName,
    sessionName,
    actorName,
    actorVersion,
    aggregateName,
    aggregateVersion,
  } = memberTeamSession;
  expect(() =>
    makeAggregateSessionDefinition()({
      identity,
      systemName,
      sessionName,
      actorName,
      actorVersion,
      aggregateName,
      aggregateVersion,
      models: {},
      contracts: {},
      // @ts-expect-error The Session derives the client schema from its identity.
      claimsSchema: Schema.Struct({ aggregateId: Schema.String }),
    }),
  ).toThrow('claimsSchema');
});

it('keeps the verified identity in a read-only Service Session', () => {
  expect(() =>
    makeServiceSessionDefinition({
      ...inbox,
      contracts: {},
      // @ts-expect-error The Session derives the client schema from its identity.
      claimsSchema: Schema.Struct({}),
    }),
  ).toThrow('claimsSchema');
});

it('reads the captured member and team only while the Aggregate is ready', async () => {
  allowOnlyLocalSqliteWasm();
  const identity = { ...aggregate.identity };
  const session = makeMockAggregateSession({ ...aggregate, identity });
  const unavailable = expect.objectContaining({
    code: 'session-not-initialized',
  });
  expect(() => session.aggregateId).toThrow(unavailable);
  identity.userId = 'changed';
  try {
    await session.initialize();
    expect(session.identity).toEqual({ userId: 'alice' });
    expect(session.aggregateId).toBe('red');
  } finally {
    await session.dispose();
  }
  expect(() => session.identity).toThrow(unavailable);
  expect(() => session.aggregateId).toThrow(unavailable);
});

it('binds the mock Service sender before validation, prediction and journal insertion', async () => {
  allowOnlyLocalSqliteWasm();
  predictions.length = 0;
  // The compiled lock must remain authoritative even if the supplied definition was copied.
  const definition = {
    ...inboxSession,
    identityBindings: {
      sendMessage: {
        contractVersion: 2,
        identityBindings: { senderUserId: 'organizationId' },
      },
    },
  };
  const identity = { ...service.identity };
  const session = makeMockServiceSession({ definition, identity });
  identity.handle = 'changed';
  onTestFinished(() => session.dispose());
  expect(() => session.identity).toThrow(
    expect.objectContaining({ code: 'session-not-initialized' }),
  );
  await session.initialize();
  expect(session.identity).toEqual(service.identity);
  expect('aggregateId' in session).toBe(false);
  Object.assign(session.identity, { handle: 'mallory' });
  const initialized = session.store.getState().initialized;
  if (!initialized) expect.fail('Missing Service replica');
  const { db, schema } = initialized;
  const payload = { id: 'msg_hello', body: 'Hello' } as const;
  const suppliedSenders = [
    { senderUserId: 'alice' },
    { senderUserId: 'other' },
    { senderUserId: undefined },
  ];
  for (const { senderUserId } of suppliedSenders) {
    const supplied = { ...payload, senderUserId };
    const failure = {
      _tag: 'Failure',
      failure: { code: 'session-protected-payload-field' },
    };
    expect(
      validateServiceSessionCommand({
        session,
        contractName: 'sendMessage',
        // @ts-expect-error The Session supplies the sender even when validating a variable.
        payload: supplied,
      }),
    ).toMatchObject(failure);
    expect(
      stageServiceSessionCommand({
        session,
        contractName: 'sendMessage',
        // @ts-expect-error Untyped callers can still supply a protected field.
        payload: supplied,
      }),
    ).toMatchObject(failure);
  }
  expect(predictions).toEqual([]);
  expect(db.select().from(schema.commands).all()).toEqual([]);
  expect(
    validateServiceSessionCommand({
      session,
      contractName: 'sendMessage',
      payload,
    }),
  ).toMatchObject({ _tag: 'Success' });
  const staged = stageServiceSessionCommand({
    session,
    contractName: 'sendMessage',
    payload,
  });
  expect(staged).toMatchObject({
    _tag: 'Success',
    success: { sessionIndex: 1, stagingOutcome: { result: 'alice' } },
  });
  expect(predictions).toEqual(['alice', 'alice']);
  const original = db.select().from(schema.commands).get();
  if (!original) expect.fail('Missing Service command');
  expect(JSON.parse(original.payload)).toEqual({
    ...payload,
    senderUserId: 'alice',
  });
  await session.dispose();
  expect(() => session.identity).toThrow(
    expect.objectContaining({ code: 'session-not-initialized' }),
  );
});
