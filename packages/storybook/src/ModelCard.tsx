import { useLayoutEffect } from 'react';

import { Select } from '@base-ui/react/select';
import {
  Handle,
  Position,
  useUpdateNodeInternals,
  type NodeProps,
} from '@xyflow/react';

import type { IModelCardNode } from './makeModelDiagram.js';

export function ModelCard({ id, data }: NodeProps<IModelCardNode>) {
  const { model, owner, selectVersion, versions } = data;
  const updateHandles = useUpdateNodeInternals();
  useLayoutEffect(() => {
    updateHandles(id);
  }, [id, model, updateHandles]);

  return (
    <article
      className="zs-model-card"
      aria-label={owner + ' / ' + model.modelName}
    >
      <header className="zs-model-heading">
        <h3 title={model.modelName}>{model.modelName}</h3>
        {versions.length === 1 ? (
          <span className="zs-model-version">v{model.version}</span>
        ) : (
          <Select.Root
            value={model.version}
            onValueChange={version => {
              if (version !== null) selectVersion(id, version);
            }}
          >
            <Select.Trigger
              className="zs-model-version nodrag nopan"
              aria-label={owner + ' / ' + model.modelName + ' version'}
            >
              v{model.version}
              <Select.Icon aria-hidden>⌄</Select.Icon>
            </Select.Trigger>
            <Select.Portal>
              <Select.Positioner
                className="zs-model-menu-position"
                sideOffset={4}
              >
                <Select.Popup className="zs-model-menu">
                  {versions.map(version => (
                    <Select.Item
                      key={version}
                      value={version}
                      className="zs-model-option"
                    >
                      <Select.ItemText>v{version}</Select.ItemText>
                    </Select.Item>
                  ))}
                </Select.Popup>
              </Select.Positioner>
            </Select.Portal>
          </Select.Root>
        )}
      </header>
      <table aria-label={model.modelName + ' fields'}>
        <thead>
          <tr>
            <th scope="col">Field</th>
            <th scope="col">Type</th>
            <th scope="col">Nullable</th>
          </tr>
        </thead>
        <tbody>
          {Object.keys(model.propertiesShape).map(name => {
            const field = model.propertiesShape[name]!;
            const reference =
              'references' in field ? field.references : undefined;
            let type = String(field.kind);
            if ('abbreviation' in field) type += '<' + field.abbreviation + '>';
            if ('values' in field) type += ' (' + field.values.join(', ') + ')';
            return (
              <tr key={name}>
                <th scope="row">
                  {name === 'id' && (
                    <Handle
                      type="target"
                      position={Position.Left}
                      id="id"
                      isConnectable={false}
                    />
                  )}
                  <span title={name}>{name}</span>
                </th>
                <td>
                  <span title={type}>{type}</span>
                </td>
                <td>
                  {field.nullable ? 'Yes' : 'No'}
                  {reference && (
                    <Handle
                      type="source"
                      position={Position.Right}
                      id={encodeURIComponent(name)}
                      isConnectable={false}
                    />
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </article>
  );
}
