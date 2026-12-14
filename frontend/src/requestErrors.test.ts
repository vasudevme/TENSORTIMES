import { describe, expect, it } from "vitest";
import {
  getApiErrorMessage,
  getNetworkErrorMessage,
} from "./requestErrors";

describe("request error messages", () => {
  it("explains rate limits while preserving the server's daily quota message", () => {
    expect(getApiErrorMessage(429, null, "ask the assistant")).toContain(
      "reached today's limit",
    );
    expect(
      getApiErrorMessage(
        429,
        "You have reached the daily limit of 10 AI requests.",
        "ask the assistant",
      ),
    ).toBe("You have reached the daily limit of 10 AI requests.");
  });

  it("gives a useful message when a request loses network connectivity", () => {
    expect(getNetworkErrorMessage("load news")).toContain(
      "Check your internet connection",
    );
  });

  it("provides service and validation guidance for common API failures", () => {
    expect(getApiErrorMessage(503, null, "load news")).toContain(
      "temporarily unavailable",
    );
    expect(getApiErrorMessage(422, null, "submit the report")).toContain(
      "invalid",
    );
  });
});
