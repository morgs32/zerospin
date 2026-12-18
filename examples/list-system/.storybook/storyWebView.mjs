import * as Bun from 'bun';

// The routing cookie sends this tab to the correct CLI or Storybook-panel Vitest session.
const [url, cookie] = process.argv.slice(2);
const view = new Bun.WebView({
  backend: {
    type: 'chrome',
    url: false,
    argv: ['--allow-insecure-localhost'],
  },
});
process.once('disconnect', () => view.close());
try {
  await view.navigate('about:blank');
  const { success } = await view.cdp('Network.setCookie', JSON.parse(cookie));
  if (!success) {
    throw new Error('Chromium rejected the Storybook test routing cookie.');
  }
  process.on('message', async ({ id, width, height }) => {
    try {
      await view.resize(width, height);
      process.send({ id });
    } catch (error) {
      process.send({ id, error: String(error) });
    }
  });
  await view.navigate(url);
  process.send('ready');
} catch (error) {
  view.close();
  throw error;
}
