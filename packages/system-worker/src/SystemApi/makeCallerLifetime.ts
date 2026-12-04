/** A byte stream carries the authenticated caller's lifetime across the native Chain RPC. */
export function makeCallerLifetime(signal: AbortSignal) {
  let close: (() => void) | undefined;
  function end() {
    signal.removeEventListener('abort', end);
    close?.();
    close = undefined;
  }
  const stream = new ReadableStream<Uint8Array>({
    type: 'bytes',
    start(controller) {
      close = () => controller.close();
      if (signal.aborted) end();
      else signal.addEventListener('abort', end, { once: true });
    },
    cancel() {
      close = undefined;
      end();
    },
  });
  return { stream, [Symbol.dispose]: end };
}
