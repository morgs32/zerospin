import { makeIdentity, primitives } from '@zerospin/sdk';

export const chatIdentity = makeIdentity({
  userId: primitives.text(),
});

export const moderatorIdentity = makeIdentity({
  ...chatIdentity,
  organizationId: primitives.text(),
});
