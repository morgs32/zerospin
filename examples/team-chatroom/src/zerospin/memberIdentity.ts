import { makeIdentity, primitives } from '@zerospin/sdk';

export const memberIdentity = makeIdentity({ userId: primitives.text() });
