import '@zerospin/server-only';
import { mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { pick } from 'es-toolkit';

import type { IAnyAggregateRelease } from '../../aggregate/types.ts';
import type { RecordedServiceInputSchema } from '../../contracts/CommandSchema.ts';
import { makeCommandPayloadCodec } from '../../contracts/makeCommandPayloadCodec.ts';
import type { ITx } from '../../drizzle/types.ts';
import {
  selectionCommandName,
  selectionPayload,
} from '../importAggregateSelection.ts';

import { makeSelectedResourceDelta } from './makeSelectedResourceDelta.ts';
import { readSelectedResources } from './readSelectedResources.ts';

export type ISelectionPublication = {
  actorName: string;
  actorVersion: number;
  modelName: string;
  command: typeof RecordedServiceInputSchema.Type;
};

const payloadCodec = makeCommandPayloadCodec(selectionPayload);

/**
 * Freeze the visible rows before a write. Run the returned effect after all
 * operations, including extensions, while the same transaction is still open.
 * Reread the selection because writes to related models can change membership.
 */
export const capturePublications = Effect.fn('capturePublications')(
  function* (props: {
    db: ITx;
    release: IAnyAggregateRelease;
    aggregateId: string;
    snapshot?: boolean;
  }) {
    const { db, release, aggregateId, snapshot } = props;
    const publications: {
      actor: IAnyAggregateRelease['actors'][string];
      publication: NonNullable<
        IAnyAggregateRelease['actors'][string]['publishTo']
      >;
      read: ReturnType<typeof readSelectedResources>;
      before: Effect.Success<ReturnType<typeof readSelectedResources>>;
    }[] = [];
    for (const actor of Object.values(release.actors)) {
      const publication = actor.publishTo;
      if (!publication) continue;
      const read = readSelectedResources({
        db,
        models: release.models,
        exposedModels: publication.exposedModels,
        selections: pick(
          actor.capturedSelections,
          Object.keys(publication.exposedModels),
        ),
        identity: { aggregateId },
      });
      const before = snapshot ? [] : yield* read;
      publications.push({ actor, publication, read, before });
    }
    return Effect.gen(function* () {
      const changes: ISelectionPublication[] = [];
      for (const { actor, publication, read, before } of publications) {
        const delta = makeSelectedResourceDelta({ before, after: yield* read });
        for (const modelName of Object.keys(publication.exposedModels)) {
          const upserted = delta.upserted.filter(
            row => row.modelName === modelName,
          );
          const deleted = delta.deleted
            .filter(row => row.modelName === modelName)
            .map(row => row.id);
          if (!upserted.length && !deleted.length) continue;
          const payload = yield* Schema.encodeEffect(payloadCodec)({
            aggregateId,
            upserted,
            deleted,
          }).pipe(
            mapParseError({
              code: 'encode-command-payload-failed',
              prefix: 'Failed to encode published selection',
            }),
          );
          changes.push({
            actorName: actor.name,
            actorVersion: actor.version,
            modelName,
            command: {
              serviceName: publication.service.name,
              serviceVersion: publication.version,
              commandName: selectionCommandName(modelName),
              contractVersion: 1,
              payload,
            },
          });
        }
      }
      return changes;
    });
  },
);
