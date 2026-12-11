import { STORY_CHANGED } from 'storybook/internal/core-events';
import { getChannel, mockChannel, setChannel } from 'storybook/preview-api';
import { expect, it } from 'vitest';

import { modelStoryLayout } from '../src/modelStoryLayout.js';

it('retains the layout through same-story remounts and resets on the next story selection', () => {
  const previousChannel = getChannel();
  const channel = mockChannel();
  setChannel(channel);
  try {
    const unmount = modelStoryLayout.subscribe(() => {});
    modelStoryLayout.moveCards(new Map([['cart', { x: 140, y: 110 }]]));
    modelStoryLayout.selectVersion('cart', 2);
    unmount();
    const remounted = modelStoryLayout.getSnapshot();
    expect(remounted.positions.get('cart')).toEqual({ x: 140, y: 110 });
    expect(remounted.versions.get('cart')).toBe(2);
    channel.emit(STORY_CHANGED, 'list--items');
    expect(modelStoryLayout.getSnapshot().positions.size).toBe(0);
    expect(modelStoryLayout.getSnapshot().versions.size).toBe(0);
  } finally {
    setChannel(previousChannel);
  }
});
