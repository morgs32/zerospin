import { assert } from 'vitest';

export function observeSessionSocket<Message>(
  response: Response,
  decodeFrame: (data: unknown) => Message,
) {
  const socket = response.webSocket;
  assert(socket);
  const frames: Message[] = [];
  const closed: { code: number; reason: string }[] = [];
  socket.addEventListener('message', event => {
    frames.push(decodeFrame(event.data));
  });
  socket.addEventListener('close', event => {
    closed.push({ code: event.code, reason: event.reason });
  });
  socket.accept();
  return {
    socket,
    frames,
    closed,
    [Symbol.dispose]() {
      if (socket.readyState === WebSocket.OPEN) socket.close();
    },
  };
}
