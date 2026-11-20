import { oidcProviderFor } from "@wayfinder/adapters";

/**
 * OpenID Connect browser sign-in (any provider with a discovery document), from
 * the environment. Null, and so off, unless fully configured.
 */
export const resolveOidc = (env: {
  OIDC_ISSUER?: string | undefined;
  OIDC_CLIENT_ID?: string | undefined;
  OIDC_CLIENT_SECRET?: string | undefined;
  OIDC_SCOPES?: string | undefined;
}) => ({
  signIn: oidcProviderFor({
    issuer: env.OIDC_ISSUER,
    clientId: env.OIDC_CLIENT_ID,
    clientSecret: env.OIDC_CLIENT_SECRET,
    scopes: env.OIDC_SCOPES,
  }),
});
