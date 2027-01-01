import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as Struct from 'effect/Struct';

import type { IActorAccess } from '../../actor/ActorAccessSchema.ts';
import {
  isAuthenticatedActorCommand,
  resolveActorAdmission,
} from '../../actor/resolveActorAdmission.ts';
import { AdapterRefused } from '../../contracts/AdapterRefused.ts';
import { applyOperationTx } from '../../contracts/applyOperationTx.ts';
import { checkActorWrites } from '../../contracts/checkActorWrites.ts';
import { encodeOperation } from '../../contracts/encodeOperation.ts';
import {
  evaluatePreparedContract,
  isAggregateContract,
  isNonExternalContract,
  isOrdinaryContract,
  isServiceContract,
} from '../../contracts/make/constructContractRelease.ts';
import { makeActorContractReadDb } from '../../contracts/make/makeActorContractReadDb.ts';
import { makeContractReadDb } from '../../contracts/make/makeContractReadDb.ts';
import { prepareAggregateInvocation } from '../../contracts/prepare/prepareAggregateInvocation.ts';
import { prepareServiceInvocation } from '../../contracts/prepare/prepareServiceInvocation.ts';
import { encodeContractResult } from '../../contracts/resultCodec.ts';
import type {
  IAggregateCommand,
  IContractFailure,
  IServiceCommand,
} from '../../contracts/types.ts';
import { validateAggregateCommand } from '../../contracts/validateAggregateCommand.ts';
import { validateServiceCommand } from '../../contracts/validateServiceCommand.ts';
import { executionContracts } from '../../declaration/executionContracts.ts';
import { isTrustedCommandName } from '../../declaration/trustedCommandName.ts';
import { validateContractModels } from '../../declaration/validateActorContracts.ts';
import type { ITx } from '../../drizzle/types.ts';
import { makeSelectedResourceDelta } from '../../models/reads/makeSelectedResourceDelta.ts';
import { readEnrolledSelection } from '../../models/reads/readActorSelection.ts';
import { resolveModels } from '../../models/selectionModels.ts';
import { isSoleAsyncSuspension } from '../../sessionExecution/isSoleAsyncSuspension.ts';
import type { ISystem } from '../../system/types.ts';
import { getByKeyOrThrow } from '../../utils/getByKeyOrThrow.ts';

import type { IHarnessStore } from './executionTypes.ts';
import { prepareHarnessOutput } from './prepareHarnessOutput.ts';
import type { ISystemHarnessCommand } from './types.ts';

/** Resolve an explicit invocation grant and decode the captured Actor claims. */
export const resolveHarnessPrincipal = Effect.fn(
  'systemHarness.resolvePrincipal',
)(function* (props: {
  store: IHarnessStore;
  command: ISystemHarnessCommand;
  framework: boolean;
  system: ISystem;
}) {
  const { store, command, framework, system } = props;
  const forbidden = () =>
    makeZerospinError({
      code: 'system-harness-command-forbidden',
      message: `No ${command.origin} grant for ${command.commandName}@${command.contractVersion}`,
    });
  if (isAuthenticatedActorCommand(command)) {
    const { actor, contract, claimsSchema } = yield* resolveActorAdmission({
      release: store.release,
      command,
    });
    if (command.origin === 'session') {
      const { exposedModels } = actor;
      if (!exposedModels) {
        return yield* makeZerospinError('command-admission-grant-invalid');
      }
      yield* Effect.try({
        try: () =>
          validateContractModels({
            entry: contract,
            models: exposedModels,
            context: command.sessionName,
          }),
        catch: forbidden,
      });
    }
    const claims = yield* Schema.decodeUnknownEffect(claimsSchema)(
      command.claims,
      { onExcessProperty: 'error' },
    ).pipe(
      mapParseError({
        code: 'command-claims-unsupported',
        prefix: 'Invalid harness Actor claims',
      }),
    );
    if (
      command.origin === 'session' &&
      store.kind === 'aggregate' &&
      (!('aggregateId' in claims) || claims.aggregateId !== store.aggregateId)
    ) {
      return yield* makeZerospinError('aggregate-command-scope-mismatch');
    }
    return { actor, claims, contract };
  }

  const contract = yield* getByKeyOrThrow({
    record: executionContracts(store.release),
    key: command.commandName,
    recordKind: 'contracts',
  }).pipe(
    Effect.mapError(() =>
      makeZerospinError('system-harness-contract-unregistered'),
    ),
  );
  if (contract.version !== command.contractVersion) {
    return yield* makeZerospinError('contract-payload-version-unsupported');
  }
  if (command.origin === 'scheduled') {
    const owner =
      store.kind === 'aggregate'
        ? system.aggregates[store.release.name]
        : system.services[store.release.name];
    if (
      !framework ||
      owner?.scheduleDispatcher !== store.release.version ||
      store.release.scheduledContracts?.[command.commandName] !== contract ||
      !store.release.onEvaluatedCommand
    ) {
      return yield* forbidden();
    }
  } else if (command.origin === 'direct' || command.origin === 'operation') {
    const granted =
      Object.hasOwn(store.release.contracts, command.commandName) &&
      store.release.contracts[command.commandName] === contract &&
      isTrustedCommandName(command.commandName) &&
      isOrdinaryContract(contract);
    if (!granted) return yield* forbidden();
  } else if (!framework || contract.continues === undefined) {
    return yield* forbidden();
  }
  return { actor: undefined, claims: undefined, contract };
});

type IHarnessPrincipal = Effect.Success<
  ReturnType<typeof resolveHarnessPrincipal>
> & { actorAccess?: IActorAccess | undefined };

const evaluateAggregate = Effect.fn('evaluateHarnessAggregateCommand')(
  function* (props: {
    tx: ITx;
    store: Extract<IHarnessStore, { kind: 'aggregate' }>;
    command: IAggregateCommand;
    principal: IHarnessPrincipal;
  }) {
    const { tx, store, command, principal } = props;
    const { claims, contract } = principal;
    if (!isAggregateContract(contract)) {
      return yield* makeZerospinError('contract-family-mismatch');
    }
    if (!isNonExternalContract(contract)) {
      return yield* makeZerospinError('external-contract-kind-mismatch');
    }
    const invocation = yield* prepareAggregateInvocation({
      contract,
      command,
      identity: claims?.identity,
    });
    const selection = yield* validateAggregateCommand({
      aggregateRelease: store.release,
      command,
      contract,
      db: tx,
      payload: invocation.payload,
      claims,
      actorAccess: principal.actorAccess,
    });
    const db =
      selection === undefined
        ? makeContractReadDb({ db: tx, ...resolveModels(store.release) })
        : makeActorContractReadDb({
            db: tx,
            ...selection,
            models: contract.models,
          });
    const evaluated = yield* evaluatePreparedContract(invocation, db);
    return {
      ...evaluated,
      selection,
      payload: invocation.payload,
      encodedResult: yield* encodeContractResult(contract, evaluated.result),
    };
  },
);

const evaluateService = Effect.fn('evaluateHarnessServiceCommand')(
  function* (props: {
    tx: ITx;
    store: Extract<IHarnessStore, { kind: 'service' }>;
    command: IServiceCommand;
    principal: IHarnessPrincipal;
  }) {
    const { tx, store, command, principal } = props;
    const { claims, contract } = principal;
    if (!isServiceContract(contract)) {
      return yield* makeZerospinError('contract-family-mismatch');
    }
    if (!isNonExternalContract(contract)) {
      return yield* makeZerospinError('external-contract-kind-mismatch');
    }
    const invocation = yield* prepareServiceInvocation({
      contract,
      command,
      identity: claims?.identity,
    });
    const selection = yield* validateServiceCommand({
      serviceRelease: store.release,
      command,
      contract,
      db: tx,
      payload: invocation.payload,
      claims,
      actorAccess: principal.actorAccess,
    });
    const db =
      selection === undefined
        ? makeContractReadDb({ db: tx, ...resolveModels(store.release) })
        : makeActorContractReadDb({
            db: tx,
            ...selection,
            models: contract.models,
          });
    const evaluated = yield* evaluatePreparedContract(invocation, db);
    return {
      ...evaluated,
      selection,
      payload: invocation.payload,
      encodedResult: yield* encodeContractResult(contract, evaluated.result),
    };
  },
);

/** Evaluate, freeze emitted work and apply every model operation in one synchronous transaction. */
export const executeCommandTx = Effect.fn('executeHarnessCommand')(function* (
  tx: ITx,
  props: {
    store: IHarnessStore;
    command: ISystemHarnessCommand;
    principal: IHarnessPrincipal;
  },
) {
  const { store, command, principal } = props;
  const evaluated = yield* Effect.gen(function* (): Effect.fn.Return<
    Effect.Success<
      ReturnType<typeof evaluateAggregate | typeof evaluateService>
    >,
    IContractFailure | typeof AdapterRefused,
    unknown
  > {
    if (store.kind === 'aggregate' && 'aggregateName' in command) {
      return yield* evaluateAggregate({ tx, store, command, principal });
    }
    if (store.kind === 'service' && 'serviceName' in command) {
      return yield* evaluateService({ tx, store, command, principal });
    }
    return yield* makeZerospinError('contract-family-mismatch');
  }).pipe(
    Effect.mapError(failure =>
      failure === AdapterRefused
        ? makeZerospinError('contract-down-adapter-refused')
        : failure,
    ),
  );
  const prepared = yield* prepareHarnessOutput({
    store,
    command,
    operations: evaluated.operations,
  });
  const appliedAt = new Date(yield* Clock.currentTimeMillis);
  const work = [...prepared.work];
  const modelOperations: Omit<
    Effect.Success<ReturnType<typeof encodeOperation>>,
    'commandId'
  >[] = [];
  const graphs = yield* Effect.forEach(store.subscriptions, subscription =>
    Effect.gen(function* () {
      const read = readEnrolledSelection({
        db: tx,
        release: store.release,
        selection: subscription.binding,
      });
      return { subscription, read, before: yield* read };
    }),
  );
  const shared = {
    db: tx,
    selection: evaluated.selection,
    operations: evaluated.operations,
  };
  yield* checkActorWrites({ ...shared, phase: 'before' });
  for (const { operation, operationIndex } of prepared.modelOperations) {
    const applied = yield* applyOperationTx({ tx, operation, appliedAt });
    const encoded = yield* encodeOperation({
      commandId: command.id,
      operationIndex,
      operation: applied,
    });
    modelOperations.push(Struct.omit(encoded, ['commandId']));
  }
  yield* checkActorWrites({ ...shared, phase: 'after' });
  const extensionInput = {
    payload: evaluated.payload,
    db: makeContractReadDb({ db: tx, ...resolveModels(store.release) }),
  };
  const evaluateExtension =
    store.kind === 'aggregate' && 'aggregateName' in command
      ? store.release.extensions[command.commandName]?.evaluate({
          ...extensionInput,
          aggregateId: command.aggregateId,
          commandId: command.id,
        })
      : store.kind === 'service' && 'serviceName' in command
        ? store.release.extensions[command.commandName]?.evaluate({
            ...extensionInput,
            commandId: command.id,
          })
        : undefined;
  if (evaluateExtension !== undefined) {
    const operations = yield* evaluateExtension;
    const extensionOutput = yield* prepareHarnessOutput({
      store,
      command,
      operations,
      extensionOffset: evaluated.operations.length,
    });
    for (const {
      operation,
      operationIndex,
    } of extensionOutput.modelOperations) {
      const applied = yield* applyOperationTx({ tx, operation, appliedAt });
      const encoded = yield* encodeOperation({
        commandId: command.id,
        operationIndex,
        operation: applied,
      });
      modelOperations.push(Struct.omit(encoded, ['commandId']));
    }
    work.push(...extensionOutput.work);
  }
  // Extensions can change membership indirectly. Freeze each whole input
  // before leaving the same transaction as the model operations.
  for (const { subscription, read, before } of graphs) {
    const changes = makeSelectedResourceDelta({ before, after: yield* read });
    if (changes.upserted.length || changes.deleted.length) {
      work.push({
        kind: 'selection',
        store,
        subscription,
        delivery: { _tag: 'Changes', changes },
      });
    }
  }
  return {
    value: evaluated.result,
    encodedResult: evaluated.encodedResult,
    work,
    modelOperations,
  };
});

export function executeHarnessCommand(
  tx: ITx,
  props: Parameters<typeof executeCommandTx>[1],
) {
  return executeCommandTx(tx, props).pipe(
    Effect.catchCause(cause =>
      isSoleAsyncSuspension(cause)
        ? Effect.fail(makeZerospinError('program-must-be-synchronous'))
        : Effect.failCause(cause),
    ),
  );
}
