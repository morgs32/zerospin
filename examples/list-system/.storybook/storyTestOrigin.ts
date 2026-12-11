export const storybookUrl = new URL('https://list-system.zerospin.localhost');
export const cliVitestPort = 12060;
export const storybookVitestPort = 12061;
export const storyTestProxyPath = '/__vitest_proxy_ready__';
export const storyTestCookie = {
  name: 'list-system-story-test',
  domain: storybookUrl.hostname,
  path: '/',
  expires: -1,
  httpOnly: true,
  secure: true,
  sameSite: 'Lax' as const,
};
