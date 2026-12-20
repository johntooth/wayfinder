import type { Server } from "node:http";

export const SHUTDOWN_GRACE_MS = 5_000;

// `server.close()` waits for every open connection, and a session event stream
// never ends by itself, so shutdown would otherwise wait for SIGKILL and lose the
// telemetry flush. Idle keep-alive sockets close at once; requests still in flight
// get the grace period to finish.
export const closeServerWithin = (server: Server, graceMs: number = SHUTDOWN_GRACE_MS): Promise<void> =>
  new Promise((resolve) => {
    const forceClose = setTimeout(() => server.closeAllConnections(), graceMs);
    forceClose.unref();
    server.close(() => {
      clearTimeout(forceClose);
      resolve();
    });
    server.closeIdleConnections();
  });
