import { expect, test } from '@playwright/test';

test('retains a staged increment while the authoritative counter stays at zero', async ({
  page,
}) => {
  await page.goto(process.env.AGGREGATE_HOST_URL!);
  const { commands, resources } = await page.evaluate(async () => {
    const { prepare, connect, inspect, workerUrl } =
      await import('./aggregate-host.driver.ts');
    const prepared = await prepare('playwright');
    const client = await connect(prepared, workerUrl);
    try {
      await client.retain(1);
    } finally {
      await client.close();
    }
    return inspect(prepared);
  });

  expect(commands).toHaveLength(1);
  const [nodeIndex, , , , pushIndex, commandName] = commands[0]!;
  expect({ nodeIndex, pushIndex, commandName }).toEqual({
    nodeIndex: 1,
    pushIndex: 1,
    commandName: 'increment',
  });
  expect(resources).toEqual([
    ['cnt_host', expect.anything(), expect.anything(), 0],
  ]);
});
