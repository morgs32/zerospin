import { makeIdentity, primitives } from '@zerospin/sdk/browser';

export const playerIdentity = makeIdentity({ userId: primitives.text() });
