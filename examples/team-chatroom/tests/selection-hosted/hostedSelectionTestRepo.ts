import {
  AggregateVersionRepo,
  ServiceVersionRepo,
} from '@zerospin/owner-release-worker/VersionRepos';

const heldIndexes = 'test/held-materialization-indexes';

function watchMaterialization({ sql, kv }: DurableObjectStorage) {
  const incarnation = crypto.randomUUID();
  const refused = new Set<number>();
  const exec = sql.exec.bind(sql);
  sql.exec = (statement, ...bindings) => {
    const index = bindings[1];
    if (
      statement.startsWith('insert into "materializationHead"') &&
      typeof index === 'number' &&
      kv.get<number[]>(heldIndexes)?.includes(index)
    ) {
      refused.add(index);
      throw new Error('test selection application held');
    }
    return exec(statement, ...bindings);
  };
  return {
    hold: (indexes: number[]) => kv.put(heldIndexes, indexes),
    read: () => ({
      incarnation,
      refused: [...refused],
      held: kv.get<number[]>(heldIndexes) ?? [],
    }),
  };
}

export class HostedSelectionAggregateRepo extends AggregateVersionRepo {
  readonly #fault = watchMaterialization(this.ctx.storage);

  holdMaterialization(indexes: number[]) {
    this.#fault.hold(indexes);
  }

  materializationFaultState() {
    return this.#fault.read();
  }
}

export class HostedSelectionServiceRepo extends ServiceVersionRepo {
  readonly #fault = watchMaterialization(this.ctx.storage);

  holdMaterialization(indexes: number[]) {
    this.#fault.hold(indexes);
  }

  materializationFaultState() {
    return this.#fault.read();
  }
}
