/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import {
  restoreBlockMessage,
  restoreConstraint,
  restoreDefaultVolumeGb,
  type RestoreSource,
} from "./databases-restore";

const ready = (over: Partial<Extract<RestoreSource, { state: "ready" }>> = {}): RestoreSource => ({
  state: "ready",
  id: "bk-1",
  name: "appdb-nightly",
  datastoreType: "MariaDB",
  versionName: "11.4",
  minVolumeGb: 2,
  ...over,
});

describe("restoreBlockMessage", () => {
  it("is null for a plain create and for a ready backup whose type is offered", () => {
    expect(restoreBlockMessage(undefined, ["MariaDB"])).toBeNull();
    expect(restoreBlockMessage(ready(), ["MySQL", "MariaDB"])).toBeNull();
  });

  it("states each way the backup cannot be restored, as one clause with no full stop", () => {
    expect(restoreBlockMessage({ state: "loading" }, ["MariaDB"])).toBe("The backup is still loading");
    expect(restoreBlockMessage({ state: "error", retry: () => {} }, ["MariaDB"])).toBe("Couldn’t load the backup");
    expect(restoreBlockMessage({ state: "missing" }, ["MariaDB"])).toBe("This backup no longer exists");
    expect(restoreBlockMessage({ state: "blocked", name: "b", reason: "the backup failed" }, ["MariaDB"])).toBe(
      "This backup can’t be restored: the backup failed",
    );
    expect(restoreBlockMessage(ready({ datastoreType: "Redis" }), ["MariaDB"])).toBe(
      "Redis isn’t offered for new databases",
    );
  });

  it("does not judge a ready backup against a datastore list that has not settled", () => {
    expect(restoreBlockMessage(ready(), null)).toBe("The backup is still loading");
  });
});

describe("restoreConstraint", () => {
  it("is absent for a plain create", () => {
    expect(restoreConstraint(undefined, ["MariaDB"])).toBeUndefined();
  });

  it("carries the block and the backup's minimum volume", () => {
    expect(restoreConstraint(ready({ minVolumeGb: 45 }), ["MariaDB"])).toEqual({ block: null, minVolumeGb: 45 });
    expect(restoreConstraint({ state: "missing" }, ["MariaDB"])).toEqual({
      block: "This backup no longer exists",
      minVolumeGb: 1,
    });
  });
});

describe("restoreDefaultVolumeGb", () => {
  it("is the usual 20 unless the backup needs more", () => {
    expect(restoreDefaultVolumeGb(2)).toBe(20);
    expect(restoreDefaultVolumeGb(45)).toBe(45);
  });
});
