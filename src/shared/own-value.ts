/**
 * `record[key]` only where the record itself holds it. For a key that comes from outside (a
 * branch, a typed row, a flag): `constructor` would otherwise read the property every object has.
 */
export function ownValue<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}
