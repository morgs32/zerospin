import { makeIdentity, primitives } from '@zerospin/sdk';

export const userIdentity = makeIdentity({ userId: primitives.text() });
