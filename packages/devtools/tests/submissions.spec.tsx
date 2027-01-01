// @vitest-environment jsdom

import { act } from 'react';

import type {
  ISubmission,
  ISubmissionRequest,
} from '@zerospin/core/submission/types';
import { useSubmissions } from '@zerospin/devtools/useSubmissions';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';

it('restarts paging after an attachment changes and discards an older in-flight page', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  onTestFinished(async () => {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  const first = {
    db: { $client: { subscribeToTableChanges: () => () => {} } },
  };
  const second = { ...first };
  let attached = first;
  const oldPage = Promise.withResolvers<readonly ISubmission[]>();
  const subscription = new Set<() => void>();
  const row = (pushIndex: number): ISubmission => ({
    pushIndex,
    commandName: 'post',
    contractVersion: 1,
    actorName: 'editor',
    actorVersion: 1,
    payload: {},
    id: null,
    sessionId: null,
    sessionIndex: null,
    stagingOutcome: null,
    outcome: null,
  });
  const readSubmissions = vi.fn(
    async ({ beforePushIndex }: ISubmissionRequest) => {
      if (attached === second) return [row(1)];
      return beforePushIndex === undefined ? [row(100)] : oldPage.promise;
    },
  );
  const reader = {
    readSubmissions,
    subscribe(listener: () => void) {
      subscription.add(listener);
      return () => {
        subscription.delete(listener);
      };
    },
    getAttachment: () => attached,
    limit: 1,
  };
  function Reader() {
    const submissions = useSubmissions(reader);
    return (
      <>
        <output>
          {submissions.data.map(command => command.pushIndex).join(',')}
        </output>
        <button type="button" onClick={submissions.loadOlder}>
          Older submissions
        </button>
      </>
    );
  }
  await act(() => root.render(<Reader />));
  expect(container.querySelector('output')?.textContent).toBe('100');
  await act(() => container.querySelector('button')!.click());
  expect(readSubmissions).toHaveBeenLastCalledWith({
    limit: 1,
    beforePushIndex: 100,
  });
  await act(() => {
    attached = second;
    for (const notify of subscription) notify();
  });
  expect(readSubmissions).toHaveBeenLastCalledWith({ limit: 1 });
  expect(container.querySelector('output')?.textContent).toBe('1');
  await act(() => {
    oldPage.resolve([row(99)]);
  });
  expect(container.querySelector('output')?.textContent).toBe('1');
});
