import * as Schema from 'effect/Schema';

/** Single hyphens separate words. Hosted Worker addresses reserve double hyphens. */
export const AuthoredNameSchema = Schema.String.check(
  Schema.makeFilter(
    name =>
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) ||
      `Expected a lowercase kebab-case name, got ${JSON.stringify(name)}`,
  ),
);

export function makeAuthoredNameRegistry<VALUE extends Schema.Constraint>(
  value: VALUE,
) {
  return Schema.Record(Schema.String, value).check(
    Schema.isPropertyNames(AuthoredNameSchema),
  );
}

/** Aggregate and Service names share one namespace within the System. */
export function checkDistinctAuthoredNames(system: {
  aggregates: object;
  services: object;
}) {
  const shared = Object.keys(system.aggregates).find(name =>
    Object.hasOwn(system.services, name),
  );
  return shared === undefined
    ? true
    : `The authored name ${shared} identifies both an Aggregate and a Service`;
}
