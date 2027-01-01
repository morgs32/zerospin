import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { glob } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import * as NodeFileSystem from '@effect/platform-node-shared/NodeFileSystem';
import * as NodePath from '@effect/platform-node-shared/NodePath';
import * as NodeTerminal from '@effect/platform-node-shared/NodeTerminal';
import { it } from '@effect/vitest';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getOwnerReleaseWorkerName } from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemGatewayRpc } from '@zerospin/core/systemApi/ISystemGatewayRpc';
import { getApi } from '@zerospin/core/utils/getApi/getApi';
import type { IAnyError } from '@zerospin/error';
import { Deferred, Effect, FileSystem, Layer, Schema } from 'effect';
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
      console.debug('restart-original-reservations-source');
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

const open = (activeProject: Effect.Success<typeof prepareProject>) =>
  Effect.gen(function* () {
    const stopped = yield* Deferred.make<void, IAnyError>();
    const workspace = yield* openDevelopmentWorkspace(
      activeProject,
      { clean: false },
      stopped,
    );
    workspace.environment.WRANGLER_LOG = 'error';
    const url = yield* openDevelopmentWorker(activeProject, workspace, stopped);
    const api = yield* getApi<ISystemGatewayRpc>(url)(gateway =>
      gateway.getSystemApi({ zerospinSecretKey: 'sk_dev' }),
    );
    return {
      api,
      url,
      persistPath: workspace.persistPath,
      configPaths: workspace.configPaths,
    };
  });
const start = (activeProject: Effect.Success<typeof prepareProject>) =>
  Effect.gen(function* () {
    const { api, url, persistPath, configPaths } = yield* open(activeProject);
    yield* initializeDevelopmentSystem(url);
    const { acceptedOwnerReleases } = yield* api.preflightDeployment({
      systemSpec: activeProject.systemSpec,
    });
    const registrations = yield* api.getRepoRegistrations({
      repoType: 'ServiceVersionRepo',
    });
    const fs = yield* FileSystem.FileSystem;
    const ownerName = getOwnerReleaseWorkerName(
      basename(configPaths[0]!, '.json'),
      {
        serviceName: 'reservations',
        serviceVersion: 1,
      },
    );
    const ownerConfig = yield* fs.readFileString(
      join(dirname(configPaths[0]!), ownerName + '.json'),
    );
    const { main } = Schema.decodeUnknownSync(
      Schema.fromJsonString(Schema.Struct({ main: Schema.String })),
    )(ownerConfig);
    const bundle = yield* fs.readFile(main);
    return {
      acceptedOwnerReleases,
      registrations,
      persistPath,
      v1Main: main,
      v1BundleHash: createHash('sha256').update(bundle).digest('hex'),
      v1BundleHasOriginalSource: Buffer.from(bundle).includes(
        'restart-original-reservations-source',
      ),
    };
  }).pipe(Effect.scoped);

const platform = Layer.mergeAll(
  NodeFileSystem.layer,
  NodePath.layer,
  NodeTerminal.layer,
);

it.live(
  'retains the accepted Service Worker pin when adding a release and restarting',
  () =>
    Effect.gen(function* () {
      const project = yield* prepareProject;
      // Close the Workers before each restart to force a cold catalog read.
      const first = yield* start(project);
      expect(first.acceptedOwnerReleases).toHaveLength(1);
      expect(first.registrations).toHaveLength(1);

      expect(first.v1BundleHasOriginalSource).toBe(true);
      const fs = yield* FileSystem.FileSystem;
      const v1Path = join(project.cwd, 'reservations.ts');
      const v1Source = yield* fs.readFileString(v1Path);
      yield* fs.writeFileString(
        v1Path,
        v1Source.replace(
          'restart-original-reservations-source',
          'restart-edited-reservations-source',
        ),
      );
      yield* fs.writeFileString(
        join(project.cwd, 'reservationsV2.ts'),
        `
          import { upgradeService } from '@zerospin/core/service/make/makeService';
          import { reservations } from './reservations';
          export const reservationsV2 = upgradeService({
            branchFrom: reservations, version: 2,
          });
        `,
      );
      yield* fs.writeFileString(
        join(project.cwd, 'system.ts'),
        `
          import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
          import { reservations } from './reservations';
          import { reservationsV2 } from './reservationsV2';
          export const system = makeSystem({
            name: 'restart', aggregates: {},
            services: { reservations: { releases: { 1: reservations, 2: reservationsV2 } } },
          });
        `,
      );
      const { config, ownerReleases } = yield* loadZerospinProject({
        cwd: project.cwd,
        resolveReleaseSources: true,
      });
      const expanded = {
        ...project,
        config,
        ownerReleases,
        systemSpec: makeSystemSpec({ system: config.system }),
      };
      const { v1Main, ...added } = yield* start(expanded);
      const [v1] = first.acceptedOwnerReleases;
      const v2 = added.acceptedOwnerReleases.find(
        pin =>
          'serviceVersion' in pin.release && pin.release.serviceVersion === 2,
      );
      expect(added.persistPath).toBe(first.persistPath);
      expect(added.acceptedOwnerReleases).toHaveLength(2);
      expect(added.acceptedOwnerReleases).toContainEqual(v1);
      expect(added.v1BundleHasOriginalSource).toBe(true);
      expect(added.v1BundleHash).toBe(first.v1BundleHash);
      expect(v2).toMatchObject({
        release: { serviceName: 'reservations', serviceVersion: 2 },
        systemId: v1!.systemId,
        specHash: expanded.systemSpec.hash,
      });
      expect(v2!.versionId).not.toBe(v1!.versionId);
      expect(added.registrations).toHaveLength(2);
      expect(added.registrations).toContainEqual(first.registrations[0]);
      const restarted = yield* start(expanded);
      expect(restarted).toMatchObject(added);

      const hiddenMain = v1Main + '.missing';
      yield* fs.rename(v1Main, hiddenMain);
      try {
        expect(
          yield* Effect.result(open(expanded).pipe(Effect.scoped)),
        ).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'zerospin-dev-owner-bundle-unavailable' },
        });
      } finally {
        yield* fs.rename(hiddenMain, v1Main);
      }
      expect(yield* start(expanded)).toMatchObject(added);
    }).pipe(Effect.scoped, Effect.provide(platform)),
  120_000,
);

it.live(
  'rejects an incompatible retained Service Version Repo without changing its storage',
  () =>
    Effect.gen(function* () {
      const project = yield* prepareProject;
      const first = yield* start(project);
      const files = yield* Effect.promise(() =>
        Array.fromAsync(
          glob('v3/do/*-ServiceVersionRepo/*.sqlite', {
            cwd: first.persistPath,
          }),
        ),
      );
      const retained = files.filter(file => !file.endsWith('/metadata.sqlite'));
      expect(retained).toHaveLength(1);

      // Only the bound Service Worker can inspect this database. Pin discovery
      // still succeeds, then acceptance must stop without changing storage.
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
        const { api } = yield* open(project);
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
    }).pipe(Effect.scoped, Effect.provide(platform)),
  120_000,
);
