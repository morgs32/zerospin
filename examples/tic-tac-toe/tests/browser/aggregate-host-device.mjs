import * as Bun from 'bun';

// Bun.WebViews in the main test share storage like tabs. Keep the second
// device's producer offline in a different profile until the first reopens.
const [url, id] = process.argv.slice(2);
await using view = new Bun.WebView({
  backend: { type: 'chrome', url: false, argv: ['--allow-insecure-localhost'] },
});
using _deadline = setTimeout(() => view.close(), 60000);
await view.navigate(url);
await view.evaluate(`import('./aggregate-host.driver.js').then(async driver=>{
  globalThis.driver=driver;
  globalThis.prepared=await driver.queueOffline("${id}");
})`);
const regrant = Promise.withResolvers();
process.once('message', message => regrant.resolve(message));
process.send('queued');
if (
  (await regrant.promise) !== 'regranted' ||
  !(await view.evaluate('driver.resumeAfterRegrant(prepared)'))
) {
  throw new Error(
    'The device that missed denial lost its queued producer position',
  );
}
process.disconnect();
