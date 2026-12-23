import { useId, useState } from 'react';

import { Button } from '@base-ui/react/button';
import { Input } from '@base-ui/react/input';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { makeZerospinError } from '@zerospin/error';
import {
  ConnectedUserProvider,
  SessionProvider,
  SessionReady,
  useConnectedAggregateSession,
  useLiveQuery,
  useSession,
} from '@zerospin/react';
import * as sdk from '@zerospin/sdk/browser';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Redacted from 'effect/Redacted';
import * as Schema from 'effect/Schema';

import { asset } from './assets/asset';
// oxlint-disable-next-line import/default -- Vite generates the URL module.
import sharedWorkerUrl from './avatar.worker?sharedworker&url';
import { avatarSession } from './avatarSession';
import { avatarId, avatarV1 } from './avatarV1';
import { avatarDemoAggregateId, userId } from './userId';
import { userV1 } from './userV1';
import './username.css';

function Profile() {
  const session = useSession(avatarSession);
  const usernameId = useId();
  const { data: user } = useLiveQuery({
    session,
    query: db => db.findFirst(userV1, { where: { id: { eq: userId } } }),
  });
  const { data: avatar } = useLiveQuery({
    session,
    query: db => db.findFirst(avatarV1, { where: { id: { eq: avatarId } } }),
  });
  const [upload, setUpload] = useState<{ file: File; id: string } | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  async function savePhoto() {
    if (!upload || busy) return;
    setBusy(true);
    try {
      const result = await fetch('/avatar/' + upload.id, {
        method: 'PUT',
        body: upload.file,
      });
      if (!result.ok) {
        throw new Error((await result.text()) || 'Upload failed.');
      }
      setMessage('Photo saved.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Upload failed.');
    } finally {
      setBusy(false);
    }
  }
  if (!user) return <p role="status">Opening profile…</p>;
  return (
    <main className="username-page">
      {avatar && (
        <img
          width="96"
          height="96"
          alt="Current avatar"
          src={'/avatar/' + avatar.assetId}
        />
      )}
      {user.username && <h1>Hello {user.username}</h1>}
      <form
        onSubmit={event => {
          event.preventDefault();
          const name = new FormData(event.currentTarget).get('username');
          if (typeof name === 'string') {
            sdk.stageAggregateSessionCommand({
              session,
              contractName: 'updateUsername',
              payload: { username: name.trim() || null },
            });
          }
        }}
      >
        <label htmlFor={usernameId}>Username</label>{' '}
        <Input
          id={usernameId}
          name="username"
          defaultValue={user.username ?? ''}
        />
        <Button type="submit">Save</Button>
      </form>
      <label>
        Avatar photo{' '}
        <input
          type="file"
          disabled={busy}
          accept="image/jpeg,image/png,image/webp"
          onChange={event => {
            const file = event.currentTarget.files?.[0];
            setUpload(
              file
                ? { file, id: sdk.prefixId(asset, crypto.randomUUID()) }
                : null,
            );
            setMessage('');
          }}
        />
      </label>
      <Button disabled={!upload || busy} onClick={savePhoto}>
        {busy ? 'Uploading…' : 'Upload photo'}
      </Button>
      <p role="status">{message}</p>
    </main>
  );
}
const layer = Layer.mergeAll(
  Layer.succeed(
    sdk.ZerospinApiUrl,
    new URL('/username-system', window.location.origin).href,
  ),
  Layer.succeed(sdk.PublishableKey, Redacted.make('pk_dev')),
);
const getCredentials = () =>
  Effect.tryPromise({
    try: async () => {
      const response = await fetch('/avatar/session', { method: 'POST' });
      if (!response.ok) throw new Error('Unable to open the demo profile.');
      return Schema.decodeUnknownSync(Schema.Struct({ token: Schema.String }))(
        await response.json(),
      );
    },
    catch: () => makeZerospinError('avatar-story-credentials-unavailable'),
  });
function AvatarStory() {
  return (
    <ConnectedUserProvider auth={{ userId, getCredentials }}>
      <AvatarSession />
    </ConnectedUserProvider>
  );
}

function AvatarSession() {
  const session = useConnectedAggregateSession(avatarSession, {
    sharedWorkerUrl,
    aggregateId: avatarDemoAggregateId,
    layer,
  });
  return (
    <SessionProvider session={session}>
      <SessionReady
        definition={avatarSession}
        fallback={<p>Opening username session…</p>}
      >
        <Profile />
      </SessionReady>
    </SessionProvider>
  );
}
const meta = {
  title: 'Username/Avatar',
  component: AvatarStory,
} satisfies Meta<typeof AvatarStory>;

// oxlint-disable-next-line import/no-default-export -- Storybook reads the default export.
export default meta;
export const Connected: StoryObj<typeof meta> = {};
