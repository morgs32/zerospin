import { env } from 'cloudflare:workers';

import { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';
import { SystemRepo } from '../../src/SystemRepo/SystemRepo.ts';

export class ActorConnectionTestSystemRepo extends SystemRepo {
  async clearAcceptedDevelopmentSpec(): Promise<void> {
    this.db.transaction(tx => {
      tx.delete(this.schema.currentSystemSpec).run();
      tx.delete(this.schema.acceptedSystemSpecs).run();
    });
  }
}

export class ActorConnectionTestServiceChain extends ServiceChain {
  override async executeCommand(
    input: Parameters<ServiceChain['executeCommand']>[0],
  ) {
    const hold = 'session-initializer/hold-execution';
    if (await env.BUCKET.head(hold)) {
      await env.BUCKET.put('session-initializer/execution-entered', '');
      while (await env.BUCKET.head(hold)) await scheduler.wait(10);
    }
    return super.executeCommand(input);
  }

  override async admitExternalContinuation(
    input: Parameters<ServiceChain['admitExternalContinuation']>[0],
  ) {
    if (await env.BUCKET.head('session-initializer/hold-descendant')) {
      await env.BUCKET.put('session-initializer/descendant-entered', '');
      while (await env.BUCKET.head('session-initializer/hold-descendant')) {
        await scheduler.wait(10);
      }
    }
    return super.admitExternalContinuation(input);
  }

  override async admitFromServiceNode(
    input: Parameters<ServiceChain['admitFromServiceNode']>[0],
  ) {
    await env.BUCKET.put('actor-command-admission/' + crypto.randomUUID(), '');
    return super.admitFromServiceNode(input);
  }
}
