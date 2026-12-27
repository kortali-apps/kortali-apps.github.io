// The two helpers compare.js needs, copied from baseline-trace/src/shared/snapshot.js.
export const TRUNCATED = ' …[truncated]';

export function compareKeys(a, b) {
  const ma = /^(.*?)-(\d+)$/.exec(a || '');
  const mb = /^(.*?)-(\d+)$/.exec(b || '');
  if (ma && mb) {
    if (ma[1] !== mb[1]) return ma[1] < mb[1] ? -1 : 1;
    return Number(ma[2]) - Number(mb[2]);
  }
  return String(a || '').localeCompare(String(b || ''));
}
