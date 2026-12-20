// Wire format of the workload assertion (ADR-081 §2.1): `<claims>.<signature>`,
// both base64url, the signature being HMAC-SHA256 over the claims segment. It
// lives here and uses Web Crypto only, because the web tier signs it inside
// Next.js middleware (Edge runtime) and may not import the adapters package.

export interface WorkloadAssertionClaims {
  readonly workload: string;
  readonly audience: string;
  readonly host: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

const textEncoder = new TextEncoder();
// Copied so the result is typed over a plain ArrayBuffer, which Web Crypto accepts
// under both the DOM and the Node typings.
const encoder = { encode: (text: string): Uint8Array<ArrayBuffer> => new Uint8Array(textEncoder.encode(text)) };
const decoder = new TextDecoder();

const toBase64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const fromBase64Url = (text: string): Uint8Array<ArrayBuffer> | undefined => {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return undefined;
  const padded = text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "=");
  // `atob` throws on a length no encoding produces (one past a multiple of four).
  // The header is attacker-controlled and read before any signature check.
  try {
    return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
  } catch {
    return undefined;
  }
};

const importKey = (secret: string, usage: "sign" | "verify") =>
  crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);

const isClaims = (value: unknown): value is WorkloadAssertionClaims => {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.workload === "string" &&
    typeof candidate.audience === "string" &&
    typeof candidate.host === "string" &&
    typeof candidate.issuedAt === "number" &&
    typeof candidate.expiresAt === "number"
  );
};

export const signWorkloadAssertionToken = async (
  secret: string,
  claims: WorkloadAssertionClaims,
): Promise<string> => {
  const payload = toBase64Url(encoder.encode(JSON.stringify(claims)));
  const key = await importKey(secret, "sign");
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return `${payload}.${toBase64Url(new Uint8Array(signature))}`;
};

const matchesSecret = async (
  secret: string,
  payload: string,
  signature: Uint8Array<ArrayBuffer>,
): Promise<boolean> => {
  const key = await importKey(secret, "verify");
  return crypto.subtle.verify("HMAC", key, signature, encoder.encode(payload));
};

// Returns the claims when the signature matches any configured secret (current
// first, then previous, so a rotation needs no downtime), otherwise undefined.
// Expiry, audience and host are not judged here.
export const verifyWorkloadAssertionToken = async (
  token: string,
  secrets: readonly string[],
): Promise<WorkloadAssertionClaims | undefined> => {
  const segments = token.split(".");
  if (segments.length !== 2) return undefined;
  const [payload, signatureText] = segments as [string, string];
  const signature = fromBase64Url(signatureText);
  const claimsBytes = fromBase64Url(payload);
  if (!signature || !claimsBytes) return undefined;

  for (const secret of secrets) {
    if (!(await matchesSecret(secret, payload, signature))) continue;
    try {
      const claims: unknown = JSON.parse(decoder.decode(claimsBytes));
      return isClaims(claims) ? claims : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
};
