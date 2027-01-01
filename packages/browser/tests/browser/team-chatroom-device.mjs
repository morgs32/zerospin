import * as Bun from 'bun';

const [url] = process.argv.slice(2);
// A separate Bun process gives this device its own Chromium storage and SharedWorker.
await using view = new Bun.WebView({
  backend: { type: 'chrome', url: false, argv: ['--allow-insecure-localhost'] },
});
process.once('SIGTERM', () => {
  view.close();
  process.exit(143);
});
using _deadline = setTimeout(() => view.close(), 240_000);

function nextCommand(expected) {
  return new Promise((resolve, reject) => {
    process.once('message', command => {
      if (command === expected) resolve();
      else reject(new Error('Expected Team device command ' + expected));
    });
  });
}

await view.navigate(url);
try {
  await view.evaluate(
    'import("./team-chatroom.driver.js").then(module => module.open("moderator", "bob-renewed")).then(actor => { globalThis.held = actor; })',
  );
} catch (cause) {
  throw new Error('The second Team browser could not open', { cause });
}
const opened = await view.evaluate('held.readWhen(() => true)');
const prepare = nextCommand('prepare');
process.send({ phase: 'opened', snapshot: opened });

await prepare;
const at100 = await view.evaluate('held.readWhen(s => s.aggregateIndex===100)');
await view.evaluate('held.network("offline")');
const hold = nextCommand('hold');
process.send({ phase: 'prepared', snapshot: at100 });

await hold;
await view.evaluate('held.holdResourceContinuation()');
await view.evaluate('held.resumeNetwork()');
await view.evaluate('held.waitForHeldPage()');
const partial = await view.evaluate(
  'held.readWhen(s => s.aggregateIndex===100)',
);
const release = nextCommand('release');
process.send({ phase: 'partial', snapshot: partial });

await release;
await view.evaluate('held.releaseResourceContinuation()');
const completed = await view.evaluate(
  'held.readWhen(s => s.aggregateIndex===501 && s.synchronization==="online")',
);
const submissions = await view.evaluate(
  'held.session.readSubmissions({limit:2})',
);
await view.evaluate('held.dispose()');
const finish = nextCommand('finish');
process.send({ phase: 'completed', snapshot: completed, submissions });

await finish;
process.disconnect();
