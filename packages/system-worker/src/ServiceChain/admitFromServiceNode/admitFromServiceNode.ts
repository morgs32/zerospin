import { ServiceNodePushSchema } from '@zerospin/core/contracts/CommandSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IRecoveryRegistry } from '../../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { isNextNodePushIndex } from '../../nextNodePushIndex.js';
import { validateReleaseAdmission } from '../../ownerOperations/validateReleaseAdmission.js';
import { readPublishedPush } from '../../readPublishedPush.js';
import { requireServiceAccess } from '../../ServiceVersionRepo/requireServiceAccess.js';
import type { makeChainReleaseWork } from '../../SystemRepo/releaseUse/makeChainReleaseWork.js';
import { readReplayCommandsPage } from '../readReplayCommandsPage.js';
import { serviceChainDbConfig } from '../serviceChainDbConfig.js';

import { admitFromServiceNodeTx } from './admitFromServiceNodeTx.js';
import { classifyServiceAdmissionFailure } from './classifyServiceAdmissionFailure.js';
import { readServiceNodeProducer } from './serviceNodePushIndex.js';

/**
 * ServiceChain binds a Node push to producer progress. A successful reply
 * lets the Node advance while executeCommandOutbox owns execution.
 *
 * 1. Validate the submitted page.
 * 2. Resolve release admission for fresh positions.
 * 3. Commit the page with recovery armed.
 */
export const admitFromServiceNode = makeFn('ServiceChain.admitFromServiceNode')(
  function* (props: {
    commands: readonly unknown[];
    commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
    db: IDb;
    key: { systemId: string; serviceName: string };
    admission: ReturnType<typeof makeChainReleaseWork>['admission'];
  }) {
    // 1 — Validate every command against this Service before checking release grants.
    const { key, commands: inputCommands, db } = props;

    const commands = yield* Schema.decodeUnknownEffect(
      Schema.Array(
        ServiceNodePushSchema.check(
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

    // 2 — An earlier push in this batch can fill the next slot. A concurrent
    // retry can also commit while release validation is in flight.
    const batchPositions = new Map<string, number>();
    const validated = [];
    for (const command of commands) {
      const durablePosition = yield* readServiceNodeProducer(db, command);
      const lastPushIndex = Math.max(
        durablePosition?.lastPushIndex ?? 0,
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
      const registered = yield* props.admission(command.serviceVersion).pipe(
        Effect.andThen(() =>
          validateReleaseAdmission({ ...command, origin: 'session' }),
        ),
        Effect.tap(() => requireServiceAccess({ ...key, ...command })),
        Effect.catch(error =>
          readServiceNodeProducer(db, command).pipe(
            Effect.flatMap(position =>
              (position?.lastPushIndex ?? 0) >= command.pushIndex
                ? Effect.succeed(undefined)
                : Effect.fail(error),
            ),
          ),
        ),
      );
      batchPositions.set(command.nodeId, command.pushIndex);
      validated.push({ command, registered });
    }

    // 3 — Roll back before reading published history. Another caller may
    // have appended and compacted this position while recovery was arming.
    for (;;) {
      const result = yield* admitFromServiceNodeTx(db, validated).pipe(
        props.commitWithRecovery,
        Effect.catchTag('ReadPublishedNodePush', request =>
          Effect.succeed(request),
        ),
        Effect.catchCause(cause => classifyServiceAdmissionFailure(cause)),
      );
      if (Array.isArray(result)) return result;
      const { entry } = result;
      const { nodeId, pushIndex } = entry.command;
      const { finalizedPosition } = serviceChainDbConfig.schema;
      entry.admittedCommand = yield* readPublishedPush({
        pushIndex,
        compactedThroughIndex:
          db.select().from(finalizedPosition).get()?.compactedThroughIndex ?? 0,
        readPage: page => readReplayCommandsPage(db, key, page),
        matches: row =>
          row.kind === 'actor' &&
          row.origin === 'session' &&
          row.nodeId === nodeId &&
          row.pushIndex === pushIndex,
      });
    }
  },
  Effect.scoped,
);
