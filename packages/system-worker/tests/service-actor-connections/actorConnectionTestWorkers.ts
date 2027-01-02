import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { getServiceVersionChain } from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';
import { SystemRepo } from '../../src/SystemRepo/SystemRepo.ts';

export async function waitForInitializerTestRelease(
  phase: 'execution' | 'descendant',
): Promise<void> {
  const control = `session-initializer/hold-${phase}`;
  const read = async () => (await env.BUCKET.get(control))?.text();
  if ((await read()) !== 'hold') return;

  await env.BUCKET.put(`session-initializer/${phase}-entered`, '');
  const deadline = Date.now() + 10_000;
  for (;;) {
    const state = await read();
    if (state === 'release') return;
    if (state !== 'hold' || Date.now() >= deadline) {
      throw new Error(`Service initializer test did not release ${phase}`);
    }
    await scheduler.wait(10);
  }
}

export class ActorConnectionTestSystemRepo extends SystemRepo {
  async readServiceActorSubscriptionProgress(key: {
    systemId: string;
    serviceName: string;
    serviceVersion: number;
    actorName: string;
    identityKey: string;
  }) {
    const chain = await Effect.runPromise(getServiceVersionChain({ key }));
    const { result } = await chain.getRepoTableRows({
      tableName: 'actorVersionRepoFanoutSubscribers',
    });
    if (result._tag === 'Failure') throw result.failure;
    return result.success.rows
      .filter(
        row =>
          row.actorName === key.actorName &&
          row.identityKey === key.identityKey,
      )
      .map(row => row.acknowledgedServiceIndex);
  }

  async clearAcceptedDevelopmentSpec(): Promise<void> {
    this.db.transaction(tx => {
      tx.delete(this.schema.currentSystemSpec).run();
      tx.delete(this.schema.acceptedSystemSpecs).run();
    });
  }
}

export class ActorConnectionTestServiceChain extends ServiceChain {
  override async admitExternalContinuation(
    input: Parameters<ServiceChain['admitExternalContinuation']>[0],
  ) {
    await waitForInitializerTestRelease('descendant');
    return super.admitExternalContinuation(input);
  }

  override async admitFromServiceNode(
    input: Parameters<ServiceChain['admitFromServiceNode']>[0],
  ) {
    await env.BUCKET.put('actor-command-admission/' + crypto.randomUUID(), '');
    return super.admitFromServiceNode(input);
  }
}
