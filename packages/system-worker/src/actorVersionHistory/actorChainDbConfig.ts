import { CommandResolutionSchema } from '@zerospin/core/contracts/CommandResolutionSchema';
import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { ActorDeltaSchema } from '@zerospin/core/models/ActorDeltaSchema';
import { makeTable, primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import { actorCommandHistoryDbConfig } from '../actorCommandHistory/actorCommandHistoryDbConfig.js';

const version = {
  ownerVersion: primitives.integer(),
  actorVersion: primitives.integer(),
};
const position = { ...version, ownerIndex: primitives.integer() };

export const exposedCommands = makeTable({
  name: 'exposedCommands',
  shape: {
    ...position,
    dispositionChainHash: primitives.text(),
    id: primitives.id({ abbreviation: 'cmd' }),
    commandName: primitives.text(),
    delta: primitives.json({ schema: ActorDeltaSchema }),
  },
  indexes: [
    {
      name: 'exposed_position',
      columns: ['ownerVersion', 'actorVersion', 'ownerIndex'],
      unique: true,
    },
    {
      name: 'exposed_id',
      columns: ['ownerVersion', 'actorVersion', 'id'],
      unique: true,
    },
  ],
});

export const commandResolutions = makeTable({
  name: 'commandResolutions',
  shape: {
    ...position,
    nodeId: primitives.text(),
    pushIndex: primitives.integer(),
    sessionName: primitives.text(),
    claims: primitives.json({ schema: CommandResolutionSchema.fields.claims }),
    failure: primitives.json({
      schema: CommandResolutionSchema.fields.failure,
      nullable: true,
    }),
  },
  indexes: [
    {
      name: 'resolution_position',
      columns: ['ownerVersion', 'actorVersion', 'ownerIndex'],
      unique: true,
    },
    {
      name: 'resolution_push',
      columns: ['ownerVersion', 'actorVersion', 'nodeId', 'pushIndex'],
      unique: true,
    },
  ],
});

export const actorChainDbConfig = makeDbConfig({
  tables: {
    ...actorCommandHistoryDbConfig.tables,
    exposedCommands,
    commandResolutions,
    // Preserve Node uniqueness across Archive ranges and locate older missing
    // results without scanning unrelated selected rows or retaining their payloads.
    resolutionPositions: makeTable({
      name: 'resolutionPositions',
      shape: {
        ...position,
        nodeId: primitives.text(),
        sessionName: primitives.text(),
        pushIndex: primitives.integer(),
      },
      indexes: [
        {
          name: 'position_push',
          columns: ['ownerVersion', 'actorVersion', 'nodeId', 'pushIndex'],
          unique: true,
        },
        {
          name: 'position_prefix',
          columns: ['ownerVersion', 'actorVersion', 'nodeId', 'ownerIndex'],
          unique: true,
        },
      ],
    }),
    historyHeads: makeTable({
      name: 'historyHeads',
      shape: {
        ...version,
        initialIndex: primitives.integer(),
        initialDispositionChainHash: primitives.text(),
        ownerIndex: primitives.integer(),
        dispositionChainHash: primitives.text(),
        archivedThrough: primitives.integer(),
      },
      indexes: [
        {
          name: 'history_version',
          columns: ['ownerVersion', 'actorVersion'],
          unique: true,
        },
      ],
    }),
    connectionLocks: makeTable({
      name: 'connectionLocks',
      shape: {
        connectionId: primitives.text({ primaryKey: true }),
        ...version,
        modelNames: primitives.json({
          schema: Schema.Array(Schema.NonEmptyString),
        }),
        contractVersions: primitives.json({
          schema: Schema.Record(Schema.NonEmptyString, VersionSchema),
        }),
      },
    }),
  },
});
