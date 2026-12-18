import type { Preview } from '@storybook/nextjs-vite';
import '#/styles.css';

const preview: Preview = {
  decorators: [
    Story => {
      document.documentElement.classList.add('fragment-appearance');
      return Story();
    },
  ],
};

// oxlint-disable-next-line import/no-default-export -- Storybook loads the default preview export.
export default preview;
