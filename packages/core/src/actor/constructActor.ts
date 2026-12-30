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
import { isModel } from '../models/make/makeModel.ts';
import {
  captureSelections,
  isProjectionDescription,
  QueryDbSchema,
} from '../models/make/makeQueryDbVersion.ts';
import type { IAnyServiceActorRelease } from '../serviceActor/types.ts';

import { serializeAccessSchema } from './ActorAccessSchema.ts';
import { isBackgroundActor } from './isSubscriptionActor.ts';
import type { IAccessSchema } from './types.ts';

class ActorRelease {
  constructor(
    readonly kind: 'aggregate' | 'service',
    readonly name: string,
    readonly contracts: IAnyContracts,
    readonly deprecated: { contracts: IAnyContracts },
  ) {}
  declare readonly authentication?: typeof AuthenticationPolicySchema.Type;
  #bindings?: ReturnType<typeof compileIdentityBindings>;

  get identityBindings() {
    if (!this.authentication) return undefined;
    return (this.#bindings ??= compileIdentityBindings({
      actorName: this.name,
      contracts: { ...this.contracts, ...this.deprecated.contracts },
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
  initialize: Schema.optionalKey(FunctionSchema),
});
const ActorFields = {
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
  aggregateApis: Schema.optionalKey(
    Schema.Record(Schema.NonEmptyString, AggregateReleaseSchema),
  ),
  exposedModels: Schema.optionalKey(ExposedModelsSchema),
  subscribable: Schema.optionalKey(Schema.Literal(true)),
};
const AggregateProps = Schema.Struct({
  ...ActorFields,
  contracts: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.declare(isAggregateContract)),
  ),
  deprecated: Schema.optionalKey(
    Schema.Struct({
      contracts: Schema.Record(
        Schema.String,
        Schema.declare(isAggregateContract),
      ),
    }),
  ),
});
const ServiceProps = Schema.Struct({
  ...ActorFields,
  contracts: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.declare(isServiceContract)),
  ),
  deprecated: Schema.optionalKey(
    Schema.Struct({
      contracts: Schema.Record(
        Schema.String,
        Schema.declare(isServiceContract),
      ),
    }),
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
      decoded.deprecated ?? { contracts: {} },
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
      decoded.deprecated ?? { contracts: {} },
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

/** Capture the query once. A reused query must still bind against the new identity. */
function captureActor(props: {
  actor: ActorRelease;
  decoded: typeof AggregateProps.Type | typeof ServiceProps.Type;
  previous: IAnyAggregateActorRelease | IAnyServiceActorRelease | undefined;
  address: Readonly<Record<string, typeof Schema.String>>;
  makeClaims: typeof aggregateIdentityClaims | typeof actorIdentityClaims;
}) {
  const { actor, decoded, previous, address, makeClaims } = props;
  const { name, contracts, deprecated } = actor;
  assertOrdinaryContracts(contracts, `Actor ${name}`);
  assertOrdinaryContracts(deprecated.contracts, `Deprecated Actor ${name}`);
  const {
    db,
    selections,
    authentication,
    session,
    guards = {},
    authorize,
  } = decoded;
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
  mapValues(deprecated.contracts, (_, key) => {
    if (Object.hasOwn(contracts, key)) {
      throw new Error(
        `Actor grant ${key} cannot be both active and deprecated`,
      );
    }
  });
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
  if (name === 'system') {
    if (
      authentication ||
      session ||
      authorize ||
      decoded.accessSchema ||
      decoded.aggregateApis
    ) {
      throw new Error(
        'System Actor cannot declare authentication, authorization or a Session',
      );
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
        session.initialize === previous.session?.initialize) ||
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
