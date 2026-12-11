import type { Meta, StoryObj } from '@storybook/react-vite';

import { ModelDiagram } from './ModelDiagram.js';
import { useModelSpec } from './useModelSpec.js';

import '@xyflow/react/dist/style.css';

import './styles.css';

function ModelsStory() {
  const { data, error } = useModelSpec();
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
