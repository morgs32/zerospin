import { connect, inspect, prepare } from '../aggregate-host.browser';
import * as bundledWorker from '../aggregate-host.worker?sharedworker&url';

export async function retainIncrement() {
  const prepared = await prepare(crypto.randomUUID());
  const client = await connect(prepared, bundledWorker.default);
  try {
    await client.retain(1);
  } finally {
    await client.close();
  }
  return inspect(prepared);
}
