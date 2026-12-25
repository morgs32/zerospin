import { makeIdentity, primitives } from '@zerospin/sdk/browser';

export const memberIdentity = makeIdentity({ userId: primitives.text() });
