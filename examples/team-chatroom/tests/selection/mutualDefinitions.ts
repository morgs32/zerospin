import * as sdk from '@zerospin/sdk';

export const organizationAggregate = sdk.defineAggregate({
  name: 'organization',
});
export const usersService = sdk.defineService({ name: 'users' });
