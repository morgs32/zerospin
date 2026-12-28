import {
  AggregateHistoryCommandSchema,
  type IAggregateHistoryCommand,
} from '@zerospin/core/commandHistory/CommandHistorySchema';
import { sessionIdentity } from '@zerospin/core/identity/sameSessionIdentity';
import type { IZerospinError } from '@zerospin/error';
import type * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { actorCommandHistory } from '../actorCommandHistory/actorCommandHistory.js';
import {
  actorVersionHistory,
  type IActorStorage,
} from '../actorVersionHistory/actorVersionHistory.js';
import {
  AggregateActorVersionKeySchema,
  fromAggregateActorRow,
  toAggregateActorRow,
  type IAggregateActorVersionArchive,
  type IAggregateActorVersionArchiveKey,
} from '../AggregateActorVersionArchive/aggregateActorArchive.js';
import { genesisDispositionChainHash } from '../aggregateDispositionChainHash/aggregateDispositionChainHash.js';
import { AggregateExposedPublicationSchema } from '../aggregateSessionChain/aggregateExposedPublication.js';

import {
  aggregateActorChainName,
  type IAggregateActorKey,
} from './aggregateActorChainName.js';

export class AggregateActorStorage {
  readonly initializeCheckpoint;
  readonly readHead;
  readonly getCheckpoint;
  readonly getResolvedThrough;
  readonly readResolutions;
  readonly appendExposedCommands;
  readonly readBrowserPage;
  readonly readExposedCommands;
  readonly appendOriginalCommand;
  readonly readPage;
  readonly readTip;

  constructor(
    props: IActorStorage & {
      key: IAggregateActorKey;
      getCommandArchive: Parameters<
        typeof actorCommandHistory<IAggregateActorKey, IAggregateHistoryCommand>
      >[0]['getArchive'];
      getVersionArchive: (props: {
        key: IAggregateActorVersionArchiveKey;
      }) => Effect.Effect<IAggregateActorVersionArchive, IZerospinError>;
    },
  ) {
    const { key, getCommandArchive, getVersionArchive, ...storage } = props;
    const originals = actorCommandHistory({
      ...storage,
      key,
      keySchema: aggregateActorChainName.keyCodec,
      commandSchema: AggregateHistoryCommandSchema,
      sourceIndex: command => command.aggregateIndex,
      getArchive: getCommandArchive,
    });
    this.appendOriginalCommand = originals.append;
    this.readPage = originals.readPage;
    this.readTip = originals.readTip;
    const versions = actorVersionHistory({
      ...storage,
      key,
      sourceSchema: Schema.toType(AggregateActorVersionKeySchema),
      genesis: genesisDispositionChainHash,
      commandSchema: AggregateExposedPublicationSchema,
      toRow: toAggregateActorRow,
      fromRow: fromAggregateActorRow,
      expectedClaims: sessionIdentity(key),
      archiveAt: (sourceKey, firstAggregateIndex) =>
        getVersionArchive({ key: { ...sourceKey, firstAggregateIndex } }),
      archivePage: (afterAggregateIndex, throughAggregateIndex, limit) => ({
        afterAggregateIndex,
        throughAggregateIndex,
        limit,
      }),
      split: ({ aggregateVersion, actorVersion, ...key }) => ({
        key,
        version: { ownerVersion: aggregateVersion, actorVersion },
      }),
    });
    this.initializeCheckpoint = versions.initializeCheckpoint;
    this.readHead = versions.readHead;
    this.getCheckpoint = versions.getCheckpoint;
    this.getResolvedThrough = versions.getResolvedThrough;
    this.readResolutions = versions.readResolutions;
    this.appendExposedCommands = versions.appendExposedCommands;
    this.readBrowserPage = versions.readBrowserPage;
    this.readExposedCommands = versions.readExposedCommands;
  }
}
