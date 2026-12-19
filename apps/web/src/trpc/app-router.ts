// The only place the web app reaches into the API's code, and only for a type.
// `@wayfinder/api` is a devDependency and nothing here survives into the build
// output (ADR-079 §2); a test keeps it that way.
export type { AppRouter } from "@wayfinder/api/src/server/router";
