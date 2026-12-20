import { describe, expect, it } from "vitest";
import { readSetCookie, redirectResponse, setResponseCookie } from "./http-cookies";

describe("redirectResponse", () => {
  it("returns a redirect whose headers can still be changed", () => {
    const response = redirectResponse(new URL("https://example.com/next"), 302);

    response.headers.set("x-extra", "1");

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://example.com/next");
    expect(response.headers.get("x-extra")).toBe("1");
  });
});

describe("setResponseCookie", () => {
  it("writes an HttpOnly Lax cookie with a path", () => {
    const response = Response.json({ ok: true });

    setResponseCookie(response, { name: "session", value: "abc", httpOnly: true, sameSite: "lax", path: "/" });

    expect(response.headers.get("set-cookie")).toBe("session=abc; Path=/; HttpOnly; SameSite=Lax");
  });

  it("writes Secure, Max-Age and Expires when asked", () => {
    const response = Response.json({ ok: true });

    setResponseCookie(response, {
      name: "gone",
      value: "",
      secure: true,
      maxAge: 0,
      expires: new Date("2030-01-02T03:04:05Z"),
    });

    expect(response.headers.get("set-cookie")).toBe(
      "gone=; Max-Age=0; Expires=Wed, 02 Jan 2030 03:04:05 GMT; Secure",
    );
  });

  it("keeps earlier cookies when another is added", () => {
    const response = Response.json({ ok: true });

    setResponseCookie(response, { name: "a", value: "1" });
    setResponseCookie(response, { name: "b", value: "2" });

    expect(response.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
  });

  it("percent-encodes values that are not cookie-safe", () => {
    const response = Response.json({ ok: true });

    setResponseCookie(response, { name: "a", value: "x y;z" });

    expect(response.headers.get("set-cookie")).toBe("a=x%20y%3Bz");
  });
});

describe("readSetCookie", () => {
  it("finds a cookie's decoded value by name", () => {
    const response = Response.json({ ok: true });
    setResponseCookie(response, { name: "a", value: "x y" });

    expect(readSetCookie(response, "a")).toBe("x y");
  });

  it("returns undefined for a cookie that was not set", () => {
    expect(readSetCookie(Response.json({}), "a")).toBeUndefined();
  });
});
