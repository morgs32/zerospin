import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { primitives } from '@zerospin/shapes';

export const authorIdentity = makeIdentity({ userId: primitives.text() });
