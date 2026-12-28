import type { Preview } from '@storybook/react-vite';
import { ZerospinDevtoolsLoader } from '@zerospin/react/ZerospinDevtoolsLoader';

export const decorators: Preview['decorators'] = [
  Story => (
    <>
      <Story />
      <ZerospinDevtoolsLoader />
    </>
  ),
];
