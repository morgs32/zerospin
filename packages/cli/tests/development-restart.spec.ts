import { glob } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import * as NodeFileSystem from '@effect/platform-node-shared/NodeFileSystem';
import * as NodePath from '@effect/platform-node-shared/NodePath';
import * as NodeTerminal from '@effect/platform-node-shared/NodeTerminal';
import { it } from '@effect/vitest';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { ISystemGatewayRpc } from '@zerospin/core/systemApi/ISystemGatewayRpc';
import { getApi } from '@zerospin/core/utils/getApi/getApi';
import type { IAnyError } from '@zerospin/error';
import { Deferred, Effect, FileSystem, Layer } from 'effect';
import { expect } from 'vitest';

import type * as ProjectLoader from '../dist/deploy/loadZerospinConfigFn.js';
import { initializeDevelopmentSystem } from '../dist/dev/initializeDevelopmentSystem.js';
import { openDevelopmentWorker } from '../dist/dev/openDevelopmentWorker.js';
import { openDevelopmentWorkspace } from '../dist/dev/openDevelopmentWorkspace.js';
import { loadWranglerDevelopmentAdapter } from '../dist/dev/WranglerDevelopmentAdapter.js';

// Keep the loader and its Jiti imports in Node's module graph so declarations
// share the same runtime identity.
const require = createRequire(import.meta.url);
const {
  loadZerospinProject,
}: typeof ProjectLoader = require('../dist/deploy/loadZerospinConfigFn.js');

const prepareProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const cwd = yield* fs.makeTempDirectoryScoped({
    directory: fileURLToPath(new URL('.', import.meta.url)),
    prefix: '.restart-',
  });
  yield* fs.writeFileString(
    join(cwd, 'reservations.ts'),
    `
      import { defineService } from '@zerospin/core/service/defineService';
      import { makeService } from '@zerospin/core/service/make/makeService';
      export const reservations = makeService({
        definition: defineService({ name: 'reservations' }),
        version: 1, models: {}, contracts: {},
      });
    `,
  );
  yield* fs.writeFileString(
    join(cwd, 'system.ts'),
    `
      import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
      import { reservations } from './reservations';
      export const system = makeSystem({
        name: 'restart', aggregates: {},
        services: { reservations: { releases: { 1: reservations } } },
      });
    `,
  );
  yield* fs.writeFileString(
    join(cwd, 'zerospin.config.ts'),
    `
      import { makeConfig } from '@zerospin/core/system/make/makeConfig';
      import { system } from './system';
      export default makeConfig({ system });
    `,
  );
  const { config, ownerReleases } = yield* loadZerospinProject({
    cwd,
    resolveReleaseSources: true,
  });
  return {
    cwd,
    config,
    ownerReleases,
    systemSpec: makeSystemSpec({ system: config.system }),
    wrangler: loadWranglerDevelopmentAdapter(cwd),
    wranglerBinPath: join(
      dirname(require.resolve('wrangler/package.json')),
      'bin',
      'wrangler.js',
    ),
    port: undefined,
    registry: join(cwd, 'registry'),
  };
});

it.live(
  'restarts with the accepted Service Worker pin and checks its retained storage',
  () =>
    Effect.gen(function* () {
      const project = yield* prepareProject;
      const open = Effect.gen(function* () {
        const stopped = yield* Deferred.make<void, IAnyError>();
        const workspace = yield* openDevelopmentWorkspace(
          project,
          { clean: false },
          stopped,
        );
        workspace.environment.WRANGLER_LOG = 'error';
        const url = yield* openDevelopmentWorker(project, workspace, stopped);
        const api = yield* getApi<ISystemGatewayRpc>(url)(gateway =>
          gateway.getSystemApi({ zerospinSecretKey: 'sk_dev' }),
        );
        return { api, url, persistPath: workspace.persistPath };
      });
      const start = Effect.gen(function* () {
        const { api, url, persistPath } = yield* open;
        yield* initializeDevelopmentSystem(url);
        const { acceptedOwnerReleases } = yield* api.preflightDeployment({
          systemSpec: project.systemSpec,
        });
        const registrations = yield* api.getRepoRegistrations({
          repoType: 'ServiceVersionRepo',
        });
        return { acceptedOwnerReleases, registrations, persistPath };
      }).pipe(Effect.scoped);
      // Close the Workers before each restart to force a cold catalog read.
      const first = yield* start;
      expect(first.acceptedOwnerReleases).toHaveLength(1);
      expect(first.registrations).toHaveLength(1);
      expect(yield* start).toEqual(first);

      // Only the bound Service Worker can inspect this database. Pin discovery
      // still succeeds, then acceptance must stop without changing storage.
      const files = yield* Effect.promise(() =>
        Array.fromAsync(
          glob('v3/do/*-ServiceVersionRepo/*.sqlite', {
            cwd: first.persistPath,
          }),
        ),
      );
      const retained = files.filter(file => !file.endsWith('/metadata.sqlite'));
      expect(retained).toHaveLength(1);
      const path = join(first.persistPath, retained[0]!);
      {
        using db = new DatabaseSync(path);
        db.exec(
          'ALTER TABLE materializationHead RENAME COLUMN serviceIndex TO previousIndex',
        );
      }
      const storage = () => {
        using db = new DatabaseSync(path, { readOnly: true });
        return {
          schema: db
            .prepare('SELECT sql FROM sqlite_schema ORDER BY name')
            .all(),
          ledger: db.prepare('SELECT * FROM applied_migrations').all(),
        };
      };
      const before = storage();
      yield* Effect.gen(function* () {
        const { api } = yield* open;
        const refusal = {
          _tag: 'Failure',
          failure: {
            code: 'system-worker-storage-layout-incompatible',
            message: expect.stringContaining('serviceIndex'),
          },
        };
        expect(
          yield* Effect.result(
            api.preflightDeployment({
              systemSpec: project.systemSpec,
            }),
          ),
        ).toMatchObject(refusal);
        expect(yield* Effect.result(api.acceptSystemSpec())).toMatchObject(
          refusal,
        );
      }).pipe(Effect.scoped);
      expect(storage()).toEqual(before);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          NodeFileSystem.layer,
          NodePath.layer,
          NodeTerminal.layer,
        ),
      ),
    ),
  120_000,
);
