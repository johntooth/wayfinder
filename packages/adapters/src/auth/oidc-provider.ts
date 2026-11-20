import type { GenericOAuthConfig } from "better-auth/plugins/generic-oauth";

export const OIDC_PROVIDER_ID = "oidc";

export interface OidcProviderOptions {
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret: string;
  // Absent means the default openid, email and profile.
  readonly scopes?: readonly string[];
}

const DEFAULT_SCOPES = ["openid", "email", "profile"] as const;

export interface OidcSettings {
  readonly issuer?: string | undefined;
  readonly clientId?: string | undefined;
  readonly clientSecret?: string | undefined;
  // Space or comma separated; "openid" is always requested.
  readonly scopes?: string | undefined;
}

/**
 * Resolves the OIDC sign-in options from the environment, or null when
 * the provider must not be offered. Fails closed: any missing setting, or an issuer
 * that is not https, turns it off rather than half-configuring it.
 *
 * Env-only by design, like ENTRA_AUTHORITY: sign-in links accounts by email,
 * so whoever can repoint the issuer can sign in as anyone. That must take a
 * deployment change, not an admin setting.
 */
export const oidcProviderFor = (settings: OidcSettings): OidcProviderOptions | null => {
  const { issuer, clientId, clientSecret } = settings;
  const requested = (settings.scopes ?? "").split(/[\s,]+/).filter((scope) => scope.length > 0);
  if (!issuer || !clientId || !clientSecret) return null;
  if (!issuer.startsWith("https://")) return null;
  return {
    issuer: issuer.replace(/\/$/, ""),
    clientId,
    clientSecret,
    ...(requested.length > 0 ? { scopes: [...new Set(["openid", ...requested])] } : {}),
  };
};

/**
 * Better Auth generic-oauth config for an OpenID Connect provider. Sign-up is off: an
 * admin creates the account in Wayfinder, and an OIDC sign-in links to it by
 * email (see applyEntraPrecedence, which strips the password at link time).
 *
 * The issuer and JWKS come from the provider's discovery document. Better Auth
 * checks the callback's iss against that issuer and verifies the id token's
 * signature, issuer, audience and nonce; without both, the provider is skipped
 * rather than falling back to unverified token decoding.
 */
export const oidcOAuthConfig = (options: OidcProviderOptions): GenericOAuthConfig => ({
  providerId: OIDC_PROVIDER_ID,
  discoveryUrl: `${options.issuer}/.well-known/openid-configuration`,
  requireIdTokenVerification: true,
  clientId: options.clientId,
  clientSecret: options.clientSecret,
  scopes: [...(options.scopes ?? DEFAULT_SCOPES)],
  pkce: true,
  disableSignUp: true,
});
