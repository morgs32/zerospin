import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import type { ISelectionInput } from '@zerospin/core/models/selectionInput';
import { env } from 'cloudflare:workers';

import { AggregateChain } from '../../src/AggregateChain/AggregateChain.ts';
import { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';
import { SystemRepo } from '../../src/SystemRepo/SystemRepo.ts';

// The scenarios enroll each subscriber explicitly, including a late Search.
// Keep the catalog's background enrollment alarm out of those schedules.
export class SelectionSystemRepo extends SystemRepo {
  constructor(ctx: DurableObjectState, workerEnv: Cloudflare.Env) {
    super(ctx, workerEnv);
    const setAlarm = ctx.storage.setAlarm.bind(ctx.storage);
    ctx.storage.setAlarm = () => setAlarm(Date.UTC(2100, 0));
  }
}

// Interrupt the return trip after durable admission.
async function interceptReply(
  input: ISelectionInput,
  assignment: { binding: ISelectionBinding },
) {
  const { serviceName, aggregateId } = assignment.binding;
  const key = `${serviceName}/${aggregateId}/${input._tag}/${input.sourceIndex}`;
  const record = JSON.stringify({ input, assignment });
  const mode = await env.BUCKET.head(key + '/lose');
  if (!mode) {
    await env.BUCKET.put(key + '/replied', record);
    return;
  }
  await env.BUCKET.put(key + '/admitted', record);
  while (await env.BUCKET.head(key + '/hold')) await scheduler.wait(20);
  await env.BUCKET.delete(key + '/lose');
  throw new Error('Lost selection delivery reply');
}

export class DirectoryServiceChain extends ServiceChain {
  override async admitAggregateSelection(
    props: Parameters<ServiceChain['admitAggregateSelection']>[0],
  ) {
    const reply = await super.admitAggregateSelection(props);
    if (reply.result._tag === 'Success') {
      for (const [index, assignment] of reply.result.success.entries()) {
        await interceptReply(props.inputs[index]!, assignment);
      }
    }
    return reply;
  }
}

export class ProfileAggregateChain extends AggregateChain {
  override async admitServiceSelection(
    props: Parameters<AggregateChain['admitServiceSelection']>[0],
  ) {
    const reply = await super.admitServiceSelection(props);
    if (reply.result._tag === 'Success') {
      for (const [index, assignment] of reply.result.success.entries()) {
        await interceptReply(props.inputs[index]!, assignment);
      }
    }
    return reply;
  }
}
