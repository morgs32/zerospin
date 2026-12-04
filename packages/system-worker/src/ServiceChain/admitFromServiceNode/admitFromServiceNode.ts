import { EncodedActorServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { isNextNodePushIndex } from '../../nextNodePushIndex.js';
import { validateReleaseAdmission } from '../../ownerOperations/validateReleaseAdmission.js';
import type { makeChainReleaseWork } from '../../SystemRepo/releaseUse/makeChainReleaseWork.js';

import { admitFromServiceNodeTx } from './admitFromServiceNodeTx.js';
import { classifyServiceAdmissionFailure } from './classifyServiceAdmissionFailure.js';
import { readServiceNodePushIndex } from './serviceNodePushIndex.js';

/** Decode the complete ordinary envelope once, then recover or admit each occurrence atomically. */
export const admitFromServiceNode = makeFn('ServiceChain.admitFromServiceNode')(
  function* (props: {
    commands: readonly unknown[];
    db: IDb;
    key: { systemId: string; serviceName: string };
    admission: ReturnType<typeof makeChainReleaseWork>['admission'];
  }) {
    const { key, commands: inputCommands, db } = props;

    const commands = yield* Schema.decodeUnknownEffect(
      Schema.Array(
        EncodedActorServiceCommandSchema.check(
          Schema.makeFilter(
            command =>
              command.serviceName === key.serviceName || {
                path: ['serviceName'],
                issue: 'Command does not match the bound service',
              },
          ),
        ),
      ),
    )(inputCommands, { concurrency: 1, onExcessProperty: 'error' }).pipe(
      mapParseError({
        code: 'service-admission-encode-failed',
        prefix: 'Invalid service input',
      }),
    );
    if (commands.length > 64) {
      return yield* makeZerospinError('service-admission-batch-too-large');
    }
    const batchPositions = new Map<string, number>();
    const validated = [];
    for (const command of commands) {
      const durablePosition = yield* readServiceNodePushIndex(db, command);
      const lastPushIndex = Math.max(
        durablePosition,
        batchPositions.get(command.nodeId) ?? 0,
      );
      const fresh = yield* isNextNodePushIndex(
        lastPushIndex,
        command.pushIndex,
      );
      if (!fresh) {
        validated.push({ command, registered: undefined });
        continue;
      }
      const registered = yield* props
        .admission(command.serviceVersion, command.id)
        .pipe(
          Effect.andThen(() => validateReleaseAdmission(command)),
          Effect.catch(error =>
            readServiceNodePushIndex(db, command).pipe(
              Effect.flatMap(position =>
                position >= command.pushIndex
                  ? Effect.succeed(undefined)
                  : Effect.fail(error),
              ),
            ),
          ),
        );
      batchPositions.set(command.nodeId, command.pushIndex);
      validated.push({ command, registered });
    }
    return yield* admitFromServiceNodeTx(db, validated).pipe(
      Effect.catchCause(cause => classifyServiceAdmissionFailure(cause)),
    );
  },
  Effect.scoped,
);
