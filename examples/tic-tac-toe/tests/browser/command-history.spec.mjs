import { expect, test } from 'bun:test';

import { openHostPage, registerConnectedHost } from './connectedHost.mjs';

registerConnectedHost();

test('a private page reopens offline and is retired when a live history read loses access', async () => {
  await using view = await openHostPage();
  await view.evaluate(
    'void(globalThis.url = "https://plan283-production-access-history-"+crypto.randomUUID()+".invalid")',
  );
  for (const step of ['online', 'offline', 'reconnect']) {
    const ids = await view.evaluate(`
      driver.openAggregateCounter(url,"alice",${step === 'offline'}).then(({session}) => {
        globalThis.session = session;
        globalThis.reader = session.commandHistory.open({limit: 2});
        return new Promise((resolve,reject) => {
          globalThis.stop = reader.subscribe(() => {
            const {data, error, loading} = reader.getSnapshot();
            if (error) reject(error);
            if (!loading && data.length) resolve(data.map(row => row.id));
          });
        });
      })
    `);
    expect(ids).toEqual(['cmd_cached']);
    if (step === 'offline') {
      expect(await view.evaluate('reader.getSnapshot().hasOlder')).toBe(false);
    }
    if (step !== 'reconnect') {
      await view.evaluate('stop()');
      await view.evaluate('session.dispose()');
    }
  }

  await view.evaluate(
    'driver.setAccess({request:{apiUrl:url}},"session-access-revoked")',
  );
  await view.evaluate(`new Promise(resolve => {
    session.store.subscribe(() => {
      if (session.store.getState().status === 'failed') resolve();
    });
    window.dispatchEvent(new Event('online'));
  })`);
  expect(await view.evaluate('reader.getSnapshot().data')).toEqual([]);
  await view.evaluate('(stop(),session.dispose())');
  expect(
    await view.evaluate(
      'driver.openAggregateCounter(url,"alice",true).then(()=>null,error=>error.code)',
    ),
  ).toBe('node-offline-identity-missing');
}, 45_000);

test('two Service tabs recover one private stream without stopping ordinary delivery', async () => {
  await using first = await openHostPage();
  await using second = await openHostPage();
  const url =
    'https://plan283-production-stream-' + crypto.randomUUID() + '.invalid';
  await first.evaluate(`(()=>{
    globalThis.channel = new BroadcastChannel('zerospin-plan283:' + new URL("${url}").hostname);
    globalThis.events = [];
    channel.onmessage = ({data}) => events.push(data);
    globalThis.observed = (type,count=1) => new Promise((resolve,reject) => {
      const deadline = setTimeout(()=>reject(new Error(JSON.stringify(events))),5000);
      function check() {
        const matches = events.filter(e=>e.type===type);
        if(matches.length >= count){
          clearTimeout(deadline); channel.removeEventListener('message',check);
          resolve(matches.map(e=>e.payload));
        }
      }
      channel.addEventListener('message', check);
      check();
    });
    globalThis.append = actorCommandIndex => channel.postMessage({
      type:'historyCommand', command:{...sample,id:'cmd_page'+actorCommandIndex,
        serviceIndex:actorCommandIndex,actorCommandIndex}
    });
    void 0;
  })()`);
  async function open(tab, offline = false) {
    await tab.evaluate(`driver.openServiceCounter("${url}", "alice", "history", ${offline}).then(client=>{
      globalThis.client=client;
      globalThis.reader=client.session.commandHistory.open({limit:1});
      globalThis.stop=reader.subscribe(()=>{});
      globalThis.rows=(head,length=1)=>new Promise((resolve,reject)=>{
        function check(){
          const {data,error,loading}=reader.getSnapshot();
          if(error) reject(error);
          if(!loading && data[0]?.actorCommandIndex===head && data.length>=length){
            off();
            resolve(data.map(row=>row.actorCommandIndex));
          }
        }
        const off=reader.subscribe(check);
        check();
      });
    })`);
  }
  await open(first);
  expect(await first.evaluate('rows(2)')).toEqual([2]);
  expect(await first.evaluate('observed("subscribeHistory")')).toEqual(['2']);
  await first.evaluate(`(()=>{
    const {stagingOutcome,...command}=reader.getSnapshot().data[0];
    globalThis.sample=command;
    reader.loadOlder();
  })()`);
  expect(await first.evaluate('rows(2,2)')).toEqual([2, 1]);

  // An interrupted commit cannot advance the resume point. Skip 3 on retry.
  await first.evaluate(
    'channel.postMessage({type:"interrupt-cache"}), append(3)',
  );
  await first.evaluate('observed("cache-aborted")');
  expect(await first.evaluate('observed("subscribeHistory",2)')).toEqual([
    '2',
    '2',
  ]);
  await first.evaluate('append(4)');
  expect(await first.evaluate('observed("subscribeHistory",3)')).toEqual([
    '2',
    '2',
    '2',
  ]);
  // Hold the second tab's initial page at 2 while the first tab applies 3.
  await first.evaluate(`new Promise(ready=>{
    navigator.locks.request('service-history-page',()=>new Promise(release=>{
      globalThis.releasePage=release;
      ready();
    }));
  })`);
  await open(second);
  await first.evaluate('observed("history-page",3)');
  await first.evaluate('append(3), append(3)');
  expect(await first.evaluate('rows(3)')).toEqual([3, 2, 1]);

  await first.evaluate('releasePage()');
  expect(await first.evaluate('observed("subscribeHistory",4)')).toEqual([
    '2',
    '2',
    '2',
    '2',
  ]);
  expect(
    await first.evaluate('events.filter(e=>e.type==="resume").length'),
  ).toBe(1);
  await first.evaluate('append(3), append(4)');
  expect(await second.evaluate('rows(4)')).toEqual([4]);
  expect(await first.evaluate('rows(4)')).toEqual([4, 3, 2]);
  await second.evaluate('(stop(),client.session.dispose())');
  await first.evaluate('channel.postMessage({type:"drop-socket"})');
  expect(await first.evaluate('observed("subscribeHistory",5)')).toEqual([
    '2',
    '2',
    '2',
    '2',
    '4',
  ]);
  await first.evaluate('append(5)');
  expect(await first.evaluate('rows(5)')).toEqual([5, 4, 3]);
  await first.evaluate('stop()');
  expect(await first.evaluate('observed("unsubscribeHistory")')).toHaveLength(
    1,
  );
  expect(await first.evaluate('observed("history-page",3)')).toEqual([
    '3',
    '2',
    '3',
  ]);
  await first.evaluate(
    'void client.stage({session:client.session,contractName:"increment",payload:{}})',
  );
  await first.evaluate('client.waitForOutcome()');
  expect(await first.evaluate('client.amount()')).toBe(1);
  await first.evaluate('client.session.dispose()');
  await open(first, true);
  expect(await first.evaluate('rows(5)')).toEqual([5]);
  await first.evaluate('(stop(),channel.close(),client.session.dispose())');
}, 45_000);

for (const [family, open] of [
  ['Aggregate', 'driver.openAggregateCounter(url,"alice",false)'],
  ['Service', 'driver.openServiceCounter(url,"alice","red",false)'],
]) {
  for (const field of ['position', 'hash', 'outcome']) {
    test(`${family} rejects an inconsistent replay ${field} before going live`, async () => {
      await using view = await openHostPage();
      const status = await view.evaluate(`(async()=>{
        const url="https://plan283-production-incomplete-${field}-"+crypto.randomUUID()+".invalid";
        return ${open}.then(async ({session})=>{ await session.dispose(); return 'ready'; },error=>error.code);
      })()`);
      expect(status).toBe('node-replay-incomplete');
    }, 45000);
  }
}

test('evicting a private final before its Node resolution cannot restore a pending submission', async () => {
  await using view = await openHostPage();
  await view.evaluate(`(async()=>{
    const url="https://plan283-production-stream-held-"+crypto.randomUUID()+".invalid";
    globalThis.trace=driver.observeHostRecovery(url);
    globalThis.channel=new BroadcastChannel("zerospin-plan283:"+new URL(url).hostname);
    globalThis.client=await driver.openServiceCounter(url,"alice","history",false);
    globalThis.reader=client.session.commandHistory.open({limit:1});
    globalThis.stop=reader.subscribe(()=>{});
    await trace.waitFor(()=>trace.events.some(e=>e.type==='subscribeHistory'));
  })()`);
  try {
    await view.evaluate(
      'void client.stage({session:client.session,contractName:"increment",payload:{}})',
    );
    await view.evaluate(`(async()=>{
      await trace.waitFor(()=>trace.events.some(e=>e.type==='withheld-outcome'));
      const {commandId}=trace.events.find(e=>e.type==='withheld-outcome');
      trace.close();
      const [pending,{stagingOutcome,...sample}]=reader.getSnapshot().data;
      channel.postMessage({type:'historyCommand',command:{
        ...sample,id:commandId,serviceIndex:3,actorCommandIndex:3,
        sessionId:pending.sessionId,sessionIndex:pending.sessionIndex,
      }});
      channel.postMessage({type:'historyCommand',command:{
        ...sample,id:'cmd_other',serviceIndex:4,actorCommandIndex:4,
      }});
      await new Promise((resolve,reject)=>{
        const deadline=setTimeout(()=>reject(new Error(JSON.stringify({events:trace.events,data:reader.getSnapshot()}))),4000);
        const off=reader.subscribe(()=>{
          if(reader.getSnapshot().data.some(entry=>entry.actorCommandIndex===4)){clearTimeout(deadline);off();resolve()}
        });
      });
    })()`);
    await view.evaluate(
      'void client.stage({session:client.session,contractName:"increment",payload:{}})',
    );
    await view.evaluate('client.waitForRetention(2)');
    expect(
      await view.evaluate(
        'reader.getSnapshot().data.map(row=>[row.sessionIndex,row.actorCommandIndex])',
      ),
    ).toEqual([
      [2, null],
      [null, 4],
    ]);
  } finally {
    await view.evaluate('(channel.close(),stop(),client.session.dispose())');
  }
}, 45000);

for (const fault of ['page', 'subscription']) {
  test(`an interrupted ${fault} retries from a bounded history head`, async () => {
    await using view = await openHostPage();
    const observed = await view.evaluate(`(async () => {
      const cursors = [];
      const limits = [];
      const registered = Promise.withResolvers();
      const live = new Set();
      const counts = [];
      const attachment = {
        async readHistorySubmissions(){ return [] },
        async readHistoryPage({limit}, cached){
          if(cached) return null;
          limits.push(limit);
          if('${fault}' === 'page' && limits.length === 1) throw new Error('lost page');
          return { commands: [{id:'cmd_head',actorCommandIndex:500,sessionId:null,sessionIndex:null}],hasOlder:true };
        },
        async subscribeHistory({through,id}){
          live.add(id);
          counts.push(live.size);
          cursors.push(through);
          if('${fault}' === 'subscription' && cursors.length === 1) throw new Error('lost registration');
          registered.resolve();
        },
        async unsubscribeHistory(id){live.delete(id)}
      };
      const initialized = { db: {$client: {subscribeToTableChanges: () => () => {}}},sessionId:'reader' };
      const reader = driver.makeCommandHistory({
        store: {getState:()=>({status:'ready', initialized}),subscribe:()=>()=>{}},
        connection:()=>driver.connectedHistory(()=>attachment),
        staged:()=>[]
      }).open({limit:1});
      const stop = reader.subscribe(()=>{});
      try {
        await registered.promise;
      } finally {stop()}
      return {cursors,limits,counts,remaining:live.size,failed:!!reader.getSnapshot().error};
    })()`);
    expect(observed).toEqual({
      cursors: fault === 'page' ? [500] : [500, 500],
      counts: fault === 'page' ? [1] : [1, 1],
      remaining: 0,
      limits: [1, 1],
      failed: false,
    });
  }, 15000);
}

test('paging back to an evicted final restores staging evidence without a pending duplicate', async () => {
  await using view = await openHostPage();
  expect(
    await view.evaluate(`(async () => {
  const original = {
    sessionId:'session_a',sessionIndex:1,id:'cmd_a',actorCommandIndex:null,
    stagingOutcome:{completedAt:new Date(10), result:7},outcome:null,
  };
  const final = {...original, actorCommandIndex:1, outcome:{phase:'execution'}};
  delete final.stagingOutcome;
  const initialized = { db: {$client: {subscribeToTableChanges: () => () => {}}},sessionId:'session_a' };
  const attached = Promise.withResolvers();
  const reader=driver.makeCommandHistory({
    store: {getState:()=>({status:'ready', initialized}),subscribe:()=>()=>{}},
    connection:()=>({
      async readHistorySubmissions(){return [original]},
      async readHistoryPage({beforeActorCommandIndex},cached){
        if(cached)return null;
        if(beforeActorCommandIndex===2)return {commands:[final],originals:[original],hasOlder:false};
        return {commands:[final],hasOlder:false};
      },
      subscribeHistory(through,limit,deliver){attached.resolve(deliver);return ()=>{}}
    }),
    staged:()=>[]
  }).open({limit:1});
  const stop=reader.subscribe(()=>{});
  try{
    const deliver=await attached.promise;
    const evicted = Promise.withResolvers();
    const afterDelivery = reader.subscribe(()=>{
      if(reader.getSnapshot().data[0]?.id==='cmd_b')evicted.resolve();
    });
    deliver({...final,id:'cmd_b',actorCommandIndex:2,sessionId:null,sessionIndex:null});
    await evicted.promise;
    afterDelivery();
    const loaded=Promise.withResolvers();
    const off=reader.subscribe(()=>{if(reader.getSnapshot().data.length===2)loaded.resolve()});
    reader.loadOlder();
    await loaded.promise;
    off();
    return reader.getSnapshot().data.map(row=>[row.id,row.stagingOutcome?.result??null]);
  }finally{stop()}
})()
`),
  ).toEqual([
    ['cmd_b', null],
    ['cmd_a', 7],
  ]);
}, 15000);
