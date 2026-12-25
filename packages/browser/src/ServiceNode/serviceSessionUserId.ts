import * as Schema from 'effect/Schema';

const UserIdentity = Schema.Struct({ userId: Schema.NonEmptyString });

/** Only the verified Service identity can match a selected local user. */
export function serviceSessionUserId(
  claims: Readonly<Record<string, unknown>>,
) {
  return Schema.is(UserIdentity)(claims.identity)
    ? claims.identity.userId
    : undefined;
}
