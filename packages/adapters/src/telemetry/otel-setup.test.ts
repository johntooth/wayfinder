import { describe, expect, it } from "vitest";
import { applyDefaultServiceName } from "./otel-setup";

describe("applyDefaultServiceName", () => {
  it("names the service when OTEL_SERVICE_NAME is not set", () => {
    const environment: NodeJS.ProcessEnv = {};
    applyDefaultServiceName("wayfinder-web", environment);
    expect(environment.OTEL_SERVICE_NAME).toBe("wayfinder-web");
  });

  it("treats an empty OTEL_SERVICE_NAME as not set", () => {
    const environment: NodeJS.ProcessEnv = { OTEL_SERVICE_NAME: "" };
    applyDefaultServiceName("wayfinder-api", environment);
    expect(environment.OTEL_SERVICE_NAME).toBe("wayfinder-api");
  });

  it("keeps a name the operator set", () => {
    const environment: NodeJS.ProcessEnv = { OTEL_SERVICE_NAME: "custom-api" };
    applyDefaultServiceName("wayfinder-api", environment);
    expect(environment.OTEL_SERVICE_NAME).toBe("custom-api");
  });
});
