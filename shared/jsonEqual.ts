/** Structural equality for persisted JSON. Object key order is immaterial. */
export function jsonEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => jsonEqual(item, right[index]))
    );
  }
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false;
  const lhs = left as Record<string, unknown>;
  const rhs = right as Record<string, unknown>;
  const keys = Object.keys(lhs);
  return (
    keys.length === Object.keys(rhs).length &&
    keys.every((key) => Object.hasOwn(rhs, key) && jsonEqual(lhs[key], rhs[key]))
  );
}
