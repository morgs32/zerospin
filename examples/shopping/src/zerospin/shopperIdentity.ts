import { makeIdentity, primitives } from '@zerospin/sdk/browser';

export const shopperIdentity = makeIdentity({ userId: primitives.text() });
