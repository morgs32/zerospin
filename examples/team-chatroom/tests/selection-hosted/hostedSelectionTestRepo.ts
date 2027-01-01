import {
  AggregateVersionRepo,
  ServiceVersionRepo,
} from '@zerospin/owner-release-worker/VersionRepos';
import * as Effect from 'effect/Effect';

const heldIndexes = 'test/held-materialization-indexes';

function watchMaterialization({ sql, kv }: DurableObjectStorage) {
  const incarnation = crypto.randomUUID();
  const refused: number[] = [];
  let prepared = false;
  let replay:
    | {
        index: number;
        reached: boolean;
        release: () => void;
        wait: Promise<void>;
      }
    | undefined;
  const exec = sql.exec.bind(sql);
  sql.exec = (statement, ...bindings) => {
    const index = bindings[1];
    if (
      statement.startsWith('insert into "materializationHead"') &&
      typeof index === 'number' &&
      kv.get<number[]>(heldIndexes)?.includes(index)
    ) {
      refused.push(index);
      throw new Error('test selection application held');
    }
    return exec(statement, ...bindings);
  };
  return {
    prepared: () => {
      prepared = true;
    },
    pauseReplayReply(index: number) {
      const { promise, resolve } = Promise.withResolvers<void>();
      replay = { index, reached: false, release: resolve, wait: promise };
    },
    resumeReplayReply() {
      replay?.release();
      replay = undefined;
    },
    async observeReplay<A>(catchup: () => Promise<A>) {
      const barrier = replay;
      const before = refused.length;
      try {
        return await catchup();
      } finally {
        // Observe the actual failed SQLite application while the caller still
        // awaits replay. The pause is outside the receiver's transaction.
        if (barrier && refused.slice(before).includes(barrier.index)) {
          barrier.reached = true;
          await barrier.wait;
        }
      }
    },
    hold: (indexes: number[]) => kv.put(heldIndexes, indexes),
    read: () => ({
      incarnation,
      prepared,
      replayReplyHeld: replay?.reached ?? false,
      refused: [...refused],
      held: kv.get<number[]>(heldIndexes) ?? [],
    }),
  };
}

export class HostedSelectionAggregateRepo extends AggregateVersionRepo {
  readonly #fault = watchMaterialization(this.ctx.storage);

  override onRepoStartup() {
    return super
      .onRepoStartup()
      .pipe(Effect.tap(() => Effect.sync(this.#fault.prepared)));
  }

  override replayCommandsFanoutSubscriber(
    source: Parameters<
      AggregateVersionRepo['replayCommandsFanoutSubscriber']
    >[0],
  ) {
    const subscriber = super.replayCommandsFanoutSubscriber(source);
    const catchup = subscriber.catchup.bind(subscriber);
    subscriber.catchup = index =>
      index === undefined
        ? this.#fault.observeReplay(() => catchup())
        : catchup(index);
    return subscriber;
  }

  pauseReplayReply(index: number) {
    this.#fault.pauseReplayReply(index);
  }

  resumeReplayReply() {
    this.#fault.resumeReplayReply();
  }

  holdMaterialization(indexes: number[]) {
    this.#fault.hold(indexes);
  }

  materializationFaultState() {
    return this.#fault.read();
  }
}

export class HostedSelectionServiceRepo extends ServiceVersionRepo {
  readonly #fault = watchMaterialization(this.ctx.storage);

  override onRepoStartup() {
    return super
      .onRepoStartup()
      .pipe(Effect.tap(() => Effect.sync(this.#fault.prepared)));
  }

  override replayCommandsFanoutSubscriber(
    source: Parameters<ServiceVersionRepo['replayCommandsFanoutSubscriber']>[0],
  ) {
    const subscriber = super.replayCommandsFanoutSubscriber(source);
    const catchup = subscriber.catchup.bind(subscriber);
    subscriber.catchup = index =>
      index === undefined
        ? this.#fault.observeReplay(() => catchup())
        : catchup(index);
    return subscriber;
  }

  pauseReplayReply(index: number) {
    this.#fault.pauseReplayReply(index);
  }

  resumeReplayReply() {
    this.#fault.resumeReplayReply();
  }

  holdMaterialization(indexes: number[]) {
    this.#fault.hold(indexes);
  }

  materializationFaultState() {
    return this.#fault.read();
  }
}
