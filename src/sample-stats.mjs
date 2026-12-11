// Linear interpolation between order statistics (the common spreadsheet QUARTILE.INC and Excel's PERCENTILE.INC).
export function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
export function summarize(values, minCount) {
  const s = [...values].sort((a, b) => a - b);
  if (s.length < minCount) return { n: s.length, suppressed: true, median: null, q1: null, q3: null };
  return { n: s.length, suppressed: false, median: quantile(s, 0.5), q1: quantile(s, 0.25), q3: quantile(s, 0.75) };
}
