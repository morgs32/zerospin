import * as Schema from 'effect/Schema';

export const ClerkUserIdSchema = Schema.String.check(
  Schema.isMinLength(1),
).pipe(Schema.brand('ClerkUserId'));
export const clerkCredentialsSchema = Schema.Struct({ token: Schema.String });
