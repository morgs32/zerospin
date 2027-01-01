import {
  ServiceSocketServerMessageSchema,
  type IServiceSocketServerMessage,
} from '@zerospin/core/serviceSession/ServiceSocketProtocolSchema';
import * as Schema from 'effect/Schema';
import { expect } from 'vitest';

const decodeFrame = Schema.decodeUnknownSync(
  Schema.fromJsonString(ServiceSocketServerMessageSchema),
);

export async function observeServiceRecovery(
  response: Response,
  nodeId: string,
) {
  const socket = response.webSocket;
  if (!socket) throw new Error('Expected a Service Session WebSocket');
  const frames: IServiceSocketServerMessage[] = [];
  const closed: CloseEvent[] = [];
  socket.addEventListener('message', event => {
    const frame = decodeFrame(event.data, { onExcessProperty: 'error' });
    frames.push(frame);
    if (frame.type === 'ready') {
      socket.send(JSON.stringify({ type: 'resume', nodeId }));
    }
  });
  socket.addEventListener('close', event => {
    closed.push(event);
  });
  socket.accept();
  const timeout = { timeout: 6000 };
  const checkpoint = () =>
    frames.findLast(frame => frame.type === 'recovery-required');
  await expect
    .poll(() => checkpoint() ?? closed[0], timeout)
    .toMatchObject({
      type: 'recovery-required',
    });
  return {
    async readPushResolutions(through: number) {
      await expect
        .poll(() => checkpoint()?.serviceIndex, timeout)
        .toBeGreaterThanOrEqual(through);
      const offset = frames.length;
      socket.send(
        JSON.stringify({
          type: 'readPushResolutions',
          afterPushIndex: 0,
          through,
        }),
      );
      const page = () =>
        frames.slice(offset).find(frame => frame.type === 'pushResolutions')
          ?.page;
      await expect.poll(page, timeout).toBeDefined();
      return page()!.resolutions;
    },
    [Symbol.dispose]: () => socket.close(),
  };
}
