import { AggregateVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';

const heldIndexes = 'test/held-materialization-indexes';

export class HostedSelectionAggregateRepo extends AggregateVersionRepo {
  readonly #incarnation = crypto.randomUUID();
  readonly #refused = new Set<number>();

  constructor(ctx: DurableObjectState, workerEnv: Cloudflare.Env) {
    super(ctx, workerEnv);
    const { sql, kv } = ctx.storage;
    const exec = sql.exec.bind(sql);
    sql.exec = (statement, ...bindings) => {
      const index = bindings[1];
      if (
        statement.startsWith('insert into "materializationHead"') &&
        typeof index === 'number' &&
        kv.get<number[]>(heldIndexes)?.includes(index)
      ) {
        this.#refused.add(index);
        throw new Error('test selection application held');
      }
      return exec(statement, ...bindings);
    };
  }

  holdMaterialization(indexes: number[]) {
    this.ctx.storage.kv.put(heldIndexes, indexes);
  }

  materializationFaultState() {
    return { incarnation: this.#incarnation, refused: [...this.#refused] };
  }

  evictForHostedTest() {
    this.ctx.abort('test consumer eviction');
  }
}
