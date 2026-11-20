import { describe, expect, it } from "vitest";
import { OIDC_PROVIDER_ID, oidcOAuthConfig, oidcProviderFor } from "../oidc-provider";

const issuer = "https://login.example.com";

describe("oidcProviderFor", () => {
  it("returns the provider when issuer, client id and secret are all set", () => {
    expect(oidcProviderFor({ issuer, clientId: "client", clientSecret: "secret" })).toEqual({
      issuer,
      clientId: "client",
      clientSecret: "secret",
    });
  });

  it("drops a trailing slash from the issuer, which would otherwise fail the iss check", () => {
    expect(oidcProviderFor({ issuer: `${issuer}/`, clientId: "client", clientSecret: "secret" })?.issuer).toBe(issuer);
  });

  it.each([
    { issuer: undefined, clientId: "client", clientSecret: "secret" },
    { issuer, clientId: undefined, clientSecret: "secret" },
    { issuer, clientId: "client", clientSecret: undefined },
    { issuer, clientId: "", clientSecret: "secret" },
  ])("returns null when any setting is missing (fail closed): %o", (settings) => {
    expect(oidcProviderFor(settings)).toBeNull();
  });

  // The issuer decides where sign-in tokens come from; plain http would let
  // anyone on the path mint them.
  it("returns null for an issuer that is not https", () => {
    expect(
      oidcProviderFor({ issuer: "http://login.example.com", clientId: "client", clientSecret: "secret" }),
    ).toBeNull();
  });
});

describe("oidcOAuthConfig", () => {
  const config = oidcOAuthConfig({ issuer, clientId: "client", clientSecret: "secret" });

  it("discovers the endpoints from the issuer and requires verified id tokens", () => {
    expect(config.providerId).toBe(OIDC_PROVIDER_ID);
    expect(config.discoveryUrl).toBe(`${issuer}/.well-known/openid-configuration`);
    expect(config.requireIdTokenVerification).toBe(true);
    expect(config.disableIdTokenNonceBinding).toBeUndefined();
  });

  it("uses PKCE and a confidential client", () => {
    expect(config.pkce).toBe(true);
    expect(config.clientId).toBe("client");
    expect(config.clientSecret).toBe("secret");
  });

  it("asks for the OpenID scopes that carry the email address", () => {
    expect(config.scopes).toEqual(["openid", "email", "profile"]);
  });

  // Accounts are made by an admin in Wayfinder; an OIDC sign-in may only
  // link to one that already exists.
  it("never creates an account", () => {
    expect(config.disableSignUp).toBe(true);
  });
});
