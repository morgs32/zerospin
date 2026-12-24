import { makeIdentity, primitives } from '@zerospin/sdk/browser';

export const chatIdentity = makeIdentity({
  userId: primitives.text(),
});

export const moderatorIdentity = makeIdentity({
  ...chatIdentity,
  organizationId: primitives.text(),
});
