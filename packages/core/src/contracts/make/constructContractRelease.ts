import {
  makeZerospinError,
  type IAnyError,
  type IFrameworkError,
  type IScopedError,
} from '@zerospin/error';
import {
  captureDescriptor,
  isAttributeDescriptor,
  makeShapeCodecs,
  runSynchronousExit,
  type IPrimitiveDescriptor,
  type IShape,
} from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import * as Struct from 'effect/Struct';
import { mapValues } from 'es-toolkit';

import { assertSameCoreInstance } from '../../assertSameCoreInstance.ts';
import { patchRecord } from '../../declaration/patchRecord.ts';
import { VersionSchema } from '../../declaration/VersionSchema.ts';
import { isIdentityField } from '../../identity/makeIdentity.ts';
import { Model, ModelIdentitySchema } from '../../models/defineModel.ts';
import { isModel } from '../../models/make/makeModel.ts';
import { isPrivateSubscriptionCommandName } from '../../models/selectionInput.ts';
import { isSoleAsyncSuspension } from '../../sessionExecution/isSoleAsyncSuspension.ts';
import { agentContractPayload } from '../agentContract.ts';
import { AggregateContractRelease } from '../AggregateContractRelease.ts';
import {
  AgentAggregateSubmissionSchema,
  AgentServiceSubmissionSchema,
  DecodedAggregateCommandSchema,
  DecodedServiceCommandSchema,
  EncodedAggregateSessionSubmissionSchema,
  ServiceSessionSubmissionSchema,
} from '../CommandSchema.ts';
import {
  makeContinuationCodec,
  type IContinuationSource,
} from '../continuation.ts';
import { adaptPayload } from '../decodeAndAdaptPayload/adaptPayload/adaptPayload.ts';
import { defineAggregateContract } from '../defineAggregateContract.ts';
import { isAggregateExternalContractDefinition } from '../defineAggregateExternalContract.ts';
import { defineServiceContract } from '../defineServiceContract.ts';
import { isServiceExternalContractDefinition } from '../defineServiceExternalContract.ts';
import {
  isAggregateContractDefinition,
  isServiceContractDefinition,
  type IContractDefinition,
} from '../definition.ts';
import { evaluateContract } from '../evaluateContract.ts';
import type { IExternalContractDefinition } from '../externalContract.ts';
import { FailuresSchema, getFailuresCodec } from '../failures.ts';
import {
  isOperationDefinition,
  type IOperationDefinitions,
} from '../operationDefinition.ts';
import {
  deriveOperationsSchema,
  getOperationLeaves,
} from '../operationSchema.ts';
import {
  captureReadProjections,
  ReadProjectionSchema,
  type IReadProjection,
  type IReadProjections,
} from '../readProjection.ts';
import { resolveContractVersion } from '../resolveContractVersion.ts';
import { ServiceContractRelease } from '../ServiceContractRelease.ts';
import {
  usesPrivateSubscriptionEnvelope,
  isSubscriptionCommand,
  subscriptionInvocationError,
} from '../subscriptionCommand.ts';
import type {
  IAggregateContractRelease,
  IContractEvaluationRequest,
  IContractInput,
  IContractProgram,
  IContractRelease,
  IKnownCommand,
  IPreparedInvocation,
  IServiceContractRelease,
} from '../types.ts';

export type IPayloadFieldDescriptor = IPrimitiveDescriptor & {
  references?: never;
  primaryKey?: false;
};

const upgradeEdges = new WeakMap<
  object,
  {
    parent: IContractRelease;
    up?: (props: { payload: unknown }) => Effect.Effect<unknown, IAnyError>;
    down?: (props: { payload: unknown }) => Effect.Effect<unknown, IAnyError>;
  }
>();
const nextVersions = new WeakMap<object, IContractRelease>();
const finalizedContracts = new WeakSet<object>();

/** System composition closes the complete runtime codec lineage against extension. */
export function finalizeContractLineage(contract: IContractRelease): void {
  const pending = [contract];
  const visited = new Set<IContractRelease>();
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined || visited.has(current)) continue;
    visited.add(current);
    finalizedContracts.add(current);
    if (current.previous !== undefined) pending.push(current.previous);
    if (current.next !== undefined) pending.push(current.next);
  }
}

export function isContractFinalized(contract: IContractRelease): boolean {
  return finalizedContracts.has(contract);
}
const completedAggregateContracts = new WeakSet<object>();
const completedServiceContracts = new WeakSet<object>();

export function isAggregateContract(
  value: unknown,
): value is IAggregateContractRelease {
  return (
    value instanceof AggregateContractRelease &&
    completedAggregateContracts.has(value)
  );
}
export function isServiceContract(
  value: unknown,
): value is IServiceContractRelease {
  return (
    value instanceof ServiceContractRelease &&
    completedServiceContracts.has(value)
  );
}
export function isContract(value: unknown): value is IContractRelease {
  return isAggregateContract(value) || isServiceContract(value);
}
// Owner execution and replay run both ordinary and Agent-only programs.
export function isNonExternalContract<CONTRACT extends IContractRelease>(
  value: CONTRACT,
): value is CONTRACT & { readonly external?: undefined } {
  return value.external === undefined;
}
export function isOrdinaryContract<CONTRACT extends IContractRelease>(
  value: CONTRACT,
): value is CONTRACT & {
  readonly external?: never;
  readonly agentResource?: never;
  readonly continues?: never;
} {
  return (
    isNonExternalContract(value) &&
    !isPrivateSubscriptionCommandName(value.commandName) &&
    value.agentResource === undefined &&
    value.continues === undefined
  );
}

export function hasSharedProgram(contract: IContractRelease): boolean {
  const callbacks = contractCallbacks.get(contract);
  return callbacks !== undefined && callbacks.program !== emptyCallback;
}

export function isExternalContract<C extends IContractRelease>(
  value: C,
): value is C & { readonly external: IExternalContractDefinition } {
  return value.external !== undefined;
}

export const PayloadFieldDescriptorSchema = Schema.declare(
  (input: unknown): input is IPayloadFieldDescriptor =>
    isAttributeDescriptor(input) &&
    input.references === undefined &&
    input.primaryKey !== true,
  { expected: 'Invalid attribute descriptor' },
);
const PayloadAdapterSchema = Schema.declare(
  (
    input: unknown,
  ): input is (props: {
    payload: unknown;
  }) => Effect.Effect<unknown, IAnyError> => typeof input === 'function',
);
const ContractProgramSchema = Schema.declare(
  (input: unknown): input is IContractProgram => typeof input === 'function',
);
const GuardSchema = Schema.declare(
  (
    input: unknown,
  ): input is (
    props: IContractInput,
  ) => Effect.Effect<
    void,
    IFrameworkError | Extract<IScopedError, { scope: 'contract' }>,
    unknown
  > => typeof input === 'function',
);
const CodecSchema = Schema.declare(
  (input: unknown): input is Schema.Codec<unknown, unknown> =>
    Schema.isSchema(input),
);
const OperationsSchema = Schema.Record(
  Schema.String,
  Schema.declare(isOperationDefinition),
);
type IEvaluationProgram = Parameters<
  typeof evaluateContract
>[0]['callbacks']['program'];
const emptyCallback = () => Effect.void;
const contractCallbacks = new WeakMap<
  object,
  { guard: typeof GuardSchema.Type; program: IEvaluationProgram }
>();
export const MakeReleasePropsSchema = Schema.Struct({
  guard: Schema.optionalKey(GuardSchema),
  failures: Schema.optionalKey(FailuresSchema),
  models: Schema.optionalKey(Schema.Unknown),
  operations: Schema.optionalKey(OperationsSchema),
  payload: Schema.Record(Schema.String, PayloadFieldDescriptorSchema),
  version: VersionSchema,
  result: Schema.optionalKey(CodecSchema),
  program: Schema.optionalKey(ContractProgramSchema),
});

function checkModels(props: unknown) {
  if (
    typeof props !== 'object' ||
    props === null ||
    !('models' in props) ||
    typeof props.models !== 'object' ||
    props.models === null
  ) {
    return;
  }
  mapValues(props.models, (value, name) => {
    if (value === null) return;
    if (typeof value === 'object' && value !== null && 'model' in value) {
      assertSameCoreInstance({
        value: Reflect.get(value, 'model'),
        expected: Model,
        kind: 'Model',
      });
    }
    const projection = captureReadProjections({ [name]: value })[name];
    if (projection !== undefined) {
      assertSameCoreInstance({
        value: projection.model,
        expected: Model,
        kind: 'Model',
      });
    }
  });
}
function captureModels(models: unknown) {
  return captureReadProjections(models === undefined ? {} : models);
}
function validateOperationScope(
  operations: IOperationDefinitions,
  aggregate: boolean,
) {
  for (const leaf of getOperationLeaves(operations)) {
    if (leaf.operationName !== 'external') continue;
    if (leaf.family !== (aggregate ? 'aggregate' : 'service')) {
      throw new Error(
        'External operations must belong to the emitting contract family',
      );
    }
  }
}
const SessionSubmissionSchema = Schema.Struct({
  ...EncodedAggregateSessionSubmissionSchema.fields,
  payload: Schema.Unknown,
});

const evaluationCommandSchema = Schema.Union([
  DecodedAggregateCommandSchema,
  DecodedServiceCommandSchema,
  SessionSubmissionSchema,
  ServiceSessionSubmissionSchema,
  Schema.Struct({
    ...AgentAggregateSubmissionSchema.fields,
    payload: Schema.Unknown,
    id: Schema.optionalKey(Schema.Never),
    pushIndex: Schema.optionalKey(Schema.Never),
  }),
  Schema.Struct({
    ...AgentServiceSubmissionSchema.fields,
    payload: Schema.Unknown,
    id: Schema.optionalKey(Schema.Never),
    pushIndex: Schema.optionalKey(Schema.Never),
  }),
]);
function invocationError(
  contract: IContractRelease,
  command: IContractEvaluationRequest['command'],
) {
  const invalidSubscription = subscriptionInvocationError(contract, command);
  if (
    invalidSubscription !== undefined ||
    usesPrivateSubscriptionEnvelope(command)
  ) {
    return invalidSubscription;
  }
  if (
    ('origin' in command && command.origin === 'continuation') !==
      (contract.continues !== undefined) ||
    ('origin' in command &&
      command.origin === 'continuation' &&
      contract.continues !== undefined &&
      !('declaration' in command) !== 'response' in contract.continues)
  ) {
    return makeZerospinError('command-continuation-unregistered');
  }
  if (contract.agentResource === undefined) return;
  if (
    'agentName' in command &&
    !('claims' in command) &&
    (!('origin' in command) || command.origin === 'scheduled')
  ) {
    return;
  }
  return makeZerospinError({
    code: 'agent-contract-invocation-invalid',
    message: `Contract ${contract.commandName} requires a claims-free Agent command`,
  });
}

function makeKnownCommandSchema(contract: IContractRelease) {
  return Schema.declare<IKnownCommand>((value): value is IKnownCommand => {
    if (usesPrivateSubscriptionEnvelope(value)) {
      return (
        isSubscriptionCommand(value) &&
        invocationError(contract, value) === undefined &&
        isAggregateContract(contract) === 'aggregateId' in value
      );
    }
    if (!Schema.is(evaluationCommandSchema)(value)) return false;
    if (value.commandName !== contract.commandName) return false;
    if (invocationError(contract, value)) return false;
    let source: IContractRelease | undefined = contract;
    while (source !== undefined && source.version !== value.contractVersion) {
      source = source.previous;
    }
    if (
      source === undefined ||
      !Schema.is(
        Schema.toType(
          source.continuationCodec ??
            makeShapeCodecs(source.payload).portableCompleteCodec,
        ),
      )(value.payload)
    ) {
      return false;
    }
    if (isAggregateContract(contract) !== 'aggregateId' in value) return false;
    return source.external === undefined;
  });
}
function attachLineage(instance: object) {
  Object.defineProperties(instance, {
    previous: { get: () => upgradeEdges.get(instance)?.parent },
    next: { get: () => nextVersions.get(instance) },
    up: { get: () => upgradeEdges.get(instance)?.up },
    down: { get: () => upgradeEdges.get(instance)?.down },
  });
}

export function constructContractRelease(
  definition: IContractDefinition,
  input: unknown,
) {
  if (
    !isAggregateContractDefinition(definition) &&
    !isServiceContractDefinition(definition)
  ) {
    throw new Error('A completed concrete contract definition is required');
  }
  checkModels(input);
  const props = Schema.decodeUnknownSync(MakeReleasePropsSchema, {
    onExcessProperty: 'error',
  })(input);
  return finishContractDefinition(definition, props);
}

const MakeAgentContractPropsSchema = Schema.Struct({
  ...Struct.omit(MakeReleasePropsSchema.fields, ['payload']),
  resource: ModelIdentitySchema,
});

export function constructAgentContractRelease(
  definition: IContractDefinition,
  input: unknown,
) {
  checkModels(input);
  const { resource, ...props } = Schema.decodeUnknownSync(
    MakeAgentContractPropsSchema,
    {
      onExcessProperty: 'error',
    },
  )(input);
  return finishContractDefinition(definition, {
    ...props,
    payload: agentContractPayload(resource),
    agentResource: Object.freeze(resource),
  });
}

function finishContractDefinition(
  definition: IContractDefinition,
  props: typeof MakeReleasePropsSchema.Type & {
    agentResource?: IContractRelease['agentResource'];
  },
  external?: IExternalContractDefinition,
  continuation?: Readonly<{
    source: IContinuationSource;
    program: IEvaluationProgram;
  }>,
) {
  const aggregate = isAggregateContractDefinition(definition);
  const commandName = Schema.decodeUnknownSync(Schema.NonEmptyString)(
    definition.name,
  );
  const {
    agentResource,
    payload: inputPayload,
    models: inputModels,
    operations: inputOperations,
    failures: inputFailures,
    version,
    result,
    guard,
    program,
  } = props;

  const payload = mapValues(inputPayload, field =>
    isIdentityField(field) ? field : captureDescriptor(field),
  );
  const models = captureModels(inputModels);
  const operations = { ...inputOperations };
  const operationsSchema = deriveOperationsSchema(operations);
  validateOperationScope(operations, aggregate);
  const failures = { ...inputFailures };
  getFailuresCodec(failures);
  const fields = {
    commandName,
    version,
    payload,
    failures,
    models,
    operations,
    operationsSchema,
    ...(result === undefined ? {} : { result }),
    ...(external === undefined
      ? {}
      : { external: Object.freeze({ ...external }) }),
    ...(continuation === undefined
      ? {}
      : {
          continues: continuation.source,
          continuationCodec: makeContinuationCodec(continuation.source),
        }),
  };
  const callbacks = {
    guard: guard ?? emptyCallback,
    program: continuation?.program ?? program ?? emptyCallback,
  };
  const instance = aggregate
    ? new AggregateContractRelease()
    : new ServiceContractRelease();
  Object.defineProperty(instance, 'agentResource', {
    value: agentResource,
    enumerable: agentResource !== undefined,
  });
  attachLineage(instance);
  (aggregate ? completedAggregateContracts : completedServiceContracts).add(
    instance,
  );
  const contract = readConstructedContract<IContractRelease>(instance);
  const evaluate = aggregate
    ? aggregateEvaluator(contract, callbacks)
    : serviceEvaluator(contract, callbacks);
  Object.assign(instance, {
    ...fields,
    evaluate,
    knownCommandSchema: makeKnownCommandSchema(contract),
  });
  contractCallbacks.set(contract, callbacks);
  (aggregate ? completedAggregateContracts : completedServiceContracts).add(
    contract,
  );
  return contract;
}

export type IPatchedModels<
  M extends IReadProjections,
  P extends Readonly<Record<string, IReadProjection | null>>,
> = [P] extends [never]
  ? M
  : Omit<M, keyof P> & {
      readonly [K in keyof P as P[K] extends null ? never : K]: Exclude<
        P[K],
        null
      >;
    };

export type IPatchedPayload<
  PAYLOAD extends IShape,
  PATCH extends Record<string, IPayloadFieldDescriptor | null>,
> = [PATCH] extends [never]
  ? PAYLOAD
  : {
      readonly [K in keyof PAYLOAD | keyof PATCH as K extends keyof PATCH
        ? PATCH[K] extends null
          ? never
          : K
        : K]: K extends keyof PATCH
        ? Exclude<PATCH[K], null>
        : K extends keyof PAYLOAD
          ? PAYLOAD[K]
          : never;
    };

const UpgradeReleasePropsSchema = Schema.Struct({
  ...MakeReleasePropsSchema.fields,
  operations: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.NullOr(Schema.declare(isOperationDefinition)),
    ),
  ),
  failures: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  models: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.NullOr(ReadProjectionSchema)),
  ),
  payload: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.NullOr(PayloadFieldDescriptorSchema)),
  ),
  up: Schema.optionalKey(PayloadAdapterSchema),
  down: Schema.optionalKey(PayloadAdapterSchema),
});

const UpgradeAgentContractPropsSchema = Schema.Struct(
  Struct.omit(UpgradeReleasePropsSchema.fields, ['payload', 'up', 'down']),
);

function identityPayload(props: { payload: unknown }) {
  const { payload } = props;
  return Effect.succeed(payload);
}

export function constructUpgradedAgentContractRelease(
  contract: IContractRelease,
  input: unknown,
) {
  if (contract.agentResource === undefined) {
    throw new Error('An Agent-only command requires a new contract name');
  }
  checkModels(input);
  const props = Schema.decodeUnknownSync(UpgradeAgentContractPropsSchema, {
    onExcessProperty: 'error',
  })(input);
  // Replay starts at the numerically newer version and follows previous.
  if (props.version <= contract.version) {
    throw new Error(
      `Upgrading Agent-only contract ${contract.commandName} requires a higher version`,
    );
  }
  return upgradeContract(contract, {
    ...props,
    up: identityPayload,
    down: identityPayload,
  });
}

export function constructUpgradedContractRelease(
  contract: IContractRelease,
  input: unknown,
): IContractRelease {
  if (
    contract.agentResource !== undefined ||
    contract.continues !== undefined
  ) {
    throw new Error('An ordinary command requires a new contract name');
  }
  checkModels(input);
  const props = Schema.decodeUnknownSync(UpgradeReleasePropsSchema, {
    onExcessProperty: 'error',
  })(input);
  return upgradeContract(contract, props);
}

function upgradeContract(
  contract: IContractRelease,
  props: typeof UpgradeReleasePropsSchema.Type,
) {
  Schema.decodeUnknownSync(Schema.declare(isContract))(contract);
  if (finalizedContracts.has(contract)) {
    throw new Error(
      `Contract "${contract.commandName}@${contract.version}" belongs to a finalized System`,
    );
  }
  if (contract.external !== undefined) {
    throw new Error('External contract versions cannot be upgraded');
  }
  const { up, down, ...contractProps } = props;
  const {
    payload: payloadPatch,
    models: modelPatch,
    version,
    operations: operationPatch,
    failures,
    guard,
    program,
  } = contractProps;
  const payload = { ...contract.payload };
  mapValues(payloadPatch ?? {}, (descriptor, key) => {
    if (descriptor === null) {
      if (!Object.hasOwn(payload, key)) {
        throw new Error(
          `Cannot remove unknown payload field "${key}" from ${contract.commandName}`,
        );
      }
      delete payload[key];
    } else {
      payload[key] = descriptor;
    }
  });
  const models = { ...contract.models };
  mapValues(modelPatch ?? {}, (model, key) => {
    if (model === null) {
      if (!Object.hasOwn(models, key)) {
        throw new Error(
          `Cannot remove unknown model "${key}" from ${contract.commandName}`,
        );
      }
      delete models[key];
    } else {
      models[key] = model;
    }
  });
  let ancestor: IContractRelease | undefined = contract;
  while (ancestor !== undefined) {
    if (ancestor.version === version) {
      throw new Error(`Duplicate contract version "${version}"`);
    }
    ancestor = ancestor.previous;
  }
  if (nextVersions.has(contract)) {
    throw new Error(
      `Contract "${contract.commandName}@${contract.version}" already has a next version`,
    );
  }
  const previousCallbacks = contractCallbacks.get(contract);
  if (previousCallbacks === undefined) {
    throw new Error('Missing canonical contract callbacks');
  }
  const operations = patchRecord(contract.operations, operationPatch);
  const nextFailures = Schema.decodeUnknownSync(FailuresSchema)(
    patchRecord<unknown>(contract.failures, failures),
  );
  const next = finishContractDefinition(
    isAggregateContract(contract)
      ? defineAggregateContract(contract.commandName)
      : defineServiceContract(contract.commandName),
    {
      ...(contract.result === undefined ? {} : { result: contract.result }),
      ...contractProps,
      agentResource: contract.agentResource,
      models,
      payload: Schema.decodeUnknownSync(MakeReleasePropsSchema.fields.payload)(
        payload,
      ),
      operations,
      failures: nextFailures,
      guard: guard ?? previousCallbacks.guard,
      program: program ?? previousCallbacks.program,
    },
  );
  upgradeEdges.set(next, {
    parent: contract,
    up: up ?? identityPayload,
    ...(down === undefined ? {} : { down }),
  });
  nextVersions.set(contract, next);
  return next;
}

/** Preserve inferred callbacks and lineage after strict canonical construction. */
function readConstructedContract<C>(value: unknown): C {
  return Schema.decodeUnknownSync(
    Schema.declare<C>((input): input is C => isContract(input)),
  )(value);
}
export function constructContinuation(input: unknown) {
  const { definition, continues, program, ...props } = Schema.decodeUnknownSync(
    Schema.Struct({
      definition: Schema.declare(
        (value): value is IContractDefinition =>
          isAggregateContractDefinition(value) ||
          isServiceContractDefinition(value),
      ),
      continues: Schema.declare(
        (value): value is IContinuationSource =>
          (isContract(value) && isOrdinaryContract(value)) ||
          isAggregateExternalContractDefinition(value) ||
          isServiceExternalContractDefinition(value),
      ),
      version: VersionSchema,
      models: Schema.Unknown,
      operations: OperationsSchema,
      failures: Schema.optionalKey(FailuresSchema),
      program: ContractProgramSchema,
    }),
    { onExcessProperty: 'error' },
  )(input);
  checkModels(input);
  if (
    'response' in continues &&
    isAggregateContractDefinition(definition) !==
      isAggregateExternalContractDefinition(continues)
  ) {
    throw new Error('External continuations must belong to the request family');
  }
  assertLocalOperations(props.operations);
  const contract = finishContractDefinition(
    definition,
    { ...props, payload: {} },
    undefined,
    {
      source: continues,
      program: (input, commandId) => {
        if (commandId === undefined) {
          return Effect.fail(
            makeZerospinError('command-continuation-unregistered'),
          );
        }
        const continuationInput = {
          commandId,
          db: input.db,
          failures: input.failures,
          operations: input.operations,
          ...(input.aggregateId === undefined
            ? {}
            : { aggregateId: input.aggregateId }),
          payload: input.payload.payload,
          outcome: input.payload.outcome,
        };
        return program(continuationInput);
      },
    },
  );
  Object.freeze(contract.operations);
  return Object.freeze(contract);
}

function assertLocalOperations(operations: IOperationDefinitions) {
  for (const operation of getOperationLeaves(operations)) {
    if (
      !('model' in operation) ||
      !isModel(operation.model) ||
      operation.model.operations[operation.operationName] !== operation
    ) {
      throw new Error('Continuations can record only local model operations');
    }
  }
}

export function constructExternalContract(
  definition: IExternalContractDefinition['definition'],
  implementation: Pick<
    IExternalContractDefinition,
    'serviceApis' | 'request' | 'continuation'
  >,
) {
  const aggregate = isAggregateExternalContractDefinition(definition);
  Schema.decodeUnknownSync(
    Schema.Struct({
      serviceApis: Schema.optionalKey(
        Schema.Record(
          Schema.NonEmptyString,
          Schema.Struct({
            release: Schema.declare(
              (value: unknown) =>
                typeof value === 'object' && value !== null && 'api' in value,
            ),
            methods: Schema.NonEmptyArray(Schema.NonEmptyString),
          }),
        ),
      ),
      request: Schema.declare((value: unknown) => typeof value === 'function'),
      continuation: Schema.optionalKey(
        Schema.declare(
          (value: unknown): value is IContractRelease =>
            isContract(value) &&
            aggregate === isAggregateContract(value) &&
            value.continues === definition,
          { expected: 'A continuation of the exact external definition' },
        ),
      ),
    }),
    { onExcessProperty: 'error' },
  )(implementation);
  const { commandName, version, payload, response } = definition;
  return finishContractDefinition(
    aggregate
      ? defineAggregateContract(commandName)
      : defineServiceContract(commandName),
    { models: {}, operations: {}, failures: {}, version, payload },
    { definition, response, ...implementation },
  );
}

/** Validate decoded arguments without transport version adaptation or response decoding. */
function validateEvaluationArguments(
  contract: IContractRelease,
  input: IContractEvaluationRequest,
) {
  return Effect.gen(function* () {
    const { command } = input;
    if (
      !(usesPrivateSubscriptionEnvelope(command)
        ? isSubscriptionCommand(command)
        : Schema.is(evaluationCommandSchema)(command))
    ) {
      return yield* makeZerospinError('validate-command-payload-failed');
    }
    if (command.commandName !== contract.commandName) {
      return yield* makeZerospinError('contract-command-name-mismatch');
    }
    const invalid = invocationError(contract, command);
    if (invalid !== undefined) return yield* invalid;
    const source = resolveContractVersion(contract, command.contractVersion);
    if (source === undefined) {
      return yield* makeZerospinError('contract-payload-version-unsupported');
    }
    const adapter = source.version > contract.version ? source : contract;
    if (contract.external !== undefined) {
      return yield* makeZerospinError('external-contract-kind-mismatch');
    }
    const payload = usesPrivateSubscriptionEnvelope(command)
      ? command.payload
      : yield* adaptPayload(adapter, {
          fromVersion: source.version,
          toVersion: contract.version,
          payload: command.payload,
        });
    return { payload, db: input.db };
  });
}
/** Direct evaluation has no enclosing command transaction to enforce synchronous completion. */
function evaluateDirectContract(props: Parameters<typeof evaluateContract>[0]) {
  return Effect.gen(function* () {
    const context =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof evaluateContract>>
      >();
    const exit = runSynchronousExit(
      evaluateContract(props),
      Effect.runSyncExitWith(context),
    );
    if (Exit.isSuccess(exit)) return exit.value;
    if (isSoleAsyncSuspension(exit.cause)) {
      return yield* makeZerospinError('program-must-be-synchronous');
    }
    return yield* Effect.failCause(exit.cause);
  });
}
function aggregateEvaluator(
  contract: IContractRelease,
  callbacks: Parameters<typeof evaluateContract>[0]['callbacks'],
) {
  return (input: IContractEvaluationRequest) =>
    Effect.gen(function* () {
      if (
        !('aggregateId' in input.command) ||
        typeof input.command.aggregateId !== 'string' ||
        input.command.aggregateId.length === 0
      ) {
        return yield* makeZerospinError('contract-aggregate-id-required');
      }
      const arguments_ = yield* validateEvaluationArguments(contract, input);
      return yield* evaluateDirectContract({
        contract,
        callbacks,
        commandId:
          'origin' in input.command && input.command.origin === 'continuation'
            ? input.command.id
            : undefined,
        input: {
          payload: arguments_.payload,
          db: arguments_.db,
          aggregateId: input.command.aggregateId,
        },
      });
    });
}
function serviceEvaluator(
  contract: IContractRelease,
  callbacks: Parameters<typeof evaluateContract>[0]['callbacks'],
) {
  return (input: IContractEvaluationRequest) =>
    Effect.gen(function* () {
      if ('aggregateId' in input.command) {
        return yield* makeZerospinError(
          'contract-service-aggregate-id-forbidden',
        );
      }
      const arguments_ = yield* validateEvaluationArguments(contract, input);
      return yield* evaluateDirectContract({
        contract,
        callbacks,
        commandId:
          'origin' in input.command && input.command.origin === 'continuation'
            ? input.command.id
            : undefined,
        input: {
          payload: arguments_.payload,
          db: arguments_.db,
        },
      });
    });
}

/** Evaluate a framework-prepared invocation without repeating version adapters. */
export function evaluatePreparedContract(
  invocation: IPreparedInvocation,
  db: IContractInput['db'],
) {
  const { contract, command } = invocation;
  const invalid = invocationError(contract, command);
  if (invalid !== undefined) return Effect.fail(invalid);
  const callbacks = contractCallbacks.get(contract);
  if (callbacks === undefined) {
    return Effect.fail(makeZerospinError('contract-family-mismatch'));
  }
  // Private version-1 input is complete on the checked command. Keep the
  // source binding coupled to it on the prepared execution path.
  const subscription = usesPrivateSubscriptionEnvelope(command);
  // Preparation retains the command by reference. Check the private envelope
  // again before recording operations from the current payload.
  if (
    subscription &&
    (!isSubscriptionCommand(command) ||
      isAggregateContract(contract) !== 'aggregateId' in command)
  ) {
    return Effect.fail(makeZerospinError('validate-command-payload-failed'));
  }
  const aggregateId = subscription
    ? 'aggregateId' in command
      ? command.aggregateId
      : undefined
    : invocation.aggregateId;
  return evaluateContract({
    contract,
    callbacks,
    commandId:
      'origin' in command && command.origin === 'continuation'
        ? command.id
        : undefined,
    input: {
      payload: subscription ? command.payload : invocation.payload,
      ...(aggregateId === undefined ? {} : { aggregateId }),
      db,
    },
  });
}
