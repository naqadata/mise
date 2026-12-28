export type Rational = { n: number; d: number };
export type Quantity =
  | { kind: 'exact'; value: Rational }
  | { kind: 'range'; min: Rational; max: Rational }
  | { kind: 'qualitative'; text: string }
  | { kind: 'unspecified' };
export type Measurement = { quantity?: Quantity; unit?: string; unitText?: string; approximate?: boolean };
export type DisplayMode = 'original' | 'metric' | 'us' | 'preferred';
export type Ingredient = { id: string; name: string; display: string; measurement?: Measurement; packageSize?: { display: string }; originalDisplay?: string; preparation?: string; optional?: boolean };

export type Fraction = { n: bigint; d: bigint };
type Dimension = 'mass' | 'volume' | 'count';
type Unit = { dimension: Dimension; factor: Fraction; label: string };

const f = (n: number, d = 1): Fraction => ({ n: BigInt(n), d: BigInt(d) });
const unit = (dimension: Dimension, n: number, d: number, label: string): Unit => ({ dimension, factor: f(n, d), label });
const units: Record<string, Unit> = {
  mg: unit('mass', 1, 1000, 'mg'), g: unit('mass', 1, 1, 'g'), kg: unit('mass', 1000, 1, 'kg'),
  oz_mass: unit('mass', 45359237, 1600000, 'oz'), lb: unit('mass', 45359237, 100000, 'lb'),
  ml: unit('volume', 1, 1, 'ml'), l: unit('volume', 1000, 1, 'l'),
  tsp_us: unit('volume', 473176473, 96000000, 'tsp'),
  tbsp_us: unit('volume', 473176473, 32000000, 'tbsp'),
  fl_oz_us: unit('volume', 473176473, 16000000, 'fl oz'),
  cup_us: unit('volume', 473176473, 2000000, 'cup'),
  pt_us: unit('volume', 473176473, 1000000, 'pt'), qt_us: unit('volume', 473176473, 500000, 'qt'), gal_us: unit('volume', 473176473, 62500, 'gal'),
};
for (const code of ['count','clove','leaf','can','package','slice','stick','pinch','dash','serving','portion','item','loaf','batch']) units[code] = unit('count', 1, 1, ['count', 'item'].includes(code) ? '' : code);

function gcd(a: bigint, b: bigint): bigint {
  a = a < 0n ? -a : a; b = b < 0n ? -b : b;
  while (b) [a, b] = [b, a % b];
  return a || 1n;
}
function rational(n: bigint, d: bigint): Fraction | null {
  if (d === 0n) return null;
  if (d < 0n) { n = -n; d = -d; }
  const divisor = gcd(n, d);
  n /= divisor; d /= divisor;
  if (n > 10n ** 18n || n < -(10n ** 18n) || d > 10n ** 18n) return null;
  return { n, d };
}
function multiply(left: Fraction, right: Fraction): Fraction | null {
  return rational(left.n * right.n, left.d * right.d);
}
function fromRational(value: Rational): Fraction | null {
  if (!Number.isSafeInteger(value.n) || !Number.isSafeInteger(value.d) || value.d <= 0) return null;
  return rational(BigInt(value.n), BigInt(value.d));
}
function decimalFraction(value: string): Fraction | null {
  const simple = /^(\d+)\/(\d+)$/.exec(value.trim());
  if (simple) return rational(BigInt(simple[1]), BigInt(simple[2]));
  const mixed = /^(\d+)\s+(\d+)\/(\d+)$/.exec(value.trim());
  if (mixed) {
    const denominator = BigInt(mixed[3]);
    return rational(BigInt(mixed[1]) * denominator + BigInt(mixed[2]), denominator);
  }
  if (!/^\d+(?:\.\d{1,6})?$/.test(value)) return null;
  const [whole, part = ''] = value.split('.');
  const denominator = 10n ** BigInt(part.length);
  return rational(BigInt(whole) * denominator + BigInt(part || '0'), denominator);
}
function compare(left: Fraction, right: Fraction): number {
  const delta = left.n * right.d - right.n * left.d;
  return delta < 0n ? -1 : delta > 0n ? 1 : 0;
}
function asNumber(value: Fraction): number { return Number(value.n) / Number(value.d); }
function decimalText(value: Fraction): string {
  const rounded = Number(asNumber(value).toPrecision(3));
  return rounded.toString();
}

function amountText(value: Fraction, precision: 'fraction' | 'decimal'): string {
  if (value.n < 0n) return `−${amountText({ n: -value.n, d: value.d }, precision)}`;
  const whole = value.n / value.d;
  const remainder = value.n % value.d;
  if (!remainder) return String(whole);
  if (precision === 'decimal') {
    return decimalText(value);
  }
  let bestN = 0n; let bestD = 1n; let bestError = Number.POSITIVE_INFINITY;
  const denominators = value.d <= 64n ? [2, 3, 4, 8, 16, 32, 64] : [2, 3, 4, 8, 16];
  for (const denominator of denominators) {
    const candidate = Math.round(Number(remainder) / Number(value.d) * denominator);
    const error = Math.abs(candidate / denominator - Number(remainder) / Number(value.d));
    if (error < bestError) { bestN = BigInt(candidate); bestD = BigInt(denominator); bestError = error; }
  }
  const relativeErrorLimit = Math.abs(asNumber(value)) * 0.03;
  if (bestN === 0n && whole > 0n && bestError <= relativeErrorLimit) return String(whole);
  if (bestError > relativeErrorLimit) return decimalText(value);
  const reduced = rational(bestN, bestD)!;
  if (reduced.n === 0n) return decimalText(value);
  if (bestN === bestD) return String(whole + 1n);
  const tail = `${reduced.n}/${reduced.d}`;
  return whole ? `${whole} ${tail}` : tail;
}

export type UnitPreferences = { mass: 'metric' | 'us'; volume: 'metric' | 'us' };
function chooseUnit(dimension: Dimension, amount: Fraction, mode: DisplayMode, originalUnit: string, preferences: UnitPreferences): { code: string; unit: Unit } | null {
  if (mode === 'original') {
    const original = units[originalUnit];
    return original?.dimension === dimension ? { code: originalUnit, unit: original } : null;
  }
  if (dimension === 'count') return { code: originalUnit, unit: units[originalUnit] };
  const metric = mode === 'metric' || (mode === 'preferred' && preferences[dimension] === 'metric');
  if (dimension === 'mass') {
    if (metric) {
      const grams = asNumber(amount);
      return grams >= 1000 ? { code: 'kg', unit: units.kg } : grams < 1 ? { code: 'mg', unit: units.mg } : { code: 'g', unit: units.g };
    }
    const ounces = asNumber(amount) / asNumber(units.oz_mass.factor);
    return ounces >= 16 ? { code: 'lb', unit: units.lb } : { code: 'oz_mass', unit: units.oz_mass };
  }
  if (metric) {
    const milliliters = asNumber(amount);
    return milliliters >= 1000 ? { code: 'l', unit: units.l } : { code: 'ml', unit: units.ml };
  }
  // Keep authored US culinary units when the selected display is also US.
  // This preserves useful recipe intent (for example, ¼ cup) through scaling
  // and avoids round trips between cups, spoons, and fluid ounces.
  if (['tsp_us', 'tbsp_us', 'fl_oz_us', 'cup_us'].includes(originalUnit)) {
    return { code: originalUnit, unit: units[originalUnit] };
  }
  const teaspoons = asNumber(amount) / asNumber(units.tsp_us.factor);
  if (teaspoons >= 48) return { code: 'cup_us', unit: units.cup_us };
  if (teaspoons >= 12) return { code: 'fl_oz_us', unit: units.fl_oz_us };
  if (teaspoons >= 3) return { code: 'tbsp_us', unit: units.tbsp_us };
  return { code: 'tsp_us', unit: units.tsp_us };
}

function formatMeasurement(measurement: Measurement | undefined, scale: Fraction, mode: DisplayMode, preferences: UnitPreferences): string | null {
  const quantity = measurement?.quantity;
  if (!quantity) return null;
  if (quantity.kind === 'qualitative') return quantity.text;
  if (quantity.kind === 'unspecified') return null;
  const sourceUnitCode = measurement?.unit;
  if (sourceUnitCode === 'other' && measurement?.unitText) {
    const formatOther = (value: Rational): string | null => {
      const exact = fromRational(value);
      const scaled = exact && multiply(exact, scale);
      return scaled ? `${measurement.approximate ? 'about ' : ''}${amountText(scaled, 'fraction')} ${measurement.unitText}` : null;
    };
    if (quantity.kind === 'exact') return formatOther(quantity.value);
    const minimum = formatOther(quantity.min); const maximum = formatOther(quantity.max);
    return minimum && maximum ? `${minimum}–${maximum}` : null;
  }
  const sourceUnit = sourceUnitCode ? units[sourceUnitCode] : undefined;
  if (!sourceUnit) return null;
  const sourceToBase = sourceUnit.factor;
  const formatValue = (value: Rational): string | null => {
    const exact = fromRational(value);
    const scaled = exact && multiply(exact, scale);
    const base = scaled && multiply(scaled, sourceToBase);
    if (!base) return null;
    const selected = chooseUnit(sourceUnit.dimension, base, mode, sourceUnitCode!, preferences);
    if (!selected) return null;
    const displayAmount = rational(base.n * selected.unit.factor.d, base.d * selected.unit.factor.n);
    if (!displayAmount) return null;
    const decimals = ['mg','g','kg','ml','l','oz_mass','lb'].includes(selected.code);
    const amount = amountText(displayAmount, decimals ? 'decimal' : 'fraction');
    const atMostOne = amount === '1' || /^\d+\/\d+$/.test(amount);
    const suffix = selected.code === 'cup_us' ? (atMostOne ? 'cup' : 'cups') : selected.unit.label;
    return `${measurement?.approximate ? 'about ' : ''}${amount}${suffix ? ` ${suffix}` : ''}`;
  };
  if (quantity.kind === 'exact') return formatValue(quantity.value);
  const minimum = formatValue(quantity.min); const maximum = formatValue(quantity.max);
  if (!minimum || !maximum) return null;
  const minQuantity = fromRational(quantity.min); const maxQuantity = fromRational(quantity.max);
  const minScaled = minQuantity && multiply(multiply(minQuantity, scale)!, sourceToBase);
  const maxScaled = maxQuantity && multiply(multiply(maxQuantity, scale)!, sourceToBase);
  if (!minScaled || !maxScaled) return null;
  const selectedMin = chooseUnit(sourceUnit.dimension, minScaled, mode, sourceUnitCode!, preferences);
  const selectedMax = chooseUnit(sourceUnit.dimension, maxScaled, mode, sourceUnitCode!, preferences);
  if (!selectedMin || !selectedMax || selectedMin.code !== selectedMax.code) return `${minimum}–${maximum}`;
  const prefix = measurement?.approximate ? 'about ' : '';
  const displayEndpoint = (value: Rational) => {
    const exact = fromRational(value)!;
    const base = multiply(multiply(exact, scale)!, sourceToBase)!;
    const displayed = rational(base.n * selectedMin.unit.factor.d, base.d * selectedMin.unit.factor.n)!;
    const decimal = ['mg','g','kg','ml','l','oz_mass','lb'].includes(selectedMin.code);
    return amountText(displayed, decimal ? 'decimal' : 'fraction');
  };
  const maximumText = displayEndpoint(quantity.max);
  const atMostOne = maximumText === '1' || /^\d+\/\d+$/.test(maximumText);
  const unitSuffix = selectedMin.code === 'cup_us' ? (atMostOne ? 'cup' : 'cups') : selectedMin.unit.label;
  return `${prefix}${displayEndpoint(quantity.min)}–${displayEndpoint(quantity.max)}${unitSuffix ? ` ${unitSuffix}` : ''}`;
}

export function identityScale(): Fraction { return f(1); }
export function formatTargetInput(value: Rational): string {
  const exact = fromRational(value);
  return exact ? (exact.d === 1n ? String(exact.n) : `${exact.n}/${exact.d}`) : '';
}
export function multiplyTargetInput(value: string, numerator: number, denominator: number): string | null {
  const current = decimalFraction(value);
  const factor = rational(BigInt(numerator), BigInt(denominator));
  const next = current && factor && multiply(current, factor);
  return next && compare(next, f(1, 8)) >= 0 && compare(next, f(10000)) <= 0 ? `${next.n}/${next.d}` : null;
}
export function hasScalableYield(measurement: Measurement | undefined): boolean {
  if (measurement?.quantity?.kind !== 'exact' || !['portion','serving','count','item'].includes(measurement.unit || '')) return false;
  const original = fromRational(measurement.quantity.value);
  return !!original && original.n > 0n;
}
export function servingScale(originalServings: Measurement | undefined, targetText: string): Fraction | null {
  // Explicit count/item yields describe a concrete recipe output (for example,
  // two sandwiches) and can be scaled just like servings. Other count units,
  // such as batches or loaves, remain outside the serving control contract.
  if (!hasScalableYield(originalServings) || originalServings?.quantity?.kind !== 'exact') return null;
  const original = fromRational(originalServings.quantity.value);
  const target = decimalFraction(targetText);
  if (!original || !target || original.n <= 0n || compare(target, f(1, 8)) < 0 || compare(target, f(10000)) > 0) return null;
  return rational(target.n * original.d, target.d * original.n);
}

export function formatIngredient(item: Ingredient, scale: Fraction | null, mode: DisplayMode, preferences: UnitPreferences): string {
  const effectiveScale = scale || f(1);
  if (mode === 'original' && effectiveScale.n === effectiveScale.d) return item.display;
  if (!item.measurement) return item.display;
  if (item.measurement.quantity?.kind === 'qualitative' || item.measurement.quantity?.kind === 'unspecified') return item.display;
  const formatted = formatMeasurement(item.measurement, effectiveScale, mode, preferences);
  if (!formatted) return item.display;
  const unitCode = item.measurement.unit;
  const countUnits = new Set(['can','package','loaf','batch']);
  const packageUnit = unitCode && countUnits.has(unitCode) ? ` ${unitCode}` : '';
  if (item.packageSize?.display && packageUnit && formatted.endsWith(packageUnit)) {
    return `${formatted.slice(0, -packageUnit.length)} × ${item.packageSize.display}${packageUnit} ${item.name}`;
  }
  return `${formatted} ${item.name}`;
}

export function formatInlineQuantity(item: Ingredient | undefined, reference: { original: string; quantity: { kind: string; value?: Rational } }, scale: Fraction | null, mode: DisplayMode, preferences: UnitPreferences): string {
  const effectiveScale = scale || f(1);
  if (!item) return reference.original;
  if (mode === 'original' && effectiveScale.n === effectiveScale.d) return reference.original;
  const measurement = item.measurement;
  if (!measurement?.quantity || measurement.quantity.kind === 'qualitative' || measurement.quantity.kind === 'unspecified') return reference.original;
  let fraction: Fraction | null = f(1);
  if (reference.quantity.kind === 'fraction') fraction = reference.quantity.value ? fromRational(reference.quantity.value) : null;
  if (!fraction) return reference.original;
  const inlineScale = multiply(effectiveScale, fraction);
  if (!inlineScale) return reference.original;
  const text = formatMeasurement(measurement, inlineScale, mode, preferences);
  if (!text) return reference.original;
  const hasIngredientName = reference.original.toLocaleLowerCase().includes(item.name.toLocaleLowerCase());
  const amountAdjusted = effectiveScale.n !== effectiveScale.d;
  const annotation = hasIngredientName
    ? `${amountAdjusted ? 'adjusted from original reference' : 'original phrase'} “${reference.original}”`
    : `${item.name}; original amount “${reference.original}”`;
  return text === reference.original ? text : `${text} (${annotation})`;
}
