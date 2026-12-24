import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  makeZerospinError,
  mapParseError,
  ZerospinErrorJsonSchema,
} from '@zerospin/error';
import type { IAgentAdmissionFailure } from '@zerospin/system-worker/agentRepo/agentRepoDbConfig';
import type {
  IAgentDelivery,
  IAgentProjectionKey,
} from '@zerospin/system-worker/agentRepo/agentRuntimeTypes';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';

const AgentAdmissionProgress = Schema.Struct({
  agentVersion: VersionSchema,
  acknowledgedPushIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type IAgentAdmission =
  | typeof AgentAdmissionProgress.Type
  | IAgentAdmissionFailure;

const Resource = Schema.fromJsonString(
  Schema.Struct({ resourceId: Schema.NonEmptyString }),
);

// Only an explicit rejection of the submitted command can stop a producer.
// Deployment, release availability, transport and storage errors must retry.
const invalidCommand = new Set([
  'command-admission-grant-invalid',
  'command-admission-contract-unavailable',
  'aggregate-producer-binding-invalid',
  'aggregate-agent-producer-index-invalid',
  'aggregate-chain-command-invalid',
  'service-command-producer-invalid',
  'service-command-producer-mismatch',
  'service-agent-producer-index-mismatch',
  'service-command-invalid',
  'service-command-scope-mismatch',
  'admission-contract-not-found',
  'public-async-command-forbidden',
  'decode-command-payload-failed',
]);

export const readAgentAdmission = Effect.fn('AgentRepo.readAgentAdmission')(
  function* (props: {
    envelope: Parameters<typeof readRpcEnvelope>[0];
    delivery: IAgentDelivery;
    key: IAgentProjectionKey;
  }) {
    const { envelope, delivery, key } = props;
    const result = yield* Effect.result(readRpcEnvelope(envelope));
    if (Result.isFailure(result)) {
      const error = result.failure;
      if (!Schema.is(ZerospinErrorJsonSchema)(error) || 'scope' in error) {
        return yield* Effect.fail(error);
      }
      if (!invalidCommand.has(error.code)) {
        return yield* makeZerospinError(error);
      }
      const { commandName, pushIndex, payload } = delivery;
      const failure: IAgentAdmissionFailure = {
        ...key,
        commandName,
        pushIndex,
        resourceId: Schema.decodeUnknownOption(Resource)(payload).pipe(
          Option.map(resource => resource.resourceId),
          Option.getOrNull,
        ),
        code: error.code,
        message: error.message,
      };
      return failure;
    }
    const progress = yield* Schema.decodeUnknownEffect(AgentAdmissionProgress)(
      result.success,
      { onExcessProperty: 'error' },
    ).pipe(
      mapParseError({
        code: 'command-delivery-checkpoint-invalid',
        prefix: 'command-delivery-checkpoint-invalid',
      }),
    );
    if (
      progress.agentVersion !== delivery.agentVersion ||
      progress.acknowledgedPushIndex < delivery.pushIndex
    ) {
      return yield* makeZerospinError('command-delivery-checkpoint-invalid');
    }
    return progress;
  },
);
