// Internal Form 1004 risk indicators, not agency compliance limits.
// Percent thresholds use percentage points, not fractions.
const definitions = {
  salePrice: [10,15,100],
  grossLivingArea: [15,20,100],
  pricePerSqft: [15,20,100],
  netAdjustmentPct: [10,15,100],
  grossAdjustmentPct: [20,25,200],
  actualAge: [5,10,200],
  quality: [1,2,5],
  condition: [1,2,5],
};
export const STANDARD_THRESHOLDS = Object.freeze(Object.fromEntries(
  Object.entries(definitions).map(([key,[minor,major]]) =>
    [key,Object.freeze({minor,major})])
));
export function validateRiskThresholds(overrides = {}) {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides))
    throw new TypeError('Risk thresholds must be an object');
  for (const key of Object.keys(overrides)) {
    if (!Object.hasOwn(definitions,key)) throw new TypeError('Unknown risk field: '+key);
  }
  const thresholds = {};
  for (const [key,[defaultMinor,defaultMajor,max]] of Object.entries(definitions)) {
    const v = Object.hasOwn(overrides,key) ? overrides[key] : {minor:defaultMinor,major:defaultMajor};
    if (!v || typeof v !== 'object' || Array.isArray(v) ||
        Object.keys(v).length !== 2 || !Object.hasOwn(v,'minor') || !Object.hasOwn(v,'major') ||
        !Number.isFinite(v.minor) || !Number.isFinite(v.major) ||
        v.minor <= 0 || v.major <= v.minor || v.major > max ||
        (['actualAge','quality','condition'].includes(key) &&
         (!Number.isInteger(v.minor) || !Number.isInteger(v.major))))
      throw new RangeError('Invalid thresholds for '+key);
    thresholds[key] = Object.freeze({minor:v.minor,major:v.major});
  }
  return Object.freeze(thresholds);
}
