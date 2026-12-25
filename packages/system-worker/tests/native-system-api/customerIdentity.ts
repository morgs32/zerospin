import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { primitives } from '@zerospin/shapes';

export const customerIdentity = makeIdentity({ userId: primitives.text() });
