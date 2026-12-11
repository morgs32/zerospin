import type { XYPosition } from '@xyflow/react';
import { STORY_CHANGED } from 'storybook/internal/core-events';
import { getChannel } from 'storybook/preview-api';

interface IModelStoryLayout {
  versions: ReadonlyMap<string, number>;
  positions: ReadonlyMap<string, XYPosition>;
}

const initial: IModelStoryLayout = {
  versions: new Map(),
  positions: new Map(),
};
let layout = initial;
const listeners = new Set<() => void>();

function update(next: IModelStoryLayout) {
  // Storybook can remount React during HMR. Only leaving the selected story ends its layout.
  if (layout === initial) {
    getChannel()?.once(STORY_CHANGED, () => update(initial));
  }
  layout = next;
  listeners.forEach(listener => listener());
}

export const modelStoryLayout = {
  getSnapshot: () => layout,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  selectVersion(id: string, version: number) {
    update({ ...layout, versions: new Map(layout.versions).set(id, version) });
  },
  moveCards(moved: ReadonlyMap<string, XYPosition>) {
    update({ ...layout, positions: new Map([...layout.positions, ...moved]) });
  },
};
