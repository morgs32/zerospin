import { makeIdentity, primitives } from '@zerospin/sdk/browser';

export const userIdentity = makeIdentity({ userId: primitives.text() });
