import { makeIdentity, primitives } from '@zerospin/sdk';

export const playerIdentity = makeIdentity({ userId: primitives.text() });
