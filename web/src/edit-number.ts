/** Decimal comma is accepted. An empty field or underflow must not move a point to zero. */
export function editNumber(raw: string): number | undefined {
  const text = raw.trim().replace(",", ".");
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return;
  const value = Number(text);
  if (Number.isFinite(value) && !(value === 0 && /[1-9]/.test(text.split(/e/i)[0]))) return value;
}
