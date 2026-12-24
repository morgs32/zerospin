/** The DO reply owns an RPC disposer. Send only its domain result and telemetry. */
export async function ownerReply<R, T>(
  call: Promise<{ result: R; telemetry: T } & Disposable>,
) {
  using reply = await call;
  return { result: reply.result, telemetry: reply.telemetry };
}
