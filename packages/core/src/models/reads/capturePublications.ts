import '@zerospin/server-only';
import { mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { groupBy } from 'es-toolkit';

import type { IAnyAggregateRelease } from '../../aggregate/types.ts';
import type { RecordedServiceInputSchema } from '../../contracts/CommandSchema.ts';
import { makeCommandPayloadCodec } from '../../contracts/makeCommandPayloadCodec.ts';
import type { ITx } from '../../drizzle/types.ts';
import { makeSystemSpec } from '../../system/make/makeSystemSpec.ts';
import { getAggregateSelectionSubscriptions } from '../../system/selectionSubscriptions.ts';
import type { ISystem } from '../../system/types.ts';
import {
  selectionCommandName,
  selectionPayload,
} from '../importAggregateSelection.ts';

import { makeSelectedResourceDelta } from './makeSelectedResourceDelta.ts';
import { readActorSelection } from './readActorSelection.ts';

export type ISelectionPublication = {
  actorName: string;
  actorVersion: number;
  modelName: string;
  command: typeof RecordedServiceInputSchema.Type;
};

const payloadCodec = makeCommandPayloadCodec(selectionPayload);

/** Freeze each selected graph before writes. Revisit the same graph after
 * extensions because a related model can change which rows are visible. */
export const capturePublications = Effect.fn('capturePublications')(
  function* (props: {
    db: ITx;
    system: ISystem;
    release: IAnyAggregateRelease;
    aggregateId: string;
    snapshot?: boolean;
  }) {
    const { db, system, release, aggregateId, snapshot } = props;
    const changes: ISelectionPublication[] = [];
    if (!Object.values(release.actors).some(actor => actor.publication)) {
      return Effect.succeed(changes);
    }

    // The harness has a single System. This release pins one version of
    // each Actor and this execution already pins its Aggregate instance.
    const spec = makeSystemSpec({ system });
    const key = {
      systemId: system.name,
      aggregateName: release.name,
      aggregateVersion: release.version,
      aggregateId,
    };
    const subscriptions = getAggregateSelectionSubscriptions(spec, key);
    const publications: {
      subscribers: typeof subscriptions;
      read: ReturnType<typeof readActorSelection>;
      before: Effect.Success<ReturnType<typeof readActorSelection>>;
    }[] = [];
    for (const subscribers of Object.values(
      groupBy(subscriptions, binding => binding.actorName),
    )) {
      const binding = subscribers[0];
      if (!binding) continue;
      const read = readActorSelection({
        db,
        release,
        binding,
        spec,
        key: {
          ...key,
          serviceName: binding.serviceName,
          serviceVersion: binding.serviceVersion,
        },
      });
      publications.push({
        subscribers,
        read,
        before: snapshot ? [] : yield* read,
      });
    }
    return Effect.gen(function* () {
      for (const { subscribers, read, before } of publications) {
        const delta = makeSelectedResourceDelta({ before, after: yield* read });
        const models = new Set(
          [...delta.upserted, ...delta.deleted].map(row => row.modelName),
        );
        for (const modelName of models) {
          const payload = yield* Schema.encodeEffect(payloadCodec)({
            aggregateId,
            upserted: delta.upserted.filter(row => row.modelName === modelName),
            deleted: delta.deleted
              .filter(row => row.modelName === modelName)
              .map(row => row.id),
          }).pipe(
            mapParseError({
              code: 'encode-command-payload-failed',
              prefix: 'Failed to encode published selection',
            }),
          );
          for (const {
            actorName,
            actorVersion,
            serviceName,
            serviceVersion,
          } of subscribers) {
            changes.push({
              actorName,
              actorVersion,
              modelName,
              command: {
                serviceName,
                serviceVersion,
                commandName: selectionCommandName(modelName),
                contractVersion: 1,
                payload,
              },
            });
          }
        }
      }
      return changes;
    });
  },
);
