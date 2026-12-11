import { useSyncExternalStore } from 'react';

import type { Meta, StoryObj } from '@storybook/react-vite';
import initialState from 'virtual:zerospin-storybook-models';

import { ModelDiagram } from './ModelDiagram.js';

import '@xyflow/react/dist/style.css';

import './styles.css';

let state = initialState;
const listeners = new Set<() => void>();
if (import.meta.hot) {
  import.meta.hot.accept('virtual:zerospin-storybook-models', updated => {
    if (!updated) return;
    state = updated.default;
    listeners.forEach(listener => listener());
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function ModelsStory() {
  const { data, error } = useSyncExternalStore(subscribe, () => state);
  return (
    <main className="zs-model-canvas">
      {data && <ModelDiagram data={data} />}
      {error !== null && (
        <div className="zs-model-message zs-model-error" role="alert">
          {data && <strong>Showing previous spec</strong>}
          <pre>{error}</pre>
        </div>
      )}
    </main>
  );
}

const meta = {
  title: 'Zerospin',
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
export const Models: StoryObj = { render: ModelsStory };
