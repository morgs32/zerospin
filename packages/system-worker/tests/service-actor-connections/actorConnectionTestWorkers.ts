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
  override async admitFromServiceNode(
    input: Parameters<ServiceChain['admitFromServiceNode']>[0],
  ) {
    await env.BUCKET.put('actor-command-admission/' + crypto.randomUUID(), '');
    return super.admitFromServiceNode(input);
  }
}
