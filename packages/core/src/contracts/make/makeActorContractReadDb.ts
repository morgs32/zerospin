import type { Query } from 'drizzle-orm';
import { durableSQLiteCodecs } from 'drizzle-orm/durable-sqlite/codecs';
import { SQLiteDialect } from 'drizzle-orm/sqlite-core/dialect';
import {
  SQLiteRelationalQuery,
  type SQLiteRelationalQueryHKT,
} from 'drizzle-orm/sqlite-core/query-builders/query';
import { SQLiteSession } from 'drizzle-orm/sqlite-core/session';
import { mapValues } from 'es-toolkit';

import { actorOwnerModels } from '../../actor/actorOwnerModels.ts';
import { bindDatabaseDefinition } from '../../drizzle/definition/bindDatabaseDefinition.ts';
import { renderDrizzleRelations } from '../../drizzle/definition/renderDrizzleRelations.ts';
import { renderDrizzleSchemas } from '../../drizzle/definition/renderDrizzleSchemas.ts';
import type { IDb } from '../../drizzle/types.ts';
import type {
  IAnyQueryDbVersion,
  ISelection,
} from '../../models/make/makeQueryDbVersion.ts';
import {
  resourceTable,
  type IModelSources,
} from '../../models/selectionModels.ts';
import type { IAnyModels } from '../../models/types.ts';
import {
  makeProjectedReadModels,
  type IReadProjections,
} from '../readProjection.ts';

import { scopeContractReadDb } from './makeContractReadDb.ts';

class ActorReadSession extends SQLiteSession {
  prepareQuery(): never {
    throw new Error(
      'Actor read queries execute through the owning transaction',
    );
  }
}

/** Preserve Drizzle's compiled codecs and relational mapping when reading actor CTEs. */
class ActorReadQuery extends SQLiteRelationalQuery<
  SQLiteRelationalQueryHKT,
  unknown
> {
  private readonly queryMode: string;

  constructor(...args: ConstructorParameters<typeof SQLiteRelationalQuery>) {
    super(...args);
    this.queryMode = args[7];
  }

  prepareRead(db: Pick<IDb, '_'>, visible: Query) {
    const { query, builtQuery } = this._toSQL();
    const compiled: Query = {
      ...builtQuery,
      sql: `${visible.sql} ${builtQuery.sql}`,
      params: [...visible.params, ...builtQuery.params],
    };
    const mapper = this.dialect.mapperGenerators.relationalRows({
      isFirst: this.queryMode === 'first',
      parseJson: true,
      parseJsonIfString: false,
      rootJsonMappers: false,
      selection: query.selection,
      arrayModeRoot: true,
    });
    const prepared = db._.session.prepareQuery(
      compiled,
      'arrays',
      false,
      'all',
      mapper,
    );
    return () => prepared.all();
  }
}

/** Shared guards and programs read selected rows and declared fields in the owning transaction. */
export function makeActorContractReadDb(
  props: IModelSources & {
    db: Pick<IDb, '_'>;
    actor: {
      db: IAnyQueryDbVersion;
      ownedModels?: IAnyModels;
      capturedSelections: Readonly<Record<string, ISelection>>;
    };
    models: IReadProjections;
    identity: Readonly<Record<string, unknown>>;
  },
) {
  const { db, actor, identity, models, aggregateModels, serviceModels } = props;
  // A Session-eligible grant already fits its exposure. A direct-only grant
  // may require private fields. Both read exactly the contract projection.
  const projected = makeProjectedReadModels(models);
  const dialect = new SQLiteDialect({ codecs: durableSQLiteCodecs });
  const physicalNames = new Set(
    Object.values(actor.db.config.definition.tables).map(table =>
      table.physicalName.toLowerCase(),
    ),
  );
  const names = mapValues(projected, (_model, name) => {
    let alias = `__actor_visible_${String(name)}`;
    while (physicalNames.has(alias.toLowerCase())) alias = `_${alias}`;
    physicalNames.add(alias.toLowerCase());
    return alias;
  });
  const definition = bindDatabaseDefinition(
    mapValues(projected, model => resourceTable(props, model)),
    { physicalTableNames: names, projectedModels: actorOwnerModels(actor) },
  );
  const schemas = renderDrizzleSchemas(definition, true);
  const relations = renderDrizzleRelations(definition, schemas);
  const session = new ActorReadSession(dialect);
  // A declared model can be unused on this branch. Bind only this read's
  // root and nested relations, so unrelated historical facts stay unresolved.
  function visibleRows(root: string, related: ReadonlySet<string>): Query {
    const selections = Array.from(new Set([root, ...related]), name => {
      const model = projected[name];
      const selection = actor.capturedSelections[name];
      if (!model || !selection) {
        throw new Error(`Missing Actor selection for ${name}`);
      }
      const columns = Object.keys(model.table.shape)
        .map(column => dialect.escapeName(column))
        .join(', ');
      // Keep the Actor's ordering and limit inside the selection. The outer
      // contract query can only filter or reorder the rows it receives.
      const selected = selection.bind(identity);
      return {
        sql: `${dialect.escapeName(names[name]!)} as (select ${columns} from (${selected.sql}))`,
        params: selected.params,
      };
    });
    return {
      sql: `with ${selections.map(selection => selection.sql).join(', ')}`,
      params: selections.flatMap(selection => selection.params),
    };
  }
  return scopeContractReadDb(
    {
      db,
      aggregateModels,
      serviceModels,
      aggregateResults: undefined,
      prepareRead: (model, options, first, related) => {
        const relation = relations[model.modelName];
        if (relation === undefined) {
          throw new Error(`Missing actor model query ${model.modelName}`);
        }
        const query = new ActorReadQuery(
          'sync',
          relations,
          relation.table,
          relation,
          dialect,
          session,
          options,
          first ? 'first' : 'many',
          true,
        );
        const visible = visibleRows(model.modelName, related);
        return query.prepareRead(db, visible);
      },
    },
    projected,
  );
}
