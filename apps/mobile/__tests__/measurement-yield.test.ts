import { hasScalableYield, servingScale } from '@mise/core/quantity';

it('accepts explicit count and item yields while rejecting ambiguous and non-serving yields', () => {
  const measurement = (unit: string, kind: 'exact' | 'range' = 'exact') => kind === 'exact'
    ? { quantity: { kind, value: { n: 2, d: 1 } }, unit }
    : { quantity: { kind, min: { n: 2, d: 1 }, max: { n: 4, d: 1 } }, unit };

  for (const unit of ['portion', 'serving', 'count', 'item']) {
    const yieldValue = measurement(unit);
    expect(hasScalableYield(yieldValue)).toBe(true);
    expect(servingScale(yieldValue, '4')).toEqual({ n: 2n, d: 1n });
  }
  expect(hasScalableYield(measurement('count', 'range'))).toBe(false);
  expect(hasScalableYield(measurement('batch'))).toBe(false);
  expect(servingScale(measurement('count'), '2')).toEqual({ n: 1n, d: 1n });
});
