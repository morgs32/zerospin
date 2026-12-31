import { expect, it } from 'vitest';

import {
  decodeCommandOutcomeColumns,
  encodeCommandOutcomeColumns,
} from './commandOutcomeColumns.ts';

const finalizedAt = new Date(1723456789123);
const failure = {
  _tag: 'ZerospinError',
  code: 'sold-out',
  scope: 'contract',
  message: 'Sold out',
  status: 409,
  extra: { quantity: 3 },
} as const;

it.each([
  { outcome: null, disposition: null, result: null },
  {
    outcome: { _tag: 'Success', success: null, finalizedAt },
    disposition: 'Success',
    result: 'null',
  },
  {
    outcome: { _tag: 'Success', success: { n: 1 }, finalizedAt },
    disposition: 'Success',
    result: '{"n":1}',
  },
  {
    outcome: { _tag: 'Failure', failure, finalizedAt },
    disposition: 'Failure',
    result: JSON.stringify(failure),
  },
] as const)(
  'stores only $disposition payload $result and restores the original time',
  ({ outcome, disposition, result }) => {
    const columns = encodeCommandOutcomeColumns(outcome);
    expect(columns).toStrictEqual({
      disposition,
      result,
      finalizedAt: outcome?.finalizedAt.getTime() ?? null,
    });
    expect(decodeCommandOutcomeColumns(columns)).toStrictEqual(outcome);
  },
);

it.each([
  { disposition: null, result: 'null', finalizedAt: 0 },
  { disposition: 'Success', result: null, finalizedAt: 0 },
  { disposition: 'Success', result: 'null', finalizedAt: null },
  { disposition: 'AdmissionRefused', result: 'null', finalizedAt: 0 },
  { disposition: 'Failure', result: 'null', finalizedAt: 0 },
  {
    disposition: 'Failure',
    result: JSON.stringify({ ...failure, surplus: true }),
    finalizedAt: 0,
  },
  { disposition: 'Success', result: '{', finalizedAt: 0 },
  { disposition: 'Success', result: 'null', finalizedAt: 0.5 },
  {
    disposition: 'Success',
    result: 'null',
    finalizedAt: Number.MAX_SAFE_INTEGER,
  },
])('rejects invalid $disposition / $result / $finalizedAt', row => {
  expect(() => decodeCommandOutcomeColumns(row)).toThrow();
});
