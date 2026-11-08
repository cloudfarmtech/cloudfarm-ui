/**
 * @vitest-environment node
 */
/**
 * refresh-message.test.ts — pins the manual/auto Refresh toast body noun per
 * resource config, and the noun-safe generic fallback.
 *
 * A config that omits `refreshMessage` would show another resource's noun
 * (e.g. "Showing the latest instances." on a networks Refresh). So every config
 * declares its own noun, and the fallback is the noun-free
 * DEFAULT_REFRESH_MESSAGE.
 *
 * The resolution under test is exactly ResourceListClient's expression
 * `config.refreshMessage ?? DEFAULT_REFRESH_MESSAGE`.
 */

import { describe, it, expect } from "vitest";

import { DEFAULT_REFRESH_MESSAGE } from "./_lib/list-adapter";
import { networksConfig } from "./network-config";
import { snapshotsConfig } from "./snapshot-config";
import { securityGroupsConfig } from "./security-group-config";
import { vmsConfig } from "./resource-config";

/** Mirrors ResourceListClient.refreshNow's toast-body resolution. */
const refreshBody = (msg: string | undefined) => msg ?? DEFAULT_REFRESH_MESSAGE;

describe("refresh toast body noun", () => {
  it("each config yields its own resource noun (never another resource's)", () => {
    expect(refreshBody(networksConfig.refreshMessage)).toBe(
      "Showing the latest networks.",
    );
    expect(refreshBody(snapshotsConfig.refreshMessage)).toBe(
      "Showing the latest snapshots.",
    );
    expect(refreshBody(securityGroupsConfig.refreshMessage)).toBe(
      "Showing the latest security groups.",
    );
    expect(refreshBody(vmsConfig.refreshMessage)).toBe(
      "Showing the latest instances.",
    );
  });

  it("no config leans on the fallback for its refresh body", () => {
    for (const config of [
      networksConfig,
      snapshotsConfig,
      securityGroupsConfig,
      vmsConfig,
    ]) {
      expect(config.refreshMessage).toBeDefined();
    }
  });

  it("the generic fallback is noun-safe (no resource noun leaks in)", () => {
    expect(DEFAULT_REFRESH_MESSAGE).toBe("Showing the latest results.");
    expect(refreshBody(undefined)).toBe("Showing the latest results.");
  });
});
