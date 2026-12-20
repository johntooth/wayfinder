import { NextResponse, type NextRequest } from "next/server";
import { readApiConnection } from "@/lib/api-connection";
import { mintWorkloadAssertion } from "@/lib/workload-assertion";

const getSessionCookie = (req: NextRequest) =>
  req.cookies
    .getAll()
    .find((c) => c.name.endsWith(".session_token") || c.name === "better-auth.session_token");

// Sign-in destinations are not somewhere to send a visitor back to, so they
// carry no redirect: bouncing /admin/login to /login?redirect=/admin/login
// would just point at another login page.
const AUTH_PATHS = new Set(["/login", "/admin/login", "/register", "/admin/register"]);

// Always /login, in every configuration. Middleware runs in the Edge runtime and
// cannot read the database, so it cannot know which methods are enabled; the
// login page can, and renders the right controls (ADR-042 §2). The requested
// path rides along so a certificate sign-in still lands where the user was
// headed — the deep link survives the extra click.
const redirectToLogin = (req: NextRequest, pathname: string): NextResponse => {
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  if (!AUTH_PATHS.has(pathname)) {
    url.searchParams.set("redirect", pathname);
  }
  return NextResponse.redirect(url);
};

const ASSERTION_HEADER = "x-workload-assertion";
const HOST_HEADER = "x-wayfinder-host";
const PROTO_HEADER = "x-wayfinder-proto";

// The browser keeps calling /api on this origin, so cookies, CSRF posture and
// BETTER_AUTH_URL are unchanged and no CORS is needed. Each proxied request gets
// its own short-lived assertion, which a static next.config rewrite could not
// provide (ADR-079 §3). Next's proxy then rewrites Host to the API's address, so
// the browser's host and protocol ride along for the API to build absolute URLs
// from. Anything the browser sent under these header names is overwritten, so it
// cannot choose its own host, protocol or assertion.
const proxyToApi = async (req: NextRequest): Promise<NextResponse> => {
  const { origin, secret } = readApiConnection();
  const host = req.headers.get("host") ?? req.nextUrl.host;

  const headers = new Headers(req.headers);
  headers.set(ASSERTION_HEADER, await mintWorkloadAssertion({ secret, host }));
  headers.set(HOST_HEADER, host);
  headers.set(PROTO_HEADER, req.nextUrl.protocol.replace(/:$/, ""));

  return NextResponse.rewrite(new URL(`${req.nextUrl.pathname}${req.nextUrl.search}`, origin), {
    request: { headers },
  });
};

export const middleware = async (req: NextRequest): Promise<NextResponse> => {
  const { pathname } = req.nextUrl;

  if (pathname.startsWith("/api/")) return proxyToApi(req);

  if (pathname.startsWith("/admin") || pathname.startsWith("/chats") || pathname.startsWith("/flows")) {
    const sessionCookie = getSessionCookie(req);
    if (!sessionCookie?.value) {
      return redirectToLogin(req, pathname);
    }
  }

  return NextResponse.next();
};

export const config = {
  matcher: ["/api/:path*", "/login", "/register", "/admin/:path*", "/chats/:path*", "/chats", "/flows/:path*"],
};
