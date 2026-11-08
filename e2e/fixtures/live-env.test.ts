import { describe, it, expect, afterEach } from "vitest";
import { assertLiveCredentials } from "./live-env";

type LiveVar = "LIVE_REGION" | "LIVE_USERNAME" | "LIVE_PASSWORD";

const saved: Record<LiveVar, string | undefined> = {
  LIVE_REGION: process.env.LIVE_REGION,
  LIVE_USERNAME: process.env.LIVE_USERNAME,
  LIVE_PASSWORD: process.env.LIVE_PASSWORD,
};

/**
 * Restore one variable to the value it had before the suite ran.
 *
 * Assigning `undefined` to a `process.env` key does NOT delete it — Node
 * coerces the value, so the key comes back holding the STRING "undefined",
 * which `assertLiveCredentials` then reads as present. Delete it instead.
 */
function restore(name: LiveVar, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

afterEach(() => {
  for (const name of Object.keys(saved) as LiveVar[]) restore(name, saved[name]);
});

describe("assertLiveCredentials", () => {
  it("names every missing variable in one message", () => {
    delete process.env.LIVE_REGION;
    delete process.env.LIVE_USERNAME;
    delete process.env.LIVE_PASSWORD;
    expect(() => assertLiveCredentials()).toThrow(/LIVE_REGION.*LIVE_USERNAME.*LIVE_PASSWORD/);
  });

  it("names only the one that is missing", () => {
    process.env.LIVE_REGION = "region-one";
    process.env.LIVE_USERNAME = "someone";
    delete process.env.LIVE_PASSWORD;
    expect(() => assertLiveCredentials()).toThrow(/LIVE_PASSWORD/);
    expect(() => assertLiveCredentials()).not.toThrow(/LIVE_USERNAME/);
  });

  it("requires the region, which has no default", () => {
    delete process.env.LIVE_REGION;
    process.env.LIVE_USERNAME = "someone";
    process.env.LIVE_PASSWORD = "something";
    expect(() => assertLiveCredentials()).toThrow(/LIVE_REGION/);
  });

  it("skips the region when the spec does not assert it", () => {
    delete process.env.LIVE_REGION;
    process.env.LIVE_USERNAME = "someone";
    process.env.LIVE_PASSWORD = "something";
    expect(() => assertLiveCredentials({ region: false })).not.toThrow();
  });

  it("is silent when all three are present", () => {
    process.env.LIVE_REGION = "region-one";
    process.env.LIVE_USERNAME = "someone";
    process.env.LIVE_PASSWORD = "something";
    expect(() => assertLiveCredentials()).not.toThrow();
  });
});

describe("the suite's own env restore", () => {
  it("deletes a key whose saved value was undefined, rather than writing \"undefined\"", () => {
    delete process.env.LIVE_USERNAME;
    restore("LIVE_USERNAME", undefined);
    expect("LIVE_USERNAME" in process.env).toBe(false);
    expect(() => assertLiveCredentials()).toThrow(/LIVE_USERNAME/);
  });

  it("assigns a key whose saved value was a string", () => {
    restore("LIVE_USERNAME", "someone");
    expect(process.env.LIVE_USERNAME).toBe("someone");
  });
});
