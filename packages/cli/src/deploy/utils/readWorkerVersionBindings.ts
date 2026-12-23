import { makeZerospinError, prettyUnknownFailure } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import {
  aggregateAgentBindings,
  serviceAgentBindings,
} from '../../makeWranglerConfig.js';

import type { IWranglerDeploymentWorkspace } from './deploymentTypes.js';
import { runWranglerCommand } from './runWranglerCommand.js';

const WorkerVersionBindingSchema = Schema.Struct({
  type: Schema.String,
  text: Schema.optionalKey(Schema.String),
  name: Schema.String,
  service: Schema.optionalKey(Schema.String),
  environment: Schema.optionalKey(Schema.String),
  entrypoint: Schema.optionalKey(Schema.String),
  class_name: Schema.optionalKey(Schema.String),
  namespace_id: Schema.optionalKey(Schema.String),
  script_name: Schema.optionalKey(Schema.String),
});

export type IWorkerVersionBinding = typeof WorkerVersionBindingSchema.Type;

const WorkerVersionSchema = Schema.Struct({
  id: Schema.String,
  annotations: Schema.optionalKey(
    Schema.NullOr(Schema.Record(Schema.String, Schema.String)),
  ),
  resources: Schema.Struct({
    bindings: Schema.Array(WorkerVersionBindingSchema),
  }),
});

export const readWorkerVersion = makeFn('readWorkerVersion')(function* (
  workspace: IWranglerDeploymentWorkspace,
  versionId: string,
) {
  const { stdout } = yield* runWranglerCommand(workspace, [
    'versions',
    'view',
    versionId,
    '--json',
  ]);
  return yield* Effect.try({
    try: () => {
      const version = Schema.decodeUnknownSync(WorkerVersionSchema)(
        JSON.parse(stdout),
      );
      if (version.id !== versionId) {
        throw new Error(
          `Wrangler returned version ${version.id} for ${versionId}.`,
        );
      }
      return version;
    },
    catch: cause =>
      makeZerospinError({
        code: 'zerospin-wrangler-version-bindings-invalid',
        message: `Could not read Worker bindings for version ${versionId}.`,
        cause: prettyUnknownFailure(cause),
      }),
  });
});

const agentNamespaces = [...aggregateAgentBindings, ...serviceAgentBindings];

export const readWorkerVersionBindings = makeFn('readWorkerVersionBindings')(
  function* (workspace: IWranglerDeploymentWorkspace, versionId: string) {
    const {
      resources: { bindings },
    } = yield* readWorkerVersion(workspace, versionId);
    // Inspect every Agent namespace, including installations absent from the
    // next declaration. Dropping a binding could strand their durable work.
    for (const binding of bindings) {
      if (binding.type !== 'durable_object_namespace') continue;
      if (
        !/^(AGGREGATE|SERVICE)_AGENT_/.test(binding.name) &&
        !/^(Aggregate|Service)Agent/.test(binding.class_name ?? '')
      ) {
        continue;
      }
      const [name, suffix, ...extra] = binding.name.split('__');
      if (
        !binding.namespace_id ||
        extra.length > 0 ||
        (suffix !== undefined && !/^[A-F0-9]{64}$/.test(suffix)) ||
        !agentNamespaces.some(
          expected =>
            expected.name === name &&
            expected.class_name === binding.class_name,
        )
      ) {
        return yield* makeZerospinError({
          code: 'zerospin-agent-worker-namespace-unverified',
          message: `Worker version ${versionId} cannot retain Agent namespace ${binding.name} (${binding.class_name ?? 'missing class'}).`,
        });
      }
    }
    return bindings;
  },
);

export function readSystemWorkerStorageLayoutBinding(
  bindings: readonly IWorkerVersionBinding[],
) {
  return bindings.find(
    binding =>
      binding.type === 'plain_text' &&
      binding.name === 'ZEROSPIN_STORAGE_LAYOUT',
  )?.text;
}
