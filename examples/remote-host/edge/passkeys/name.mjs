// Labels are presentation only. Existing accounts don't need a database backfill.
export function normalizeName(value) {
  if (typeof value !== 'string') throw Error('invalid label');
  const name = value.normalize('NFC').trim();
  if (!name || name.length > 48 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name))
    throw Error('invalid label');
  return name;
}
export const nameOf = (state) => state.displayName ?? '利用者 ' + state.handle.slice(-6);
