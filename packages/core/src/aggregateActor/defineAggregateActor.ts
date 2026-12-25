import * as Schema from 'effect/Schema';

export class AggregateActorDefinition<NAME extends string = string> {
  declare private readonly definitionBrand: void;

  constructor(readonly name: NAME) {}
}

/** Stable name shared by the versions of an admitted aggregate view. */
export function defineAggregateActor<const NAME extends string>(props: {
  name: NAME;
}) {
  Schema.decodeUnknownSync(Schema.Struct({ name: Schema.NonEmptyString }), {
    onExcessProperty: 'error',
  })(props);
  const { name } = props;

  return new AggregateActorDefinition(name);
}
