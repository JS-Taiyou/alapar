import { describe, expect, it, vi } from "vite-plus/test";
import { afterResponse } from "./background";

describe("afterResponse", () => {
  it("hands the work to waitUntil, which is what lets it outlive the response", () => {
    const waitUntil = vi.fn();
    const work = Promise.resolve();
    afterResponse({ locals: { cfContext: { waitUntil } } }, work);
    expect(waitUntil).toHaveBeenCalledTimes(1);
    expect(waitUntil).toHaveBeenCalledWith(work);
  });

  it("does nothing on a runtime without an execution context", () => {
    const work = Promise.resolve();
    expect(() => afterResponse({ locals: {} }, work)).not.toThrow();
  });
});
