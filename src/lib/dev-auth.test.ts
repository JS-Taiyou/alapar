import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { devAuthActive } from "./dev-auth";

// dev-auth.ts reads `isDev`/`env` from ./env. The mock replaces that module so
// the switch is driven entirely by this state — never by the real
// import.meta.env.DEV of the test runner. Off outside dev, the login that
// accepts any password must not be reachable.
const envMock = vi.hoisted(() => ({
  isDev: true,
  vars: new Map<string, string | undefined>(),
}));

vi.mock("./env", () => ({
  env: (name: string) => envMock.vars.get(name),
  get isDev() {
    return envMock.isDev;
  },
}));

beforeEach(() => {
  envMock.isDev = true;
  envMock.vars.clear();
});

describe("devAuthActive", () => {
  it("is active in dev with DEV_AUTH unset", () => {
    expect(devAuthActive()).toBe(true);
  });

  it("is off in dev with DEV_AUTH=off", () => {
    envMock.vars.set("DEV_AUTH", "off");
    expect(devAuthActive()).toBe(false);
  });

  it("is off outside dev even with DEV_AUTH unset", () => {
    envMock.isDev = false;
    expect(devAuthActive()).toBe(false);
  });

  it("treats any DEV_AUTH value other than 'off' as on", () => {
    envMock.vars.set("DEV_AUTH", "1");
    expect(devAuthActive()).toBe(true);
  });
});
