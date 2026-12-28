import { mapValues } from 'es-toolkit';

import type { IAnyAggregateRelease } from '../../../aggregate/types.ts';
import { getAggregateSelectionImport } from '../../../models/importAggregateSelection.ts';
import { getServiceSelectionImport } from '../../../models/importServiceSelection.ts';
import type { IModel } from '../../../models/types.ts';
import type { IAnyServiceRelease } from '../../../service/types.ts';
import type { ISystem } from '../../types.ts';

/** Consumers pin one exact publication per namespace, including every exposed model. */
export function validateSelectionPublications(system: ISystem) {
  mapValues(system.services, registry =>
    mapValues(registry.releases, service => {
      const namespaces = new Map<
        string,
        { release: object; actorName: string }
      >();
      mapValues(service.models, (model, name) => {
        const source = getAggregateSelectionImport(model);
        if (!source) return;
        const release =
          system.aggregates[source.aggregate.name]?.releases[
            source.aggregateVersion
          ];
        if (release?.definition !== source.aggregate) {
          throw new Error(
            `Service import ${name} requires the exact registered Aggregate ${source.aggregate.name}@${source.aggregateVersion}`,
          );
        }
        validateSelection({
          release,
          consumer: service,
          source,
          name,
          namespaces,
          getImport: getAggregateSelectionImport,
        });
      });
    }),
  );
  mapValues(system.aggregates, registry =>
    mapValues(registry.releases, aggregate => {
      const namespaces = new Map<
        string,
        { release: object; actorName: string }
      >();
      mapValues(aggregate.models, (model, name) => {
        const source = getServiceSelectionImport(model);
        if (!source) return;
        const release =
          system.services[source.service.name]?.releases[source.serviceVersion];
        if (release?.definition !== source.service) {
          throw new Error(
            `Aggregate import ${name} requires the exact registered Service ${source.service.name}@${source.serviceVersion}`,
          );
        }
        validateSelection({
          release,
          consumer: aggregate,
          source,
          name,
          namespaces,
          getImport: getServiceSelectionImport,
        });
      });
    }),
  );
}

function validateSelection(props: {
  release: IAnyAggregateRelease | IAnyServiceRelease;
  consumer: IAnyAggregateRelease | IAnyServiceRelease;
  source: {
    actorName: string;
    actorVersion: number;
    namespace: string;
    model: IModel;
  };
  name: string;
  namespaces: Map<string, { release: object; actorName: string }>;
  getImport(model: IModel): { namespace: string } | undefined;
}) {
  const { release, consumer, source, name, namespaces, getImport } = props;
  const { actorName, actorVersion, namespace } = source;
  const actor = release.actors[actorName];
  const exposed = actor?.publication?.exposedModels;
  if (
    !exposed ||
    actor.version !== actorVersion ||
    exposed[name] !== source.model
  ) {
    throw new Error(
      `Import ${name} requires the exact ${release.name}@${release.version}.${actorName}@${actorVersion} selection`,
    );
  }
  const previous = namespaces.get(namespace);
  if (
    previous &&
    (previous.release !== release || previous.actorName !== actorName)
  ) {
    throw new Error(`Conflicting selection namespace ${namespace}`);
  }
  namespaces.set(namespace, { release, actorName });
  for (const key of Object.keys(exposed)) {
    const imported = consumer.models[key];
    if (!imported || getImport(imported)?.namespace !== namespace) {
      throw new Error(
        `Import ${namespace} must include the whole ${actorName} selection`,
      );
    }
  }
}
