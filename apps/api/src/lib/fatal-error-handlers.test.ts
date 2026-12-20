import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { ErrorLogPayload, IErrorLogger } from "@wayfinder/domain";
import { installFatalErrorHandlers, type FatalErrorProcess } from "./fatal-error-handlers";

const fakeProcess = () => {
  const emitter = new EventEmitter();
  const exit = vi.fn<(code: number) => void>();
  const host: FatalErrorProcess = {
    on: (event, listener) => emitter.on(event, listener),
    exit,
  };
  return { emitter, exit, host };
};

const recordingLogger = (log: IErrorLogger["log"]) => {
  const payloads: ErrorLogPayload[] = [];
  const errorLogger: IErrorLogger = {
    log: (payload) => {
      payloads.push(payload);
      return log(payload);
    },
  };
  return { errorLogger, payloads };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("installFatalErrorHandlers", () => {
  it("records an uncaught exception and then exits with code 1", async () => {
    const { emitter, exit, host } = fakeProcess();
    const { errorLogger, payloads } = recordingLogger(async () => ({ data: true }));
    installFatalErrorHandlers({ process: host, errorLogger });

    emitter.emit("uncaughtException", new Error("boom"));
    await settle();

    expect(payloads).toEqual([
      expect.objectContaining({ level: "fatal", message: "boom", page: "process:uncaughtException" }),
    ]);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("treats an unhandled rejection as fatal too", async () => {
    const { emitter, exit, host } = fakeProcess();
    const { errorLogger, payloads } = recordingLogger(async () => ({ data: true }));
    installFatalErrorHandlers({ process: host, errorLogger });

    emitter.emit("unhandledRejection", "not an error");
    await settle();

    expect(payloads[0]).toEqual(expect.objectContaining({ message: "not an error", page: "process:unhandledRejection" }));
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("exits once the flush window passes even if the log write never settles", async () => {
    vi.useFakeTimers();
    try {
      const { emitter, exit, host } = fakeProcess();
      const { errorLogger } = recordingLogger(() => new Promise(() => undefined));
      installFatalErrorHandlers({ process: host, errorLogger, flushTimeoutMs: 2_000 });

      emitter.emit("uncaughtException", new Error("database is gone"));
      await vi.advanceTimersByTimeAsync(1_999);
      expect(exit).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      expect(exit).toHaveBeenCalledWith(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("exits even when the logger itself throws", async () => {
    const { emitter, exit, host } = fakeProcess();
    const { errorLogger } = recordingLogger(() => {
      throw new Error("logger broken");
    });
    installFatalErrorHandlers({ process: host, errorLogger });

    emitter.emit("uncaughtException", new Error("boom"));
    await settle();

    expect(exit).toHaveBeenCalledWith(1);
  });

  it("records only the first fatal error when a second arrives while exiting", async () => {
    const { emitter, exit, host } = fakeProcess();
    const { errorLogger, payloads } = recordingLogger(async () => ({ data: true }));
    installFatalErrorHandlers({ process: host, errorLogger });

    emitter.emit("uncaughtException", new Error("first"));
    emitter.emit("unhandledRejection", new Error("second"));
    await settle();

    expect(payloads.map((payload) => payload.message)).toEqual(["first"]);
    expect(exit).toHaveBeenCalledTimes(1);
  });
});
