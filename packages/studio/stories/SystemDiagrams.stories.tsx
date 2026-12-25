import { useLayoutEffect, type ReactNode } from 'react';

import type { Meta, StoryObj } from '@storybook/react-vite';
import { SystemDiagrams } from '@zerospin/system-diagrams';

import { filteringSystemSpec } from './declarationStoryData.js';
import '@zerospin/system-diagrams/styles.css';

function DeclarationLocation({
  selection,
  children,
}: {
  selection: string | undefined;
  children: ReactNode;
}) {
  useLayoutEffect(() => {
    const original = window.location.href;
    const url = new URL(original);
    for (const key of ['actor', 'agent', 'version']) {
      url.searchParams.delete(key);
    }
    for (const [key, value] of new URLSearchParams(selection)) {
      url.searchParams.append(key, value);
    }
    window.history.replaceState(window.history.state, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
    return () => {
      window.history.replaceState(window.history.state, '', original);
      window.dispatchEvent(new PopStateEvent('popstate'));
    };
  }, [selection]);

  return children;
}

const meta = {
  title: 'Studio/SystemDiagrams',
  component: SystemDiagrams,
  decorators: [
    (Story, { parameters }) => (
      <DeclarationLocation selection={parameters.declarationSelection}>
        <Story />
      </DeclarationLocation>
    ),
  ],
  args: {
    systemSpec: filteringSystemSpec,
    navigation: {
      sectionId: 'system-board-aggregate-organization',
      basePath: '',
    },
  },
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof SystemDiagrams>;
export default meta;
type IStory = StoryObj<typeof meta>;

export const Filtering: IStory = {};

export const Mentor: IStory = {
  parameters: { declarationSelection: 'actor=mentor&version=2' },
};

export const DigestWorker: IStory = {
  parameters: { declarationSelection: 'agent=digestWorker&version=1' },
};

export const Unavailable: IStory = {
  parameters: { declarationSelection: 'actor=mentor&version=99' },
};

export const Empty: IStory = {
  args: {
    systemSpec: { ...filteringSystemSpec, aggregates: {} },
    navigation: { sectionId: undefined, basePath: '' },
  },
};
