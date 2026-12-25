import { makeActorApi } from '@zerospin/sdk/server';
import { env, WorkerEntrypoint } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { mailboxV1 } from './mailboxV1.ts';

// oxlint-disable-next-line import/no-default-export -- The fixture runs as an independent Worker.
export default class EmailWorker extends WorkerEntrypoint {
  async deliver(
    mailboxId: string,
    credentials: { token: string },
    references: { deliveryId: string }[],
    afterFirst?: () => Promise<void>,
  ) {
    if ('ZEROSPIN_SECRET_KEY' in env) {
      throw new Error('Email Worker must have no Instance secret');
    }
    const api = makeActorApi({ url: 'https://system.test' });
    const mailbox = api.getAggregateApi(mailboxV1, mailboxId);
    const inbound = mailbox.actors.inboundEmail({ credentials });
    return Effect.runPromise(
      Effect.gen(function* () {
        const results: string[] = [];
        for (const reference of references) {
          const delivered = yield* inbound.receiveEmail(reference).pipe(
            Effect.match({
              onSuccess: outcome => outcome.result._tag,
              onFailure: error => error.code,
            }),
          );
          results.push(delivered);
          if (results.length === 1 && afterFirst) {
            yield* Effect.promise(() => afterFirst());
          }
        }
        return results;
      }),
    );
  }
}
