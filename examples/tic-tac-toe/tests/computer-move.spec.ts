import { generateKeyPairSync } from 'node:crypto';

import { describe, expect, it } from '@effect/vitest';
import { encodePayload } from '@zerospin/core/contracts/encodePayload';
import { validateAggregateCommand } from '@zerospin/core/contracts/validateAggregateCommand';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import { encodeRowAsResource } from '@zerospin/core/models/encodeRowAsResource';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { replayAggregateCommandTx } from '@zerospin/core/sessionExecution/replayAggregateCommandTx';
import {
  executeHarnessCommand,
  resolveHarnessPrincipal,
} from '@zerospin/core/testing/systemHarness/executeHarnessCommand';
import { makeSystemHarness } from '@zerospin/core/testing/systemHarness/makeSystemHarness';
import { NanoIdFactory } from '@zerospin/core/utils/NanoIdFactory';
import { CuidFactory } from '@zerospin/shapes';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import { SignJWT } from 'jose';
import { afterEach, beforeEach, vi } from 'vitest';

import { openTestDb } from '../../../tests/support/openTestDb.ts';
import { ChooseComputerMove } from '../src/chooseComputerMove.ts';
import { playX } from '../src/contracts/playXV1.ts';
import { aggregateRelease } from '../src/gameAggregateReleaseV1.ts';
import { gameSessionDefinition } from '../src/gameSessionDefinition.ts';
import { game, outcome, turn } from '../src/gameV1.ts';
import { authenticateGameGuest } from '../src/guestClaims.ts';
import { issueGuestToken } from '../src/guestIssuer.server.ts';
import { humanV3 } from '../src/humanActorV3.ts';
import { decodeGameGuest } from '../src/requestGuest.ts';
import { system } from '../src/system.ts';

describe('Game guest credentials', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });
  const jwk = publicKey.export({ format: 'jwk' });
  const gameId = 'c5e10f27-7d2b-40e0-b4a7-22fc0cb641b7';

  const issuedAt = Date.UTC(2026, 9, 27);
  beforeEach(() => {
    vi.setSystemTime(issuedAt);
    vi.stubEnv(
      'TIC_TAC_TOE_SIGNING_KEY',
      privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  function request(userId: unknown, cookie = '', newGuest = false) {
    return new Request('https://tic-tac-toe.zerospin.localhost/api/guest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ userId, newGuest }),
    });
  }

  async function firstGuest() {
    const response = await issueGuestToken(request(null));
    const cookie = response.headers.get('set-cookie')?.split(';')[0];
    if (!cookie) throw new Error('Missing guest credential');
    const guest = decodeGameGuest(await response.json());
    return { ...guest, cookie, address: guest.userId + '.' + gameId };
  }

  it('renews an expired game token for its original guest', async () => {
    const { token, userId, cookie, address } = await firstGuest();
    const claims = {
      userId,
      aggregateId: address,
      instanceId: 'gam_' + gameId,
    };
    expect(await authenticateGameGuest(token, jwk, address)).toEqual({
      ...claims,
      expiresAt: issuedAt + 60 * 60_000,
    });
    vi.setSystemTime(issuedAt + 60 * 60_000);
    await expect(
      authenticateGameGuest(token, jwk, address),
    ).rejects.toMatchObject({ code: 'ERR_JWT_EXPIRED' });
    const renewed = await issueGuestToken(request(userId, cookie));
    const guest = decodeGameGuest(await renewed.json());
    expect(await authenticateGameGuest(guest.token, jwk, address)).toEqual({
      ...claims,
      expiresAt: issuedAt + 120 * 60_000,
    });
  });

  it('keeps a replacement guest out of the previous game', async () => {
    const { cookie, userId, address } = await firstGuest();
    const response = await issueGuestToken(request(null, cookie, true));
    const replacement = decodeGameGuest(await response.json());
    expect(replacement.userId).not.toBe(userId);
    await expect(
      authenticateGameGuest(replacement.token, jwk, address),
    ).rejects.toThrow('The game belongs to another guest.');
  });

  it.each(['', 'invalid', gameId + '.extra'])(
    'refuses game suffix "%s"',
    async suffix => {
      const { token, userId } = await firstGuest();
      await expect(
        authenticateGameGuest(token, jwk, userId + '.' + suffix),
      ).rejects.toThrow('The game belongs to another guest.');
    },
  );

  const iss = 'tic-tac-toe';
  const aud = 'game-actor';
  const sub = '227cb968-cf1a-4e77-bc1d-8c77f261d912';
  const exp = issuedAt / 1000 + 3600;
  const valid = { iss, aud, sub, exp };
  const other = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  }).publicKey.export({ format: 'jwk' });
  const badSignature = { code: 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED' };
  const badSubject = { message: 'Invalid guest subject.' };
  it.each([
    ['issuer', { ...valid, iss: 'other' }, jwk, { claim: 'iss' }],
    ['expiry absent', { iss, aud, sub }, jwk, { claim: 'exp' }],
    ['subject absent', { iss, aud, exp }, jwk, { claim: 'sub' }],
    ['malformed subject', { ...valid, sub: 'bad' }, jwk, badSubject],
    ['signing key', valid, other, badSignature],
  ] as const)(
    'refuses invalid guest credentials (%s)',
    async (_name, claims, key, error) => {
      const token = await new SignJWT(claims)
        .setProtectedHeader({ alg: 'ES256' })
        .sign(privateKey);
      await expect(
        authenticateGameGuest(token, key, `${sub}.${gameId}`),
      ).rejects.toMatchObject(error);
    },
  );

  it('refuses the renewal credential as a game token', async () => {
    const { cookie, address } = await firstGuest();
    const credential = cookie.slice(cookie.indexOf('=') + 1);
    await expect(
      authenticateGameGuest(credential, jwk, address),
    ).rejects.toMatchObject({
      code: 'ERR_JWT_CLAIM_VALIDATION_FAILED',
      claim: 'aud',
    });
  });

  const invalid = 'Guest credential expired or invalid.';
  const missing = 'The guest credential is missing.';
  const mismatch = 'A different guest owns this credential.';
  it.each([
    ['180-day expiry', { days: 180 }, 401, invalid],
    ['invalid cookie', { cookie: '__Host-game-guest=invalid' }, 401, invalid],
    ['missing cookie', { cookie: '' }, 401, missing],
    ['different guest', { userId: sub }, 403, mismatch],
  ] as const)(
    'refuses renewal for %s',
    async (_name, changes, status, message) => {
      const { days, userId, cookie } = {
        days: 0,
        ...(await firstGuest()),
        ...changes,
      };
      vi.setSystemTime(issuedAt + days * 86_400_000);
      const response = await issueGuestToken(request(userId, cookie));
      expect(response.status).toBe(status);
      expect(await response.text()).toBe(message);
      expect(response.headers.has('set-cookie')).toBe(false);
    },
  );

  const json = { 'Content-Type': 'application/json' };
  it.each([
    ['non-string identity', 42, json, 400],
    [
      'cross-site request',
      null,
      { ...json, 'Sec-Fetch-Site': 'cross-site' },
      403,
    ],
    ['non-JSON request', null, { 'Content-Type': 'text/plain' }, 415],
  ] as const)(
    'refuses guest issuance for %s',
    async (_name, userId, headers, status) => {
      const input = new Request(request(userId), { headers });
      const response = await issueGuestToken(input);
      expect(response.status).toBe(status);
      expect(response.body).toBeNull();
      expect(response.headers.has('set-cookie')).toBe(false);
    },
  );
});

const owner = {
  aggregateName: 'game',
  aggregateVersion: 1,
  aggregateId: 'player.one',
} as const;
const claims = { instanceId: 'gam_one' } as const;
const human = {
  ...owner,
  kind: 'actor',
  origin: 'session',
  actorName: 'human',
  actorVersion: 1,
  sessionName: 'gameSession',
  claims: {
    aggregateId: owner.aggregateId,
    identity: { userId: 'player' },
    claims,
    projection: {},
    identityBindings: {},
  },
  contractVersion: 1,
} as const;
const session = {
  ...human,
  sessionId: 'sesn_test',
  commandName: 'playX',
} as const;
const stamp = new Date('2026-10-27T12:00:00Z');
const initial = {
  id: 'gam_one',
  createdAt: stamp,
  updatedAt: stamp,
  board: '.........',
  computerMoveFailure: null,
} as const;
const noServices = Context.makeUnsafe<unknown>(new Map());
const queries = makeQueryDbVersion({ models: aggregateRelease.models });
const gameRows = { ...owner, query: queries.findMany(game) };
const gameDatabase = openTestDb(aggregateRelease.models);
const actor = {
  ...human,
  nodeId: 'node_one',
  sessionId: session.sessionId,
  sessionIndex: 1,
  pushIndex: 1,
};
const create = {
  commandName: 'createGame',
  contractVersion: 1,
  payload: { id: 'gam_one' },
} as const;

function computerGame(choice: number) {
  return Effect.gen(function* () {
    const choose = vi.fn<
      (board: string, aggregateId: string) => Effect.Effect<number>
    >(() => Effect.succeed(choice));
    const harness = yield* makeSystemHarness({
      system,
      layer: () => Layer.succeed(ChooseComputerMove, choose),
    });
    const games = harness.systemApi.executeAggregateQuery(gameRows);
    return { choose, harness, games };
  });
}
const openingMove = { id: 'gam_one', board: '.........', square: 0 } as const;

describe('Tic-Tac-Toe board and computer move', () => {
  it.each([
    ['.........', 'playing', 'X'],
    ['X........', 'playing', 'O'],
    ['XO.......', 'playing', 'X'],
    ['XX.......', 'playing', null],
    ['O........', 'playing', null],
    ['XXXOO....', 'X', null],
    ['OO.XXX...', 'X', null],
    ['OO....XXX', 'X', null],
    ['XO.XO.X..', 'X', null],
    ['OX..X..XO', 'X', null],
    ['O.XO.X..X', 'X', null],
    ['XO..XO..X', 'X', null],
    ['O.X.X.X.O', 'X', null],
    ['XX.OOOX..', 'O', null],
    ['XOXOOXXXO', 'draw', null],
  ] as const)(
    'derives %s outcome %s and next turn %s',
    (board, result, next) => {
      expect(outcome(board)).toBe(result);
      expect(turn(board)).toBe(next);
    },
  );

  it.effect.each([
    { name: 'missing game', id: 'gam_missing' as const },
    { name: 'stale board', current: '.........' },
    { name: "O's turn", board: 'X........' },
    { name: 'finished game', board: 'XX.OOOX..', square: 7 },
    {
      name: 'fractional square',
      square: 2.5,
      code: 'validate-command-payload-failed',
    },
    { name: 'negative square', square: -1 },
    { name: 'past the last square', square: 9 },
    { name: 'occupied square', square: 0 },
  ])(
    'both X guards refuse $name',
    ({
      id = 'gam_one' as const,
      board = 'XO.......',
      current = board,
      square = 2,
      code = 'invalid-move',
    }) =>
      Effect.gen(function* () {
        const { db, config, readDb } = yield* gameDatabase;
        const row = { ...initial, board: current };
        db.insert(config.schema.game).values(row).run();
        const payload = { id, board, square };
        const identity = { ...claims, instanceId: id };
        const command = { ...session, payload, claims: identity };
        const local = yield* playX
          .evaluate({ command, db: readDb })
          .pipe(Effect.exit);
        expect(Exit.findErrorOption(local)).toMatchObject({ value: { code } });
        const canonical = yield* validateAggregateCommand({
          aggregateRelease,
          actorName: 'human',
          contract: playX,
          db,
          aggregateId: command.aggregateId,
          payload,
          claims: { ...human.claims, claims: identity },
        }).pipe(Effect.provideContext(noServices), Effect.exit);
        expect(Exit.findErrorOption(canonical)).toMatchObject({
          value: { code: 'aggregate-guard-failed' },
        });
        expect(db.query.game.findMany().sync()).toEqual([row]);
      }),
  );

  const oRequest = {
    operationName: 'external',
    externalContractName: 'playExternalOMove',
    externalContractVersion: 1,
    payload: { id: 'gam_one', board: 'XOX......' },
  };
  it.effect.each([
    { board: 'XO.......', square: 2, next: 'XOX......', work: [oRequest] },
    { board: 'XX.OO....', square: 2, next: 'XXXOO....', work: [] },
    { board: 'XOXXOOOX.', square: 8, next: 'XOXXOOOXX', work: [] },
  ])(
    'X emits O work only while playing ($next)',
    ({ board, square, next, work }) =>
      Effect.gen(function* () {
        const { db, config, readDb } = yield* gameDatabase;
        db.insert(config.schema.game)
          .values({ ...initial, board })
          .run();
        const id = 'gam_one';
        const evaluated = yield* playX.evaluate({
          command: { ...session, payload: { id, board, square } },
          db: readDb,
        });
        expect(evaluated.result).toBeNull();
        const operations = yield* Schema.encodeEffect(playX.operationsSchema)(
          evaluated.operations,
        );
        expect(operations).toEqual([
          {
            modelName: 'game',
            modelVersion: 1,
            operationName: 'update',
            resourceId: id,
            body: JSON.stringify({ attributes: { board: next } }),
          },
          ...work,
        ]);
        expect(db.query.game.findFirst().sync()?.board).toBe(board);
      }),
  );

  it.effect.each([
    {
      name: 'applies O',
      choice: 4,
      board: 'X...O....',
      computerMoveFailure: null,
    },
    {
      name: 'retains an unusable response',
      choice: 0.5,
      board: 'X........',
      computerMoveFailure: 'External request ended without a usable response',
    },
  ])(
    'requests one computer move and $name',
    ({ choice, board, computerMoveFailure }) =>
      Effect.gen(function* () {
        const { choose, harness, games } = yield* computerGame(choice);
        yield* harness.push({ ...actor, ...create, id: 'cmd_create' });
        yield* harness.push({
          ...actor,
          id: 'cmd_x',
          commandName: 'playX',
          sessionIndex: 2,
          pushIndex: 2,
          payload: openingMove,
        });
        expect(choose).not.toHaveBeenCalled();
        expect(yield* games).toMatchObject([
          { board: 'X........', computerMoveFailure: null },
        ]);
        yield* harness.flush();
        const applied = yield* games;
        expect(applied).toEqual([
          {
            id: 'gam_one',
            board,
            computerMoveFailure,
            createdAt: expect.any(Date),
            updatedAt: expect.any(Date),
          },
        ]);
        yield* harness.flush();
        expect(choose.mock.calls).toEqual([['X........', 'player.one']]);
        expect(yield* games).toEqual(applied);
      }).pipe(Effect.provide(NanoIdFactory)),
  );

  it.effect('stores exactly the Game fields and round-trips its resource', () =>
    Effect.gen(function* () {
      const { db } = yield* gameDatabase;
      const fields = Object.keys(initial);
      expect(db.values('PRAGMA table_info("game")').map(row => row[1])).toEqual(
        fields,
      );
      const row = { ...initial, board: 'X...O....' };
      const encoded = yield* encodeRowAsResource(game, row);
      expect(Object.keys(encoded).sort()).toEqual(
        [...fields, 'modelName', 'version'].sort(),
      );
      expect(
        Schema.decodeUnknownSync(game.resourceJsonCodec)(
          JSON.parse(JSON.stringify(encoded)),
        ),
      ).toEqual({ ...row, modelName: 'game', version: 1 });
    }),
  );

  const openForObservation = Effect.gen(function* () {
    const { db, config } = yield* gameDatabase;
    db.insert(config.schema.game)
      .values([
        {
          ...initial,
          board: 'X........',
          computerMoveFailure: 'Earlier request failed',
        },
        { ...initial, id: 'gam_other' },
      ])
      .run();
    return {
      kind: 'aggregate',
      release: aggregateRelease,
      aggregateId: owner.aggregateId,
      chainAddress: JSON.stringify([owner.aggregateName, owner.aggregateId]),
      subscriptions: [],
      db,
    } as const;
  });
  const continuation = {
    ...owner,
    id: 'cmd_o',
    kind: 'continuation',
    origin: 'external',
    branch: 'onSuccess',
    externalOrigin: { parentCommandId: 'cmd_x', operationIndex: 0 },
    commandName: 'applyComputerMove',
    contractVersion: 1,
  } as const;
  const observation = {
    id: 'gam_one',
    board: 'X........',
    square: 4,
    requestFailure: null,
  };
  const failure = { square: null, requestFailure: 'Late failure' };
  const wrongTurn = { id: 'gam_other', board: '.........' };
  it.effect.each([
    { name: 'missing game', change: { id: 'gam_missing' } },
    { name: 'stale board', change: { board: '.X.......' } },
    { name: 'stale failure', change: { ...failure, board: '.X.......' } },
    { name: 'wrong turn', change: wrongTurn },
    { name: 'wrong-turn failure', change: { ...failure, ...wrongTurn } },
    { name: 'occupied square', change: { square: 0 } },
    { name: 'out of range', change: { square: 9 } },
  ])(
    'refuses an O observation for $name without changing either game',
    ({ change }) =>
      Effect.gen(function* () {
        const store = yield* openForObservation;
        const { db } = store;
        const before = db.query.game.findMany().sync();

        const command = {
          ...continuation,
          payload: { ...observation, ...change },
        };
        const principal = yield* resolveHarnessPrincipal({
          system,
          store,
          framework: true,
          command,
        });
        const refused = yield* executeHarnessCommand({
          store,
          principal,
          command,
        }).pipe(Effect.provideContext(noServices), Effect.exit);
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'invalid-move' },
        });
        expect(db.query.game.findMany().sync()).toEqual(before);
      }),
  );

  it.effect('clears a retained failure only on a valid O move', () =>
    Effect.gen(function* () {
      const store = yield* openForObservation;
      const { db } = store;
      const command = { ...continuation, payload: observation };
      const principal = yield* resolveHarnessPrincipal({
        system,
        store,
        framework: true,
        command,
      });
      const applied = yield* executeHarnessCommand({
        store,
        principal,
        command,
      }).pipe(Effect.provideContext(noServices));
      expect(applied.work).toEqual([]);
      expect(
        db.query.game.findFirst({ where: { id: { eq: 'gam_one' } } }).sync(),
      ).toMatchObject({ board: 'X...O....', computerMoveFailure: null });
      expect(
        db.query.game.findFirst({ where: { id: { eq: 'gam_other' } } }).sync(),
      ).toEqual({ ...initial, id: 'gam_other' });
    }),
  );

  it.effect(
    'replays Game optimism without allocating or running external work',
    () =>
      Effect.gen(function* () {
        const { db, config } = yield* gameDatabase;
        db.insert(config.schema.game).values(initial).run();
        const command = {
          ...session,
          payload: yield* encodePayload(playX, {
            version: 1,
            payload: openingMove,
          }),
        };
        const allocate = vi.fn(() => Effect.succeed('unexpected'));
        const choose = vi.fn(() => Effect.succeed(4));
        const replay = makeTx('replayGameOptimism')(function* (tx) {
          return yield* replayAggregateCommandTx({
            tx,
            definition: gameSessionDefinition,
            command,
            aggregateId: owner.aggregateId,
            claims: {
              aggregateId: owner.aggregateId,
              identity: human.claims.identity,
              projection: {},
              identityBindings: gameSessionDefinition.identityBindings,
            },
            stagedAt: stamp,
          });
        });
        const replayX = replay(db).pipe(
          Effect.provideService(CuidFactory, allocate),
          Effect.provideService(ChooseComputerMove, choose),
        );
        expect(yield* replayX).toMatchObject([
          {
            operationName: 'update',
            modelName: 'game',
            modelVersion: 1,
            resourceId: 'gam_one',
          },
        ]);
        expect(yield* replayX).toBeNull();
        expect(db.query.game.findFirst().sync()).toMatchObject({
          board: 'X........',
          computerMoveFailure: null,
        });
        expect(allocate).not.toHaveBeenCalled();
        expect(choose).not.toHaveBeenCalled();
      }),
  );
});

describe('Game ownership', () => {
  it.effect('selects only the addressed game and its saved positions', () =>
    Effect.gen(function* () {
      const { db, config } = yield* openTestDb(humanV3.db.models);
      for (const suffix of ['one', 'two'] as const) {
        const gameId = `gam_${suffix}` as const;
        db.insert(config.schema.game)
          .values({ ...initial, id: gameId })
          .run();
        db.insert(config.schema.savedPosition)
          .values({
            id: `pos_${suffix}`,
            gameId,
            createdAt: stamp,
            updatedAt: stamp,
            content: JSON.stringify({ board: '.........', turn: 'X' }),
          })
          .run();
      }
      const bindings = { userId: 'player', aggregateId: 'player.two' };
      const { game, savedPosition } = humanV3.capturedSelections;
      expect(game.all(db, bindings).map(row => row.id)).toEqual(['gam_two']);
      expect(savedPosition.all(db, bindings).map(row => row.id)).toEqual([
        'pos_two',
      ]);
    }),
  );

  const denied = 'system-harness-command-forbidden';
  const agent = {
    kind: 'agent',
    agentName: 'missing',
    agentVersion: 1,
    pushIndex: 1,
  } as const;
  it.effect.each([
    {
      name: 'System',
      principal: {
        kind: 'actor' as const,
        actorName: 'system' as const,
        actorVersion: 1,
        origin: 'system' as const,
      },
      code: denied,
    },
    { name: 'Agent', principal: agent, code: denied },
    {
      name: 'wrong Aggregate',
      principal: {
        ...actor,
        claims: { ...human.claims, aggregateId: 'player.two' },
      },
      code: 'aggregate-command-scope-mismatch',
    },
    {
      name: 'a different player at the same game address',
      principal: {
        ...actor,
        claims: { ...human.claims, identity: { userId: 'other' } },
      },
      code: 'session-access-revoked',
    },
    {
      name: 'wrong instance',
      principal: {
        ...actor,
        claims: {
          ...human.claims,
          claims: { ...claims, instanceId: 'gam_two' },
        },
      },
      code: 'aggregate-guard-failed',
    },
  ])('refuses creation for $name', ({ principal, code }) =>
    Effect.gen(function* () {
      const harness = yield* makeSystemHarness({ system });
      const refused = yield* harness
        .push({ ...owner, ...principal, ...create, id: 'cmd_create' })
        .pipe(Effect.exit);
      expect(Exit.findErrorOption(refused)).toMatchObject({ value: { code } });
      expect(yield* harness.systemApi.executeAggregateQuery(gameRows)).toEqual(
        [],
      );
    }).pipe(Effect.provide(NanoIdFactory)),
  );

  it.effect('refuses a second game in the same Aggregate', () =>
    Effect.gen(function* () {
      const harness = yield* makeSystemHarness({ system });
      yield* harness.push({ ...actor, ...create, id: 'cmd_create' });
      const games = harness.systemApi.executeAggregateQuery(gameRows);
      const before = yield* games;
      const refused = yield* harness
        .push({
          ...actor,
          ...create,
          id: 'cmd_again',
          sessionIndex: 2,
          pushIndex: 2,
        })
        .pipe(Effect.exit);
      expect(Exit.findErrorOption(refused)).toMatchObject({
        value: { code: 'invalid-move' },
      });
      expect(yield* games).toEqual(before);
    }).pipe(Effect.provide(NanoIdFactory)),
  );

  it.effect(
    'rejects another instance’s move before playing in the addressed game',
    () =>
      Effect.gen(function* () {
        const { choose, harness, games } = yield* computerGame(4);
        for (const key of ['one', 'two'] as const) {
          const aggregateId = `player.${key}`;
          const instanceId = `gam_${key}` as const;
          yield* harness.push({
            ...actor,
            aggregateId,
            id: `cmd_create_${key}`,
            commandName: 'createGame',
            claims: {
              ...human.claims,
              aggregateId,
              claims: { instanceId },
            },
            payload: { id: instanceId },
          });
        }
        const move = {
          ...actor,
          commandName: 'playX',
          sessionIndex: 2,
          pushIndex: 2,
          payload: openingMove,
        };
        const other = harness.systemApi.executeAggregateQuery({
          ...gameRows,
          aggregateId: 'player.two',
        });
        const before = yield* games;
        const second = yield* other;
        expect(second).toMatchObject([{ id: 'gam_two', board: '.........' }]);
        const refused = yield* harness
          .push({
            ...move,
            id: 'cmd_wrong_claims',
            claims: {
              ...human.claims,
              claims: { ...claims, instanceId: 'gam_two' },
            },
          })
          .pipe(Effect.exit);
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'aggregate-guard-failed' },
        });
        yield* harness.flush();
        expect(choose).not.toHaveBeenCalled();
        expect(yield* games).toEqual(before);
        yield* harness.push({ ...move, id: 'cmd_own_move' });
        expect(yield* games).toMatchObject([
          { id: 'gam_one', board: 'X........' },
        ]);
        expect(yield* other).toEqual(second);
      }).pipe(Effect.provide(NanoIdFactory)),
  );
});
