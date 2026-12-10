import { ContractError } from '@zerospin/error';

export const RowNotFound = ContractError.schema({ code: 'row-not-found' });
