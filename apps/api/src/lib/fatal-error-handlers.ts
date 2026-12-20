import type { IErrorLogger } from "@wayfinder/domain";

type FatalEvent = "uncaughtException" | "unhandledRejection";

// The slice of `process` this needs, so a test can drive it without exiting.
export interface FatalErrorProcess {
  on(event: FatalEvent, listener: (cause: unknown) => void): unknown;
  exit(code: number): void;
}

export interface FatalErrorHandlerOptions {
  readonly process: FatalErrorProcess;
  readonly errorLogger: IErrorLogger;
  // A dead database must not keep a broken process alive waiting on the write.
  readonly flushTimeoutMs?: number;
}

const DEFAULT_FLUSH_TIMEOUT_MS = 2_000;

// Last-resort persistence, so a crash is visible on the admin Errors page. A
// listener on these events replaces Node's default crash, which is why it must
// exit itself: the process state is unknown after an uncaught exception, and the
// supervisor (compose, ECS, App Runner) restarts it. Under Next.js the same
// listener was safe only because Next owned the process.
export const installFatalErrorHandlers = ({
  process: host,
  errorLogger,
  flushTimeoutMs = DEFAULT_FLUSH_TIMEOUT_MS,
}: FatalErrorHandlerOptions): void => {
  let exiting = false;

  const persistThenExit = async (cause: unknown, source: FatalEvent): Promise<void> => {
    if (exiting) return;
    exiting = true;
    const error = cause instanceof Error ? cause : new Error(String(cause));
    const write = Promise.resolve()
      .then(() =>
        errorLogger.log({
          level: "fatal",
          message: error.message,
          stack: error.stack ?? null,
          page: `process:${source}`,
          metadata: { source },
        }),
      )
      .catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const window = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, flushTimeoutMs);
    });
    await Promise.race([write, window]);
    clearTimeout(timer);
    host.exit(1);
  };

  host.on("uncaughtException", (cause) => void persistThenExit(cause, "uncaughtException"));
  host.on("unhandledRejection", (cause) => void persistThenExit(cause, "unhandledRejection"));
};
