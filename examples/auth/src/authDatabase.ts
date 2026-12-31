import { createHash, randomBytes } from 'node:crypto';

import {
  defineRequestState,
  getCurrentAuthEndpointContext,
} from '@better-auth/core/context';
import * as sdk from '@zerospin/sdk';
import type { ISystemHarnessApplicationApi } from '@zerospin/sdk/testing';
import type { BetterAuthOptions } from 'better-auth';
import {
  createAdapterFactory,
  type CleanedWhere,
  type CustomAdapter,
} from 'better-auth/adapters';
import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto';
import { Effect, Schema } from 'effect';

import { account, accountV1 } from './accountV1.ts';
import { authV1 } from './authV1.ts';
import { session, sessionV1 } from './sessionV1.ts';
import { user, userV1 } from './userV1.ts';

const db = sdk.makeQueryDbVersion({ models: authV1.models });
const owner = { serviceName: authV1.name, serviceVersion: authV1.version };
const UserId = sdk.makeIdSchema(user);
const parseUserId = Schema.decodeUnknownSync(UserId);
const User = Schema.Struct({
  id: UserId,
  email: Schema.String,
  emailVerified: Schema.Literal(false),
  name: Schema.String,
  image: Schema.optional(Schema.NullOr(Schema.String)),
});
const Credential = Schema.Struct({
  id: sdk.makeIdSchema(account),
  providerId: Schema.Literal('credential'),
  accountId: UserId,
  userId: UserId,
  password: Schema.NonEmptyString,
});

const Verification = Schema.Struct({
  emailVerified: Schema.Literal(true),
  updatedAt: Schema.Date,
}).annotate({ parseOptions: { onExcessProperty: 'error' } });

const Session = Schema.Struct({
  id: sdk.makeIdSchema(session),
  userId: UserId,
  token: Schema.NonEmptyString,
  expiresAt: Schema.Date,
});

function digest(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

function unsupported(): never {
  throw new Error('Unsupported Better Auth database operation');
}

const unsupportedMethods = {
  update: unsupported,
  updateMany: unsupported,
  delete: unsupported,
  deleteMany: unsupported,
  count: unsupported,
  findMany: unsupported,
};

function equality(where: CleanedWhere[] | undefined, field: string) {
  const condition = where?.[0];
  if (
    where?.length !== 1 ||
    !condition ||
    condition.field !== field ||
    condition.operator !== 'eq' ||
    condition.mode !== 'sensitive' ||
    typeof condition.value !== 'string'
  ) {
    return unsupported();
  }
  return condition.value;
}

export function authDatabase(api: ISystemHarnessApplicationApi) {
  const verifierSecret = randomBytes(32).toString('hex');

  // The stock endpoints split lookup and mutation. Bind each write to the
  // exact user or immutable credential read by this request, even under overlap.
  const reads = defineRequestState<{
    user?: typeof userV1.table.codec.Type;
    credentialRowId?: typeof Credential.Type.id;
  }>(() => ({}));

  async function findSession(where: CleanedWhere[] | undefined) {
    const token = equality(where, 'token');
    const row = await Effect.runPromise(
      api.executeServiceQuery({
        ...owner,
        query: db.findFirst(sessionV1, {
          where: { tokenDigest: { eq: digest(token) } },
        }),
      }),
    );
    return row ? { ...row, token } : null;
  }

  async function findOne<T>(input: Parameters<CustomAdapter['findOne']>[0]) {
    const { model, where } = input;
    if (model === 'session') return (await findSession(where)) as T | null;
    if (model !== 'user') return unsupported();
    const filter =
      where[0]?.field === 'id'
        ? { id: { eq: parseUserId(equality(where, 'id')) } }
        : { email: { eq: equality(where, 'email') } };
    const row = await Effect.runPromise(
      api.executeServiceQuery({
        ...owner,
        query: db.findFirst(userV1, { where: filter }),
      }),
    );
    if (row && where[0]?.field === 'email') await reads.set({ user: row });
    return (row ?? null) as T | null;
  }

  async function findMany<T>(input: Parameters<CustomAdapter['findMany']>[0]) {
    const { model, where } = input;
    if (model === 'session') {
      const row = await findSession(where);
      return (row ? [row] : []) as T[];
    }
    if (model !== 'account') return unsupported();
    const userId = parseUserId(equality(where, 'userId'));
    const row = await Effect.runPromise(
      api.executeServiceQuery({
        ...owner,
        query: db.findFirst(accountV1, { where: { userId: { eq: userId } } }),
      }),
    );
    if (!row) return [];
    const account = {
      id: row.id,
      userId,
      accountId: userId,
      providerId: 'credential',
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
    // Sign-out also lists providers. Only sign-in needs the verifier.
    const { path } = getCurrentAuthEndpointContext();
    if (path === '/sign-out') return [account] as T[];
    const state = await reads.get();
    if (path !== '/sign-in/email' || state.user?.id !== userId) {
      return unsupported();
    }
    state.credentialRowId = row.id;
    const password = await symmetricDecrypt({
      key: verifierSecret + userId,
      data: row.sealedPassword,
    });
    return [{ ...account, password }] as T[];
  }

  return (options: BetterAuthOptions) =>
    createAdapterFactory({
      config: {
        adapterId: 'zerospin',
        async transaction(callback) {
          if (getCurrentAuthEndpointContext().path !== '/sign-up/email') {
            return unsupported();
          }
          // Each callback owns its provisional IDs until the Service commits
          // both inserts together. Seal the verifier before staging it.
          let proposed: typeof User.Type | undefined;
          let credential:
            | { id: typeof Credential.Type.id; sealedPassword: string }
            | undefined;
          const transaction = createAdapterFactory({
            config: { adapterId: 'zerospin-registration' },
            adapter: () => ({
              ...unsupportedMethods,
              findOne,
              async create({ model, data }) {
                if (model === 'user' && !proposed && Schema.is(User)(data)) {
                  proposed = data;
                  return { ...data, image: data.image ?? null };
                }
                if (
                  model === 'account' &&
                  proposed &&
                  !credential &&
                  Schema.is(Credential)(data)
                ) {
                  if (
                    data.userId !== proposed.id ||
                    data.accountId !== proposed.id
                  ) {
                    throw new Error('Credential owner mismatch');
                  }
                  credential = {
                    id: data.id,
                    sealedPassword: await symmetricEncrypt({
                      key: verifierSecret + proposed.id,
                      data: data.password,
                    }),
                  };
                  return data;
                }
                return unsupported();
              },
            }),
          })(options);

          const result = await callback(transaction);
          if (!proposed && !credential) return result;
          if (!proposed || !credential) {
            throw new Error('Incomplete registration');
          }
          const outcome = await Effect.runPromise(
            api.getServiceApi(authV1).registerUser({
              userId: proposed.id,
              accountId: credential.id,
              email: proposed.email,
              name: proposed.name,
              image: proposed.image ?? null,
              sealedPassword: credential.sealedPassword,
            }),
          );
          if (outcome._tag === 'Success') return result;
          if (outcome.failure.code !== 'email-already-registered') {
            throw new Error(outcome.failure.code);
          }

          // Better Auth resets the hook queue on callback re-entry. Only a known
          // address conflict can take its read-only synthetic-response branch.
          return callback({ ...transaction, create: unsupported });
        },
      },
      adapter: () => ({
        ...unsupportedMethods,
        findOne,
        findMany,
        async update({ model, where, update }) {
          const state = await reads.get();
          if (
            model !== 'user' ||
            !state.user ||
            getCurrentAuthEndpointContext().path !== '/verify-email' ||
            !Schema.is(Verification)(update)
          ) {
            return unsupported();
          }
          const email = equality(where, 'email');
          const outcome = await Effect.runPromise(
            api
              .getServiceApi(authV1)
              .verifyEmail({ userId: state.user.id, email }),
          );
          if (outcome._tag === 'Failure') throw new Error(outcome.failure.code);
          return { ...state.user, ...update };
        },
        async create({ model, data }) {
          const { credentialRowId } = await reads.get();
          if (
            model !== 'session' ||
            !credentialRowId ||
            !Schema.is(Session)(data)
          ) {
            return unsupported();
          }
          const outcome = await Effect.runPromise(
            api.getServiceApi(authV1).createSession({
              userId: data.userId,
              accountId: credentialRowId,
              sessionId: data.id,
              tokenDigest: digest(data.token),
              expiresAt: data.expiresAt,
            }),
          );
          if (outcome._tag === 'Failure') throw new Error(outcome.failure.code);
          return data;
        },
        async delete({ model, where }) {
          if (model !== 'session') return unsupported();
          const outcome = await Effect.runPromise(
            api.getServiceApi(authV1).revokeSession({
              tokenDigest: digest(equality(where, 'token')),
            }),
          );
          if (outcome._tag === 'Failure') throw new Error(outcome.failure.code);
        },
      }),
    })(options);
}
