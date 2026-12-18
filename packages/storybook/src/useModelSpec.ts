import { useSyncExternalStore } from 'react';

import initialState from 'virtual:zerospin-storybook-models';

import type { IModelDiagramState } from './modelData.js';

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

export function useModelSpec(): IModelDiagramState {
  return useSyncExternalStore(subscribe, () => state);
}
