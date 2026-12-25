const SECRET_KEY = /^(password|token|authorization)$/i;
const MASK = '***';

export function maskText(text: string): string {
  return text
    .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]+/gi, `$1 ${MASK}`)
    .replace(/\beyJ[\w-]+(?:\.[\w-]+)*/g, MASK);
}

// Null and empty values stay visible, because a missing token is often the reason a check failed.
export function maskedJson(value: unknown, key = ''): string {
  const text = JSON.stringify({ [key]: value }, (name, item: unknown) =>
    SECRET_KEY.test(name) && item ? MASK : item,
  );
  return maskText(text.slice(JSON.stringify(key).length + 2, -1));
}
