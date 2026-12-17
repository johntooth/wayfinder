const toHex = (buffer: ArrayBuffer): string =>
  [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

export const sha256Hex = async (data: string | Uint8Array): Promise<string> => {
  // A copy, because a caller's view may sit on a SharedArrayBuffer, which
  // subtle.digest's typings refuse in a build that has the DOM library.
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  return toHex(await globalThis.crypto.subtle.digest("SHA-256", bytes));
};

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([first], [second]) => first.localeCompare(second))
      .map(([key, entry]) => [key, canonical(entry)]),
  );
};

// A digest of a config or output that does not change with property order, so
// two equal configs always produce one receipt key (ADR-072 §4).
export const digestOf = (value: unknown): Promise<string> =>
  sha256Hex(JSON.stringify(canonical(value)));
