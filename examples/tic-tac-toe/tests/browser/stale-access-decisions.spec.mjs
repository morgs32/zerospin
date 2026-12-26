import { expect, test } from 'bun:test';

import { openHostPage, registerConnectedHost } from './connectedHost.mjs';

registerConnectedHost();

test('refuses a delayed view after denial', async () => {
  await using view = await openHostPage();
  expect(await view.evaluate('driver.delayedView()')).toEqual({
    failure: 'session-access-revoked',
    initialized: false,
    retained: false,
  });
}, 45_000);

// Hold the denial or its cleanup lock until the replacement producer is ready.
// Keep the two writers and the pending lock request together in the same Window.
for (const phase of ['disposal', 'open', 'lock']) {
  test(`fences a stale write when denial is delayed during ${phase}`, async () => {
    await using view = await openHostPage();
    expect(await view.evaluate(`driver.delayedDenial("${phase}")`)).toEqual({
      retained: true,
      status: 'ready',
      staleWrite: false,
      currentWrite: true,
    });
  }, 45_000);
}
for (const answer of ['denied', 'allowed', 'changed-user']) {
  test(`fences a late Actor answer (${answer})`, async () => {
    await using view = await openHostPage();
    expect(await view.evaluate(`driver.lateResponse("${answer}")`)).toEqual({
      ready: false,
      retained: true,
      replaced: answer !== 'changed-user',
      cleanup: answer !== 'changed-user',
    });
  }, 45_000);
}

for (const { name, mode, id } of [
  {
    name: 'repaired producer at ticket renewal',
    mode: 'corrupt-producer',
    id: 'deny-after-repair-',
  },
  {
    name: 'successor history at snapshot',
    mode: 'reset',
    id: 'deny-successor-',
  },
]) {
  test(`Service retires the ${name} on a current denial`, async () => {
    await using view = await openHostPage();
    await view.evaluate(
      `driver.serviceAfterRepair("${mode}", "${id}"+crypto.randomUUID()).then(client=>void(globalThis.client=client))`,
    );
    await expect(view.evaluate('client.session.initialize()')).rejects.toThrow(
      'session-access-revoked',
    );
    await view.evaluate('client.session.dispose()');
    expect(await view.evaluate('client.find()')).toBe(
      'node-offline-identity-missing',
    );
  }, 45_000);
}

test('Service keeps a verified successor history when denial arrives for its predecessor', async () => {
  await using view = await openHostPage();
  const key = await view.evaluate(
    'driver.serviceAfterRepair("reset", crypto.randomUUID()).then(client=>{globalThis.client=client;return client.key})',
  );
  await view.evaluate('client.session.initialize().then(()=>undefined)');
  await view.evaluate('client.denyOriginal()');
  expect(await view.evaluate('client.find()')).toBe(key);
  await view.evaluate('client.session.dispose()');
}, 45_000);

/*
 * 1. Hold a denial while the current Session checks access on disposal.
 * 2. Regrant access and release the earlier answer.
 */
test('Service checks access on disposal and fences a late denial after regrant', async () => {
  await using view = await openHostPage();
  await view.evaluate(
    `void(globalThis.url="https://plan283-production-access-service-${crypto.randomUUID()}.invalid")`,
  );
  const open = 'driver.openServiceCounter(url,"account","red",false)';
  const before = await view.evaluate(
    `${open}.then(initial=>{globalThis.initial=initial;return initial.read()})`,
  );
  await view.evaluate(
    'void(globalThis.observer=driver.observeHostRecovery(url),driver.setHostTicketsHeld(url,true))',
  );
  const wait = type =>
    view.evaluate(
      `observer.waitFor(()=>observer.events.some(e=>e.type==="${type}"))`,
    );
  try {
    // 1 — Disposal must retire this producer before the held answer arrives.
    await wait('tickets-held');
    await view.evaluate(
      'driver.setAccess({request:{apiUrl:url}},"session-access-revoked")',
    );
    await view.evaluate(
      `void(globalThis.opening=${open}.then(()=>null, error=>error.code))`,
    );
    await wait('answer-held');
    await view.evaluate(
      'void(globalThis.retired=driver.observeServiceRetirement())',
    );
    await view.evaluate('initial.session.dispose()');
    const key = await view.evaluate('retired');
    await view.evaluate('driver.setAccess({request:{apiUrl:url}})');
    // A Window missed cleanup and another Window has already advanced.
    const stale = `service:${key}:${before.nodeId}:sesn_lost:1`;
    const newer = `service:${key}.1:${before.nodeId}:sesn_new:1`;
    await view.evaluate(
      `(localStorage.setItem("${stale}","old"),localStorage.setItem("${newer}","new"))`,
    );

    // 2 — An obsolete denial can clear only the retired generation.
    const after = await view.evaluate(
      `${open}.then(fresh=>{globalThis.fresh=fresh;return fresh.read()})`,
    );
    expect(after.nodeId).not.toBe(before.nodeId);
    await view.evaluate('driver.setHostTicketsHeld(url,false)');
    expect(await view.evaluate('opening')).toBe('session-access-revoked');
    expect(
      await view.evaluate(
        `[localStorage.getItem("${stale}"),localStorage.getItem("${newer}")]`,
      ),
    ).toEqual([null, 'new']);
    expect(
      await view.evaluate(
        'driver.openServiceCounter(url,"account","red",true).then(offline=>{globalThis.offline=offline;return offline.read()})',
      ),
    ).toEqual(after);
    expect(
      await view.evaluate(
        'observer.events.filter(e=>e.type==="session-opened").length',
      ),
    ).toBe(2);
    await view.evaluate('offline.session.dispose()');
    await view.evaluate('fresh.session.dispose()');
  } finally {
    await view.evaluate(
      '(driver.setHostTicketsHeld(url,false),observer.close())',
    );
  }
}, 45_000);
