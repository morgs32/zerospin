import {
  ServiceHistoryCommandSchema,
  type IServiceHistoryCommand,
} from '@zerospin/core/commandHistory/CommandHistorySchema';
import { serviceResolutionClaims } from '@zerospin/core/serviceSession/serviceResolutionClaims';
import type { IZerospinError } from '@zerospin/error';
import type * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { actorCommandHistory } from '../actorCommandHistory/actorCommandHistory.js';
import {
  actorVersionHistory,
  type IActorStorage,
} from '../actorVersionHistory/actorVersionHistory.js';
import {
  fromServiceActorRow,
  ServiceActorVersionKeySchema,
  toServiceActorRow,
  type IServiceActorVersionArchive,
  type IServiceActorVersionArchiveKey,
} from '../ServiceActorExposedArchive/serviceActorArchive.js';
import { genesisDispositionChainHash } from '../serviceDispositionChainHash/serviceDispositionChainHash.js';
import { ServiceExposedPublicationSchema } from '../serviceProjection/serviceExposedPublication.js';

import {
  serviceActorChainName,
  type IServiceActorKey,
} from './serviceActorChainName.js';

export class ServiceActorStorage {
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
      key: IServiceActorKey;
      getCommandArchive: Parameters<
        typeof actorCommandHistory<IServiceActorKey, IServiceHistoryCommand>
      >[0]['getArchive'];
      getVersionArchive: (props: {
        key: IServiceActorVersionArchiveKey;
      }) => Effect.Effect<IServiceActorVersionArchive, IZerospinError>;
    },
  ) {
    const { key, getCommandArchive, getVersionArchive, ...storage } = props;
    const originals = actorCommandHistory({
      ...storage,
      key,
      keySchema: serviceActorChainName.keyCodec,
      commandSchema: ServiceHistoryCommandSchema,
      sourceIndex: command => command.serviceIndex,
      getArchive: getCommandArchive,
    });
    this.appendOriginalCommand = originals.append;
    this.readPage = originals.readPage;
    this.readTip = originals.readTip;
    const versions = actorVersionHistory({
      ...storage,
      key,
      sourceSchema: Schema.toType(ServiceActorVersionKeySchema),
      genesis: genesisDispositionChainHash,
      commandSchema: ServiceExposedPublicationSchema,
      toRow: toServiceActorRow,
      fromRow: fromServiceActorRow,
      expectedClaims: serviceResolutionClaims(key),
      archiveAt: (sourceKey, firstServiceIndex) =>
        getVersionArchive({ key: { ...sourceKey, firstServiceIndex } }),
      archivePage: (afterServiceIndex, throughServiceIndex, limit) => ({
        afterServiceIndex,
        throughServiceIndex,
        limit,
      }),
      split: ({ serviceVersion, actorVersion, ...key }) => ({
        key,
        version: { ownerVersion: serviceVersion, actorVersion },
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
