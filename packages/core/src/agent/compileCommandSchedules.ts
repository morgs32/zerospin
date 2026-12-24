import { makeEffectSchema, makeTable } from '@zerospin/shapes';
import * as Cause from 'effect/Cause';
import * as Schema from 'effect/Schema';
import { mapValues, pick } from 'es-toolkit';

import type { IAgentResource } from '../contracts/agentContract.ts';
import {
  captureReadProjections,
  readProjectionRequirement,
  ReadProjectionSchema,
} from '../contracts/readProjection.ts';
import type { IContractRelease } from '../contracts/types.ts';
import type { IModel } from '../models/types.ts';

export class AgentDeadlineError extends Error {
  // A storage failure or interruption alongside a callback error must propagate.
  static fromCause(
    cause: Cause.Cause<unknown>,
  ): AgentDeadlineError | undefined {
    const [reason] = cause.reasons;
    if (
      cause.reasons.length === 1 &&
      reason !== undefined &&
      Cause.isDieReason(reason) &&
      reason.defect instanceof AgentDeadlineError
    ) {
      return reason.defect;
    }
    return undefined;
  }

  constructor(
    readonly commandName: string,
    readonly resourceId: string,
    cause: unknown,
  ) {
    // Formatting an arbitrary thrown value must never turn an authored
    // failure into a retryable storage defect.
    let detail: string;
    try {
      detail = String(cause);
    } catch {
      detail = 'dueAt threw an unprintable value';
    }
    super(`Invalid deadline for ${commandName} on ${resourceId}: ${detail}`, {
      cause,
    });
  }
}

type IDueAt = (props: { row: Readonly<Record<string, unknown>> }) => unknown;

export function commandSchedulesSchema<CONTRACT extends IContractRelease>(
  isContract: (value: unknown) => value is CONTRACT,
) {
  return Schema.Record(
    Schema.NonEmptyString,
    Schema.Struct({
      ...ReadProjectionSchema.fields,
      contract: Schema.declare(
        (
          value,
        ): value is CONTRACT & { readonly agentResource: IAgentResource } =>
          isContract(value) &&
          value.agentResource !== undefined &&
          value.external === undefined &&
          value.claims === undefined,
      ),
      dueAt: Schema.declare(
        (value): value is IDueAt => typeof value === 'function',
      ),
    }),
  );
}

/** Compile one storage projection per model, but decode each callback's own fields. */
export function compileCommandSchedules<CONTRACT extends IContractRelease>(
  input: Readonly<
    Record<
      string,
      {
        contract: CONTRACT & { readonly agentResource: IAgentResource };
        model: IModel;
        fields: readonly string[];
        dueAt: IDueAt;
      }
    >
  >,
) {
  if (!Object.keys(input).length) {
    throw new Error('Agent commandSchedules must not be empty');
  }
  const union = new Map<string, { model: IModel; fields: Set<string> }>();
  const commandSchedules = mapValues(
    input,
    ({ contract, model, fields, dueAt }, name) => {
      if (contract.commandName !== name) {
        throw new Error(`Agent schedule ${name} must match its contract name`);
      }
      const { modelName, abbreviation } = model;
      if (
        contract.agentResource.name !== modelName ||
        contract.agentResource.abbreviation !== abbreviation
      ) {
        throw new Error(
          `Agent schedule ${name} requires its contract resource`,
        );
      }
      const projection = captureReadProjections({
        [modelName]: { model, fields },
      })[modelName]!;
      const stored = union.get(modelName) ?? {
        model,
        fields: new Set<string>(),
      };
      if (stored.model !== model) {
        throw new Error(
          `Agent schedules require one model declaration for ${modelName}`,
        );
      }
      for (const field of projection.fields) stored.fields.add(field);
      union.set(modelName, stored);
      const shape = readProjectionRequirement(projection).shape;
      const keys = Object.keys(shape);
      const decode = Schema.decodeUnknownSync(makeEffectSchema(shape));
      return Object.freeze({
        model,
        fields: Object.freeze([...fields]),
        contract,
        dueAt(encodedRow: Readonly<Record<string, unknown>>) {
          // A storage or decoding fault must not halt a live installation as an authored failure.
          const row = decode(pick(encodedRow, keys));
          try {
            const timestamp = dueAt({ row });
            if (timestamp === null) return null;
            if (
              typeof timestamp !== 'number' ||
              !Number.isSafeInteger(timestamp)
            ) {
              throw new Error(
                `Agent schedule ${name} must return an integer timestamp or null`,
              );
            }
            return timestamp;
          } catch (cause) {
            throw new AgentDeadlineError(name, String(row.id), cause);
          }
        },
      });
    },
  );
  const reads = captureReadProjections(
    Object.fromEntries(
      Array.from(union, ([name, { model, fields }]) => [
        name,
        { model, fields: [...fields] },
      ]),
    ),
  );
  const projections = mapValues(reads, projection => {
    // A projected reference remains a typed ID even if the referenced model
    // has no schedule. Only the owner has the complete relation and indexes.
    const { modelName, shape } = readProjectionRequirement(projection);
    const table = makeTable({
      name: modelName,
      shape: mapValues(shape, ({ references: _relation, ...column }) => ({
        ...column,
        unique: false,
      })),
    });
    mapValues(table.shape, column => Object.freeze(column));
    Object.freeze(table.shape);
    Object.freeze(table.indexes);
    Object.freeze(table);
    return Object.freeze({ ...projection, modelName, table });
  });
  return {
    commandSchedules: Object.freeze(commandSchedules),
    projections: Object.freeze(projections),
  };
}
