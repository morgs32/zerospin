import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

const job = sdk.makeModel({
  definition: sdk.defineModel({ name: 'digestJob', abbreviation: 'djob' }),
  version: 1,
  attributes: { recipientId: sdk.primitives.text() },
  indexes: [],
});

const start = sdk.makeContract({
  definition: sdk.defineServiceContract('start'),
  version: 1,
  payload: { recipientId: sdk.primitives.text() },
  models: {},
  operations: { create: job.operations.create },
  program: ({ payload, operations }) =>
    operations.create({
      resourceId: sdk.prefixId(job, payload.recipientId),
      attributes: payload,
    }),
});

const finish = sdk.makeContract({
  definition: sdk.defineServiceContract('finish'),
  version: 1,
  payload: { recipientId: sdk.primitives.text() },
  models: { digestJob: { model: job, fields: [] } },
  operations: { remove: job.operations.delete },
  program: ({ payload, operations }) =>
    operations.remove({ resourceId: sdk.prefixId(job, payload.recipientId) }),
});

export const digestServiceV1 = server.makeService({
  definition: sdk.defineService({ name: 'digest-service' }),
  version: 1,
  models: { digestJob: job },
  contracts: { start },
  scheduledContracts: { finish },
  onEvaluatedCommand: ({ command, db, scheduleCommand }) =>
    Effect.gen(function* () {
      if (
        command.commandName !== 'start' ||
        command.outcome._tag !== 'Success'
      ) {
        return;
      }
      const jobs = yield* db.findMany(job, {
        where: { recipientId: { eq: 'user_bob' } },
      });
      for (const { recipientId } of jobs) {
        yield* scheduleCommand(finish, {
          key: `digest/${recipientId}`,
          at: command.outcome.finalizedAt.getTime() + 1000,
          payload: { recipientId },
        });
      }
    }),
});
