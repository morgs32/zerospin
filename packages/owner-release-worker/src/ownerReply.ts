import type { IResult } from '@zerospin/error';

/** The DO reply owns an RPC disposer. Send only its domain result and telemetry. */
export async function ownerReply<R, T>(
  call: Promise<{ result: R; telemetry: T } & Disposable>,
) {
  using reply = await call;
  return { result: reply.result, telemetry: reply.telemetry };
}

/** Copy only the direct result fields before disposing the DO reply. */
export async function ownerReadResult(
  call: Promise<IResult & Disposable>,
): Promise<IResult> {
  using result = await call;
  return result._tag === 'Success'
    ? { _tag: 'Success', success: result.success }
    : { _tag: 'Failure', failure: result.failure };
}
