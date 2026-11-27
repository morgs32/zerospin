import * as Schema from 'effect/Schema';

export const decodeGameGuest = Schema.decodeUnknownSync(
  Schema.Struct({
    userId: Schema.NonEmptyString,
    token: Schema.NonEmptyString,
  }),
);
export class GuestCredentialUnavailable extends Error {}

export async function requestGuest(userId: string | null, newGuest = false) {
  const response = await fetch('/api/guest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId, newGuest }),
  });
  if (response.status === 401 || response.status === 403) {
    throw new GuestCredentialUnavailable(
      'The saved guest credential is unavailable.',
    );
  }
  if (!response.ok) throw new Error('Unable to authenticate the game guest.');
  return decodeGameGuest(await response.json());
}
