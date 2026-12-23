import { STORY_CHANGED } from 'storybook/internal/core-events';
import { getChannel, mockChannel, setChannel } from 'storybook/preview-api';
import { expect, it, onTestFinished } from 'vitest';

import { modelStoryLayout as layout } from '../src/modelStoryLayout.js';

it('keeps layout on remount and resets it when the story changes', () => {
  const previous = getChannel();
  const channel = mockChannel();
  setChannel(channel);
  onTestFinished(() => setChannel(previous));

  const empty = { positions: new Map(), versions: new Map() };
  const unmount = layout.subscribe(() => {});
  const positions = new Map([['cart', { x: 140, y: 110 }]]);
  const versions = new Map([['cart', 2]]);
  layout.moveCards(positions);
  layout.selectVersion('cart', 2);
  unmount();

  const leave = layout.subscribe(() => {});
  expect(layout.getSnapshot()).toEqual({ positions, versions });
  leave();
  channel.emit(STORY_CHANGED, 'list--items');
  expect(layout.getSnapshot()).toEqual(empty);
});
