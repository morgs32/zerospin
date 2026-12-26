import { makeIdentity, primitives } from '@zerospin/sdk';

export const shopperIdentity = makeIdentity({ userId: primitives.text() });
