import { encodeShape, makeShapeCodecs } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import '@zerospin/server-only';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { AggregateReleaseSchema } from '../aggregate/AggregateReleaseSchema.ts';
import type { IAnyAggregateActorRelease } from '../aggregateActor/types.ts';
import { assertOrdinaryContracts } from '../contracts/externalContract.ts';
import {
  isAggregateContract,
  isServiceContract,
} from '../contracts/make/constructContractRelease.ts';
import { isOperationDefinition } from '../contracts/operationDefinition.ts';
import { OwnerGuardsSchema } from '../contracts/ownerGuards.ts';
import type { IAnyContracts } from '../contracts/types.ts';
import { compileIdentityBindings } from '../declaration/validateActorContracts.ts';
import { VersionSchema } from '../declaration/VersionSchema.ts';
import {
  actorIdentityClaims,
  aggregateIdentityClaims,
  assertInheritedActorPolicy,
  selectionFields,
} from '../identity/actorClaimsSchema.ts';
import { AuthenticationPolicySchema } from '../identity/AuthenticationPolicySchema.ts';
import {
  isIdentityField,
  type IIdentityShape,
} from '../identity/makeIdentity.ts';
import { isModel } from '../models/make/makeModel.ts';
import {
  captureSelections,
  isProjectionDescription,
  QueryDbSchema,
} from '../models/make/makeQueryDbVersion.ts';
import type { IAnyServiceActorRelease } from '../serviceActor/types.ts';

import { serializeAccessSchema } from './ActorAccessSchema.ts';
import { isBackgroundActor } from './isSubscriptionActor.ts';
import { matchesMembershipIdentity } from './matchesMembershipIdentity.ts';
import type { IAccessSchema } from './types.ts';

class ActorRelease {
  constructor(
    readonly kind: 'aggregate' | 'service',
    readonly name: string,
    readonly contracts: IAnyContracts,
    readonly historicalContracts: IAnyContracts,
  ) {}
  declare readonly authentication?: typeof AuthenticationPolicySchema.Type;
  declare readonly session?: typeof SessionSchema.Type;
  #bindings?: ReturnType<typeof compileIdentityBindings>;

  get identityBindings() {
    if (!this.authentication) return undefined;
    return (this.#bindings ??= compileIdentityBindings({
      actorName: this.name,
      contracts: this.session?.initialize
        ? {
            ...this.contracts,
            [this.session.initialize.command.commandName]:
              this.session.initialize.command,
          }
        : this.contracts,
      historicalContracts: this.historicalContracts,
      identity: this.authentication.identity,
    }));
  }
}

export const AggregateActorReleaseSchema = Schema.declare(
  (value: unknown): value is IAnyAggregateActorRelease =>
    value instanceof ActorRelease && value.kind === 'aggregate',
);
export const ServiceActorReleaseSchema = Schema.declare(
  (value: unknown): value is IAnyServiceActorRelease =>
    value instanceof ActorRelease && value.kind === 'service',
);
const FunctionSchema = Schema.declare(
  (value: unknown): value is (...args: never[]) => unknown =>
    typeof value === 'function',
);
const ExposedModelsSchema = Schema.Record(
  Schema.String,
  Schema.declare(isModel),
);
const SessionSchema = Schema.Struct({
  initialize: Schema.optionalKey(
    Schema.Struct({
      command: Schema.Union([
        Schema.declare(isAggregateContract),
        Schema.declare(isServiceContract),
      ]),
      payload: FunctionSchema,
    }),
  ),
});
const OwnerWide = Schema.Struct({
  identityShape: Schema.declare(
    (value: unknown): value is IIdentityShape =>
      typeof value === 'object' &&
      value !== null &&
      Object.keys(value).length > 0 &&
      Object.values(value).every(isIdentityField),
  ),
  identity: Schema.JsonObject,
});
const ActorFields = {
  ownerWide: Schema.optionalKey(OwnerWide),
  membership: Schema.optionalKey(Schema.NonEmptyString),
  version: VersionSchema,
  db: QueryDbSchema,
  selections: Schema.Record(
    Schema.String,
    Schema.declare(isProjectionDescription),
  ),
  guards: Schema.optionalKey(OwnerGuardsSchema),
  session: Schema.optionalKey(SessionSchema),
  authentication: Schema.optionalKey(AuthenticationPolicySchema),
  accessSchema: Schema.optionalKey(
    Schema.declare(
      (value: unknown): value is IAccessSchema =>
        Schema.isSchema(value) &&
        'fields' in value &&
        value.ast._tag === 'Objects',
    ),
  ),
  authorize: Schema.optionalKey(FunctionSchema),
  ownedModels: Schema.optionalKey(ExposedModelsSchema),
  operations: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.declare(isOperationDefinition)),
  ),
  onEvaluatedCommand: Schema.optionalKey(FunctionSchema),
  aggregateApis: Schema.optionalKey(
    Schema.Record(Schema.NonEmptyString, AggregateReleaseSchema),
  ),
  exposedModels: Schema.optionalKey(ExposedModelsSchema),
  subscribable: Schema.optionalKey(Schema.Literal(true)),
};
const AggregateProps = Schema.Struct({
  ...ActorFields,
  scheduledContracts: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.declare(isAggregateContract)),
  ),
  contracts: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.declare(isAggregateContract)),
  ),
});
const ServiceProps = Schema.Struct({
  ...ActorFields,
  scheduledContracts: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.declare(isServiceContract)),
  ),
  contracts: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.declare(isServiceContract)),
  ),
});
const allow = () => Effect.void;

const decodeAggregate = Schema.decodeUnknownSync(AggregateProps, {
  onExcessProperty: 'error',
});
const decodeService = Schema.decodeUnknownSync(ServiceProps, {
  onExcessProperty: 'error',
});

export function constructAggregateActor(
  name: string,
  input: unknown,
  previous?: IAnyAggregateActorRelease,
) {
  const decoded = decodeAggregate(input);
  return captureActor({
    actor: new ActorRelease(
      'aggregate',
      name,
      decoded.contracts ?? {},
      inheritHistoricalContracts(previous, decoded.contracts ?? {}),
    ),
    decoded,
    previous,
    address: { aggregateId: Schema.String },
    makeClaims: aggregateIdentityClaims,
  });
}

export function constructServiceActor(
  name: string,
  input: unknown,
  previous?: IAnyServiceActorRelease,
) {
  const decoded = decodeService(input);
  return captureActor({
    actor: new ActorRelease(
      'service',
      name,
      decoded.contracts ?? {},
      inheritHistoricalContracts(previous, decoded.contracts ?? {}),
    ),
    decoded,
    previous,
    address:
      decoded.exposedModels && !decoded.authentication
        ? { aggregateId: Schema.String }
        : {},
    makeClaims: actorIdentityClaims,
  });
}

function inheritHistoricalContracts(
  previous: IAnyAggregateActorRelease | IAnyServiceActorRelease | undefined,
  contracts: IAnyContracts,
): IAnyContracts {
  if (!previous) return {};
  const history: Record<string, IAnyContracts[string]> = Object.assign(
    Object.create(null),
    previous.historicalContracts,
    previous.contracts,
  );
  for (const name of Object.keys(contracts)) delete history[name];
  return Object.freeze(history);
}

/** Capture the query once. A reused query must still bind against the new identity. */
function captureActor(props: {
  actor: ActorRelease;
  decoded: typeof AggregateProps.Type | typeof ServiceProps.Type;
  previous: IAnyAggregateActorRelease | IAnyServiceActorRelease | undefined;
  address: Readonly<Record<string, typeof Schema.String>>;
  makeClaims: typeof aggregateIdentityClaims | typeof actorIdentityClaims;
}) {
  const { actor, decoded, previous, address, makeClaims } = props;
  const { name, contracts } = actor;
  if (name === 'system') throw new Error('Reserved Actor name system');
  assertOrdinaryContracts(contracts, `Actor ${name}`);
  const {
    db,
    selections,
    authentication,
    session,
    guards = {},
    authorize,
    ownerWide,
    membership,
  } = decoded;
  const { ownedModels = {}, operations = {}, onEvaluatedCommand } = decoded;
  if (
    (!onEvaluatedCommand && (decoded.ownedModels || decoded.operations)) ||
    (onEvaluatedCommand &&
      (decoded.aggregateApis ||
        (!ownerWide && (!authentication || !authorize))))
  ) {
    throw new Error(
      'Actor evaluated command hooks require local authorization',
    );
  }
  mapValues(ownedModels, (model, modelName) => {
    if (db.models[modelName] !== model) {
      throw new Error(
        `Actor-owned ${modelName} must use the exact query database model`,
      );
    }
  });
  mapValues(operations, operation => {
    if (
      !('model' in operation) ||
      ownedModels[operation.model.modelName] !== operation.model ||
      operation.model.operations[operation.operationName] !== operation
    ) {
      throw new Error(
        'Actor evaluated command operations must use its own model operations',
      );
    }
  });
  if (decoded.scheduledContracts) {
    if (!onEvaluatedCommand)
      throw new Error('Scheduled contracts require an Actor evaluation hook');
    assertOrdinaryContracts(decoded.scheduledContracts, 'Actor schedule');
  }
  if (ownerWide) {
    if (
      authentication ||
      membership ||
      session ||
      decoded.subscribable ||
      decoded.exposedModels ||
      authorize ||
      decoded.accessSchema ||
      decoded.aggregateApis ||
      Object.keys(contracts).length ||
      Object.keys(actor.historicalContracts).length ||
      Object.keys(guards).length ||
      Object.keys(selections).length
    ) {
      throw new Error(
        'Owner-wide Actor declaration cannot grant Session, subscription, selection or command access',
      );
    }
    Schema.decodeUnknownSync(
      makeShapeCodecs(ownerWide.identityShape).portableCompleteCodec,
      { onExcessProperty: 'error' },
    )(ownerWide.identity);
    Object.freeze(ownerWide.identity);
    Object.freeze(ownerWide);
    return Object.assign(actor, { ...decoded, guards, capturedSelections: {} });
  }
  if (membership) {
    const model = db.models[membership];
    if (
      !authentication ||
      !model ||
      !matchesMembershipIdentity(
        encodeShape(authentication.identity),
        encodeShape(model.propertiesShape),
      )
    ) {
      throw new Error(
        `Actor ${name} membership must supply its complete identity`,
      );
    }
  }
  if (session?.initialize) {
    const { command } = session.initialize;
    if (
      !(actor.kind === 'aggregate'
        ? isAggregateContract(command)
        : isServiceContract(command))
    ) {
      throw new Error('Session initializer must match its Actor owner family');
    }
    assertOrdinaryContracts(
      { [command.commandName]: command },
      `Actor ${name} Session initializer`,
    );
  }
  const fields = selectionFields(authentication?.identity ?? {}, address);
  const capturedSelections = captureSelections(
    db,
    selections,
    fields,
    previous,
  );
  if (previous) {
    mapValues(capturedSelections, selection => {
      for (const binding of selection.query.bindings) {
        if (
          binding.type === 'identity' &&
          !Object.hasOwn(fields.fields, binding.name)
        ) {
          throw new Error(
            `Inherited selection requires its original field ${binding.name}`,
          );
        }
      }
    });
  }
  const captured = Object.assign(actor, {
    ...decoded,
    guards,
    capturedSelections,
  });
  if (
    'subscribable' in decoded ||
    (decoded.exposedModels && !(authentication && session))
  ) {
    if (!isBackgroundActor(captured)) {
      throw new Error('Subscription requires a read-only Actor');
    }
    return captured;
  }
  if (!authentication) {
    throw new Error(`Actor ${name} requires authentication with makeIdentity`);
  }
  if (session && !decoded.exposedModels) {
    throw new Error('Session requires exposedModels on the Actor');
  }
  if (decoded.accessSchema && (!authorize || authorize === allow)) {
    throw new Error('An accessSchema requires an authorize policy');
  }
  if (decoded.accessSchema) serializeAccessSchema(decoded.accessSchema);
  if (decoded.aggregateApis && !authorize) {
    throw new Error(
      'Declare the authorization policy with its pinned Aggregate APIs',
    );
  }
  if (
    previous?.authentication &&
    ((authorize && authorize !== allow && authorize === previous.authorize) ||
      (session?.initialize &&
        session.initialize.payload === previous.session?.initialize?.payload) ||
      (onEvaluatedCommand &&
        onEvaluatedCommand === previous.onEvaluatedCommand) ||
      Object.keys(guards).some(name => guards[name] === previous.guards[name]))
  ) {
    assertInheritedActorPolicy(previous.authentication, authentication);
  }
  const claims = authentication.claimsSchema ?? Schema.Struct({});
  return Object.assign(captured, {
    claimsSchema: makeClaims(authentication.identity, claims),
    authorize: authorize ?? allow,
  });
}
