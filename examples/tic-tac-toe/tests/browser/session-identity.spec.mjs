import { expect, test } from 'bun:test';

import { openHostPage, registerConnectedHost } from './connectedHost.mjs';

registerConnectedHost();

for (const domain of ['Aggregate', 'Service']) {
  test(`${domain} isolates proofs and rejects late and detached identities`, async () => {
    await using view = await openHostPage();
    expect(
      await view.evaluate(`driver.check${domain}Identity()`),
    ).toMatchObject({
      independentProofs: true,
      lateProofRejected: true,
      detachedStorageUnopened: true,
    });
  }, 45_000);
}

/*
 * 1. Reopen each Actor offline and reject a forged sender.
 * 2. Reconnect with one pending message from the restored identity.
 */
test('two Team Actors restore their own sendMessage@2 sender offline and reconnect', async () => {
  await using view = await openHostPage();
  const apiUrl =
    'https://plan283-production-team-' + crypto.randomUUID() + '.invalid';
  for (const [actor, sender] of [
    ['member', 'user_alice'],
    ['moderator', 'user_bob'],
  ]) {
    const open = offline =>
      view.evaluate(
        `driver.openTeamChat("${actor}", "${apiUrl}", ${offline}).then(team => {globalThis.team = team; return team.read()})`,
      );

    // 1 — Neither Actor can override the sender restored from storage.
    const { nodeId } = await open(false);
    await view.evaluate('team.session.dispose()');
    expect(await open(true)).toEqual({
      nodeId,
      senders: [],
      pushIndex: 0,
      outcomeIndex: 0,
      pending: 0,
    });

    expect(
      await view.evaluate(
        'team.stage({ session: team.session, contractName: "sendMessage", payload: { messageId: "msg_hello", body: "Hello!", attachments: [], senderUserId: "user_other" }}).failure.code',
      ),
    ).toBe('session-protected-payload-field');
    expect(await view.evaluate('team.read()')).toEqual({
      nodeId,
      senders: [],
      pushIndex: 0,
      outcomeIndex: 0,
      pending: 0,
    });
    expect(
      await view.evaluate(
        'team.stage({ session: team.session, contractName: "sendMessage", payload: { messageId: "msg_hello", body: "Hello!", attachments: [] }}).success.payload.senderUserId',
      ),
    ).toBe(sender);
    await view.evaluate('team.waitForRetention()');
    expect(await view.evaluate('team.read()')).toEqual({
      nodeId,
      senders: [sender],
      pushIndex: 1,
      outcomeIndex: 0,
      pending: 0,
    });
    await view.evaluate('team.session.dispose()');

    // 2 — The first valid command retains its author through delivery.
    await open(false);
    await view.evaluate('team.waitForOutcome()');
    expect(await view.evaluate('team.read()')).toEqual({
      nodeId,
      senders: [sender],
      pushIndex: 1,
      outcomeIndex: 1,
      pending: 0,
    });
    await view.evaluate('team.session.dispose()');
  }
}, 45_000);

/*
 * 1. Keep the producer through a role change and stage offline.
 * 2. Open another organization, then recover the original selection.
 */
test('Team role and selection changes preserve pending work while another organization gets its own producer', async () => {
  await using view = await openHostPage();
  const url =
    'https://plan283-production-team-' + crypto.randomUUID() + '.invalid';
  await view.evaluate(
    `void (globalThis.account = driver.observeHostRecovery("${url}"))`,
  );
  const open = (offline, assertion) =>
    view.evaluate(
      `driver.openTeamChat('moderator', "${url}", ${offline}, "${assertion}").then(team => { globalThis.team = team; return team.read() })`,
    );
  try {
    // 1 — A new role alone must leave the producer in place.
    const { nodeId } = await open(false, 'bob-moderator');
    await view.evaluate('team.session.dispose()');
    expect((await open(false, 'editor')).nodeId).toBe(nodeId);
    await view.evaluate('team.session.dispose()');
    await open(true, 'editor');
    expect(
      await view.evaluate(
        'team.stage({ session: team.session, contractName: "sendMessage", payload: { messageId: "msg_pending", body: "Saved!", attachments: [] }}).success.payload.senderUserId',
      ),
    ).toBe('user_bob');
    await view.evaluate('team.waitForRetention()');
    await view.evaluate('team.session.dispose()');

    // 2 — Only the original organization can submit the pending message.
    const next = await open(false, 'newOrg');
    expect(next.nodeId).not.toBe(nodeId);
    expect(next.senders).toEqual([]);
    expect(next.pushIndex).toBe(0);
    expect(next.outcomeIndex).toBe(0);
    await view.evaluate('team.session.dispose()');
    await open(false, 'selected');
    await view.evaluate('team.waitForOutcome()');
    expect(await view.evaluate('team.read()')).toEqual({
      nodeId,
      senders: ['user_bob'],
      pushIndex: 1,
      outcomeIndex: 1,
      pending: 0,
    });
    await view.evaluate('team.session.dispose()');
    await view.evaluate(
      'account.waitFor(() => account.events.filter(event => event.type === "follow").length === 4)',
    );
    expect(
      await view.evaluate(
        'account.events.filter(event => event.type === "snapshot").length',
      ),
    ).toBe(0);
    expect(
      await view.evaluate(
        'account.events.filter(event => event.type === "resource-page").length',
      ),
    ).toBe(4);
  } finally {
    await view.evaluate('account.close()');
  }
}, 45_000);

/*
 * 1. Leave a pending message on the first local account.
 * 2. Select another account and reauthenticate the original one.
 */
test('local accounts partition cached Team work independently of the authenticated chatUserId', async () => {
  await using view = await openHostPage();
  const url =
    'https://plan283-production-team-' + crypto.randomUUID() + '.invalid';
  const open = (account, offline) =>
    view.evaluate(
      `driver.openTeamChat('member', "${url}", ${offline}, undefined, "${account}").then(team => { globalThis.team = team; return team.read() })`,
    );

  // 1 — Both local accounts authenticate as Alice.
  const { nodeId } = await open('local-a', false);
  await view.evaluate('team.session.dispose()');
  expect((await open('local-a', true)).nodeId).toBe(nodeId);
  expect(
    await view.evaluate(
      'team.stage({ session: team.session, contractName: "sendMessage", payload: { messageId: "msg_a", body: "Hello!", attachments: [] }}).success.payload.senderUserId',
    ),
  ).toBe('user_alice');
  await view.evaluate('team.waitForRetention()');
  await view.evaluate('team.session.dispose()');

  // 2 — Local account selection still partitions pending messages.
  const other = await open('local-b', false);
  expect(other.nodeId).not.toBe(nodeId);
  expect(other.senders).toEqual([]);
  expect(other.pushIndex).toBe(0);
  await view.evaluate('team.session.dispose()');

  // Switching the selected account clears offline references. Reauthenticate
  // to find the original producer and submit its still-pending command.
  const restored = await open('local-a', false);
  expect(restored.nodeId).toBe(nodeId);
  expect(restored.senders).toEqual(['user_alice']);
  await view.evaluate('team.waitForOutcome()');
  expect(await view.evaluate('team.read()')).toEqual({
    nodeId,
    senders: ['user_alice'],
    pushIndex: 1,
    outcomeIndex: 1,
    pending: 0,
  });
  await view.evaluate('team.session.dispose()');
}, 45_000);

test('Team identity requires proof of open before requesting its snapshot', async () => {
  await using view = await openHostPage();
  const url =
    'https://plan283-production-team-' + crypto.randomUUID() + '.invalid';
  await view.evaluate(
    `void (globalThis.account = driver.observeHostRecovery("${url}"))`,
  );
  try {
    expect(
      await view.evaluate(
        `driver.openTeamChat('moderator', "${url}", false, 'missing-proof').then(team => team.session.dispose(), error => error.code)`,
      ),
    ).toBe('session-identity-binding-invalid');
    // Acknowledge a control sent after refusal on the same channel as the snapshot.
    await view.evaluate(`driver.setHostTicketsHeld("${url}", true)`);
    await view.evaluate(
      'account.waitFor(() => account.events.some(event => event.type === "tickets-held"))',
    );
    const events = await view.evaluate(
      'account.events.map(event => event.type)',
    );
    expect(events).toContain('initial-ticket');
    expect(events).not.toContain('snapshot');
  } finally {
    await view.evaluate(
      `(driver.setHostTicketsHeld("${url}", false), account.close())`,
    );
  }
}, 45_000);

/*
 * 1. Retain an offline command with its verified author.
 * 2. Switch organizations and accounts before returning to the original producer.
 */
test('Service restores the original author and pending push after organization and account switches', async () => {
  await using view = await openHostPage();
  const url = 'https://plan283-production-' + crypto.randomUUID() + '.invalid';
  const open = (account, organization, offline = false) =>
    view.evaluate(
      `driver.openServiceCounter("${url}", "${account}", "${organization}", ${offline}).then(counter => {globalThis.counter = counter; return counter.read()})`,
    );

  // 1 — Author binding must survive the offline open.
  const { nodeId } = await open('a', 'red');
  await view.evaluate('counter.session.dispose()');
  expect((await open('a', 'red', true)).nodeId).toBe(nodeId);
  expect(
    await view.evaluate(
      'JSON.parse(counter.stage({session: counter.session,contractName:"increment",payload:{}}).success.payload).authorId',
    ),
  ).toBe('alice');
  await view.evaluate('counter.waitForRetention()');
  await view.evaluate('counter.session.dispose()');

  // 2 — Change one selection at a time to exercise each boundary.
  for (const [account, organization] of [
    ['a', 'blue'],
    ['b', 'red'],
  ]) {
    const other = await open(account, organization);
    expect(other.nodeId).not.toBe(nodeId);
    expect(other.pushIndex).toBe(0);
    await view.evaluate('counter.session.dispose()');
  }
  await open('a', 'red');
  await view.evaluate('counter.waitForOutcome()');
  expect(await view.evaluate('counter.read()')).toEqual({
    nodeId,
    pushIndex: 1,
    outcomeIndex: 1,
  });
  await view.evaluate('counter.session.dispose()');
}, 45_000);
