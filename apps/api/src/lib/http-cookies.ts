export interface ResponseCookie {
  readonly name: string;
  readonly value: string;
  readonly httpOnly?: boolean;
  readonly secure?: boolean;
  readonly sameSite?: "lax" | "strict" | "none";
  readonly path?: string;
  readonly expires?: Date;
  readonly maxAge?: number;
}

const SAME_SITE_LABEL = { lax: "Lax", strict: "Strict", none: "None" } as const;

// `Response.redirect` returns a response with immutable headers, so a route that
// must also set a cookie on its redirect cannot use it.
export const redirectResponse = (location: string | URL, status: 301 | 302 | 303 | 307 | 308): Response =>
  new Response(null, { status, headers: { location: location.toString() } });

export const setResponseCookie = (response: Response, cookie: ResponseCookie): void => {
  const parts = [`${cookie.name}=${encodeURIComponent(cookie.value)}`];
  if (cookie.path !== undefined) parts.push(`Path=${cookie.path}`);
  if (cookie.maxAge !== undefined) parts.push(`Max-Age=${cookie.maxAge}`);
  if (cookie.expires !== undefined) parts.push(`Expires=${cookie.expires.toUTCString()}`);
  if (cookie.httpOnly) parts.push("HttpOnly");
  if (cookie.secure) parts.push("Secure");
  if (cookie.sameSite) parts.push(`SameSite=${SAME_SITE_LABEL[cookie.sameSite]}`);
  response.headers.append("set-cookie", parts.join("; "));
};

export const readSetCookie = (response: Response, name: string): string | undefined => {
  const prefix = `${name}=`;
  const header = response.headers.getSetCookie().find((candidate) => candidate.startsWith(prefix));
  if (header === undefined) return undefined;
  return decodeURIComponent(header.slice(prefix.length).split(";")[0] ?? "");
};
