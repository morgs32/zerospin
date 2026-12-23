import { BrowserCommandSchema } from '@zerospin/core/contracts/BrowserCommandSchema';
import * as Schema from 'effect/Schema';

const decodeFrame = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.String,
      commands: Schema.optionalKey(Schema.Array(BrowserCommandSchema)),
    }),
  ),
);

export async function observeSessionCommands(
  response: Response,
  resume: {
    nodeId: string;
    dispositionChainHash: string;
  } & ({ aggregateIndex: number } | { serviceIndex: number }),
) {
  const socket = response.webSocket;
  if (!socket) throw new Error('Expected a Session WebSocket');
  const commands: (typeof BrowserCommandSchema.Type)[] = [];
  const resumed = Promise.withResolvers<void>();
  socket.addEventListener('message', event => {
    const frame = decodeFrame(event.data);
    if (frame.type === 'ready') {
      socket.send(
        JSON.stringify({ type: 'resume', outcomeIndex: 0, ...resume }),
      );
    }
    if (frame.commands) commands.push(...frame.commands);
    if (frame.type === 'replay-complete') resumed.resolve();
  });
  socket.addEventListener('close', () =>
    resumed.reject(new Error('Session closed before replay completed')),
  );
  socket.accept();
  await resumed.promise;
  return { commands, [Symbol.dispose]: () => socket.close() };
}
