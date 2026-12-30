import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const shopping = join(repo, 'examples/shopping');
const vite = join(shopping, 'node_modules/vite/bin/vite.js');
const tsc = join(repo, 'node_modules/.bin/tsc');
const actor = './zerospin/aggregates/user/actors/userActorV1';

function installPackedPackages(
  directory,
  packages = ['@zerospin/sdk', '@zerospin/browser'],
) {
  function linkExternal(name, source, modules) {
    const installed = join(modules, name);
    const dependency = [source, repo]
      .map(path => join(path, 'node_modules', name))
      .find(existsSync);
    if (!dependency || existsSync(installed)) return;
    mkdirSync(dirname(installed), { recursive: true });
    symlinkSync(realpathSync(dependency), installed, 'dir');
  }

  const modules = join(directory, 'node_modules');
  function install(name) {
    const installed = join(modules, name);
    if (existsSync(join(installed, 'package.json'))) return;
    const source = join(repo, 'packages', name.slice('@zerospin/'.length));
    const { filename } = JSON.parse(
      execFileSync(
        'pnpm',
        ['pack', '--json', '--pack-destination', directory],
        {
          cwd: source,
          encoding: 'utf8',
        },
      ),
    );
    mkdirSync(installed, { recursive: true });
    execFileSync('tar', [
      '-xf',
      filename,
      '-C',
      installed,
      '--strip-components=1',
    ]);
    const { dependencies, peerDependencies } = JSON.parse(
      readFileSync(join(installed, 'package.json'), 'utf8'),
    );
    for (const dependency of Object.keys({
      ...dependencies,
      ...peerDependencies,
    })) {
      if (dependency.startsWith('@zerospin/')) install(dependency);
      else linkExternal(dependency, source, join(installed, 'node_modules'));
    }
  }
  for (const name of packages) install(name);
  for (const name of [
    'effect',
    'drizzle-orm',
    '@clerk/backend',
    '@types/node',
  ]) {
    linkExternal(name, shopping, modules);
  }
}

function run(directory, executable, ...args) {
  const result = spawnSync(executable, args, {
    cwd: directory,
    encoding: 'utf8',
  });
  if (result.error) throw result.error;
  return { status: result.status, output: result.stdout + result.stderr };
}

it('builds shared Shopping declarations but rejects executable Actors with plain Vite', () => {
  using fixture = mkdtempDisposableSync(
    join(tmpdir(), 'zerospin-sdk-consumer-'),
  );
  const { path: cwd } = fixture;
  installPackedPackages(cwd);
  cpSync(join(shopping, 'src/zerospin'), join(cwd, 'zerospin'), {
    recursive: true,
  });
  writeFileSync(join(cwd, 'package.json'), '{"type":"module","private":true}');
  writeFileSync(
    join(cwd, 'index.html'),
    '<main></main><script type="module" src="/component.ts"></script>',
  );
  writeFileSync(
    join(cwd, 'app-actor.ts'),
    `export { userActorV1 } from '${actor}';`,
  );
  const component = join(cwd, 'component.ts');
  writeFileSync(
    component,
    `
    import { cartV1 } from './zerospin/aggregates/user/models/cart/CartV1';
    import { addToCartV1 } from './zerospin/aggregates/user/contracts/addToCartV1';
    import { shopperSessionDefinition } from './zerospin/shopperSessionDefinition';
    const addToCart = shopperSessionDefinition.contracts.addToCart satisfies typeof addToCartV1;
    document.querySelector('main')!.textContent = [cartV1.version, addToCart.commandName].join(':');
  `,
  );
  writeFileSync(
    join(cwd, 'worker-env.d.ts'),
    `
    declare module 'cloudflare:workers' {
      export const env: Record<string, string | undefined>;
    }
  `,
  );
  writeFileSync(
    join(cwd, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        module: 'ESNext',
        moduleResolution: 'Bundler',
        target: 'ES2022',
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        types: ['node'],
      },
      files: ['component.ts', 'worker-env.d.ts'],
    }),
  );
  const sharedBuild = run(cwd, process.execPath, vite, 'build');
  expect(sharedBuild.status, sharedBuild.output).toBe(0);
  const types = run(cwd, tsc);
  expect(types.status, types.output).toBe(0);

  for (const [source, packageName, subpath] of [
    [
      `import { userActorV1 as value } from '${actor}';`,
      '@zerospin/sdk',
      './server',
    ],
    [
      "import { userActorV1 as value } from './app-actor';",
      '@zerospin/sdk',
      './server',
    ],
    [
      "import { makeActor as value } from '@zerospin/core/actor/makeActor';",
      '@zerospin/core',
      './actor/makeActor',
    ],
    [
      "import { makeModel as value } from '@zerospin/sdk/browser';",
      '@zerospin/sdk',
      './browser',
    ],
  ]) {
    writeFileSync(
      component,
      `${source}\ndocument.querySelector('main')!.textContent = String(value);`,
    );
    const failure = run(cwd, process.execPath, vite, 'build');
    expect(failure.status, failure.output).toBe(1);
    expect(failure.output).toContain(packageName);
    expect(failure.output).toContain(subpath);
  }
  const retiredTypes = run(cwd, tsc);
  expect(retiredTypes.status, retiredTypes.output).not.toBe(0);
  expect(retiredTypes.output).toContain(
    "Cannot find module '@zerospin/sdk/browser'",
  );
}, 120_000);

it('builds a shared parent declaration and refuses executable continuations in the browser', () => {
  using fixture = mkdtempDisposableSync(
    join(tmpdir(), 'zerospin-sdk-continuation-'),
  );
  const { path: cwd } = fixture;
  installPackedPackages(cwd, ['@zerospin/sdk']);
  writeFileSync(
    join(cwd, 'index.html'),
    '<main></main><script type="module" src="/component.ts"></script>',
  );
  writeFileSync(
    join(cwd, 'submit.ts'),
    `import { defineServiceContract, makeContract } from '@zerospin/sdk';
    export const submit = makeContract({
      definition: defineServiceContract('submit'),
      version: 1,
      payload: {},
    });`,
  );
  writeFileSync(
    join(cwd, 'finish.ts'),
    `import { defineServiceContract } from '@zerospin/sdk';
    import { makeContinuation } from '@zerospin/sdk/server';
    import { Effect } from 'effect';
    import { submit } from './submit';
    export const finish = makeContinuation({
      definition: defineServiceContract('finish'),
      version: 1,
      continues: submit,
      models: {},
      operations: {},
      program: () => Effect.void,
    });`,
  );
  const component = join(cwd, 'component.ts');
  writeFileSync(
    component,
    "import { submit } from './submit'; document.body.textContent = submit.commandName;",
  );
  const sharedBuild = run(cwd, process.execPath, vite, 'build');
  expect(sharedBuild.status, sharedBuild.output).toBe(0);

  for (const [source, packageName, subpath] of [
    [
      "import { finish as value } from './finish';",
      '@zerospin/sdk',
      './server',
    ],
    [
      "import { makeContinuation as value } from '@zerospin/core/contracts/make/makeContinuation';",
      '@zerospin/core',
      './contracts/make/makeContinuation',
    ],
    [
      "import { constructContinuation as value } from '@zerospin/core/contracts/make/constructContractRelease';",
      '@zerospin/core',
      './contracts/make/constructContractRelease',
    ],
  ]) {
    writeFileSync(
      component,
      `${source}
document.body.textContent = String(value);`,
    );
    const failure = run(cwd, process.execPath, vite, 'build');
    expect(failure.status, failure.output).toBe(1);
    expect(failure.output).toContain(packageName);
    expect(failure.output).toContain(subpath);
  }
}, 120_000);
