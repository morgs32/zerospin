import type { Meta, StoryObj } from '@storybook/react-vite';
import { SystemDiagrams } from '@zerospin/system-diagrams';
import { expect, waitFor, within } from 'storybook/test';

import { filteringSystemSpec } from './declarationStoryData.js';
import '@zerospin/system-diagrams/styles.css';

const meta = {
  title: 'Studio/SystemDiagrams',
  component: SystemDiagrams,
  render: args => <SystemDiagrams {...args} />,
  args: {
    systemSpec: filteringSystemSpec,
    navigation: {
      sectionId: 'system-board-aggregate-organization',
      basePath: '',
    },
  },
  parameters: { layout: 'fullscreen' },
  beforeEach: () => {
    const originalUrl = window.location.href;
    const url = new URL(originalUrl);
    url.searchParams.delete('actor');
    url.searchParams.delete('agent');
    url.searchParams.delete('version');
    window.history.replaceState(window.history.state, '', url);
    return () => {
      window.history.replaceState(window.history.state, '', originalUrl);
      window.dispatchEvent(new PopStateEvent('popstate'));
    };
  },
} satisfies Meta<typeof SystemDiagrams>;
export default meta;
type IStory = StoryObj<typeof meta>;

export const Filtering: IStory = {
  play: async ({ canvas, userEvent }) => {
    const link = (name: string) => canvas.getByRole('link', { name });
    const tab = (name: string) => canvas.getByRole('tab', { name });
    const models = within(
      canvas.getByRole('region', { name: 'Models declarations' }),
    );
    const contracts = within(
      canvas.getByRole('region', { name: 'Contracts declarations' }),
    );
    const query = (key: string) =>
      new URLSearchParams(window.location.search).get(key);
    const unfiltered = window.location.search;

    await expect(models.getByText('privateNote')).toBeVisible();
    await userEvent.click(tab('mentor v1'));
    await expect(window.location.search).toBe(unfiltered);
    await expect(models.getByText('privateNote')).toBeVisible();

    await userEvent.click(link('View mentor v1'));
    await expect(query('actor')).toBe('mentor');
    await expect(models.queryByText('privateNote')).not.toBeInTheDocument();
    await expect(models.getByText('displayName')).toBeVisible();
    await expect(contracts.getByText('None declared.')).toBeVisible();
    await expect(link('View administrator v1')).toBeVisible();
    await expect(link('View digestWorker v1')).toBeVisible();

    await userEvent.click(tab('mentor v2'));
    await expect(query('version')).toBe('1');
    await expect(models.queryByText('email')).not.toBeInTheDocument();
    await expect(contracts.getByText('None declared.')).toBeVisible();
    await userEvent.click(link('View mentor v2'));
    await expect(query('version')).toBe('2');
    await expect(models.getByText('email')).toBeVisible();
    await expect(models.queryByText('privateNote')).not.toBeInTheDocument();
    await expect(
      contracts.getByRole('tab', { name: 'updateRoster v2' }),
    ).toBeVisible();
    await expect(
      contracts.queryByRole('tab', { name: 'updateRoster v1' }),
    ).not.toBeInTheDocument();
    await expect(contracts.getByText('message')).toBeVisible();

    await userEvent.click(link('View digestWorker v1'));
    await expect(query('agent')).toBe('digestWorker');
    await expect(query('actor')).toBeNull();
    await expect(models.getByText('digest')).toBeVisible();
    await expect(models.getByText('queuedMessage')).toBeVisible();
    await expect(models.queryByText('roster')).not.toBeInTheDocument();
    await expect(
      contracts.getByRole('tab', { name: 'sendDigest v1' }),
    ).toBeVisible();

    window.history.back();
    await waitFor(() => expect(query('actor')).toBe('mentor'));
    await expect(tab('mentor v2')).toHaveAttribute('aria-selected', 'true');
    await expect(models.getByText('email')).toBeVisible();
    window.history.forward();
    await waitFor(() => expect(query('agent')).toBe('digestWorker'));
    await expect(models.getByText('queuedMessage')).toBeVisible();

    await userEvent.click(link('Clear declaration filter'));
    await expect(window.location.search).toBe(unfiltered);
    await expect(models.getByText('privateNote')).toBeVisible();
    await expect(models.getByText('audit')).toBeVisible();
  },
};

export const Unavailable: IStory = {
  play: async ({ canvas, userEvent, step }) => {
    for (const selection of [
      'actor=mentor&version=99',
      'agent=mentor&version=1',
      'actor=mentor&agent=digestWorker&version=1',
      'actor=mentor&actor=administrator&version=1',
      'agent=digestWorker&agent=digestWorker&version=1',
      'actor=mentor&version=1&version=2',
      'actor=mentor&version=01',
      'actor=mentor&version=9007199254740992',
      'actor=&version=1',
      'actor=mentor',
      'version=1',
    ]) {
      await step(selection, async () => {
        const url = new URL(window.location.href);
        for (const [key, value] of new URLSearchParams(selection)) {
          url.searchParams.append(key, value);
        }
        window.history.pushState(window.history.state, '', url);
        window.dispatchEvent(new PopStateEvent('popstate'));
        await expect(
          await canvas.findByText('Selection unavailable'),
        ).toBeVisible();
        for (const name of ['Models declarations', 'Contracts declarations']) {
          const column = canvas.getByRole('region', { name });
          await expect(column).toHaveTextContent(/^None declared\.$/);
        }

        await userEvent.click(
          canvas.getByRole('link', { name: 'Clear declaration filter' }),
        );
        await expect(canvas.getByText('audit')).toBeVisible();
      });
    }
  },
};

export const Empty: IStory = {
  args: {
    systemSpec: { ...filteringSystemSpec, aggregates: {} },
    navigation: { sectionId: undefined, basePath: '' },
  },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText('No aggregates or services declared.'),
    ).toBeVisible();
    await expect(
      canvas.queryByRole('link', { name: /^View / }),
    ).not.toBeInTheDocument();
  },
};
