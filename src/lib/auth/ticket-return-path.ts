/** Notification links use a numeric ticket ID and a slug or the redirect route. */
export function ticketReturnPath(value: unknown): string | undefined {
  if (typeof value !== 'string' || /[\s\\]/.test(value)) return undefined;
  return /^\/tickets\/[1-9]\d*\/[a-z0-9-]+\/?$/.test(value) ? value : undefined;
}
