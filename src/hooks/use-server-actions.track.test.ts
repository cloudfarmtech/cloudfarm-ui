/**
 * @vitest-environment node
 */
/**
 * use-server-actions.track.test.ts — notification-lifecycle unit tests for
 * the PURE tracked-toast pieces behind the Instance lifecycle actions:
 *   - the per-action message descriptor (present-participle pending + past success)
 *   - the server-ready predicate (status ∈ target && task_state == null)
 *   - the terminal-failure predicate (ERROR / UNKNOWN → surfaced fault)
 *
 * Mirrors `use-volume-actions.track.test.ts`. No React, no network.
 */

import { describe, it, expect } from "vitest";

import {
  LIFECYCLE_VERB,
  lifecycleMessages,
  isServerReady,
  serverFault,
  type LifecycleAction,
  type Terminal,
} from "./use-server-actions";

const ALL_ACTIONS: LifecycleAction[] = [
  "start",
  "stop",
  "reboot",
  "hardReboot",
  "pause",
  "unpause",
  "suspend",
  "resume",
  "shelve",
  "unshelve",
  "lock",
  "unlock",
  "delete",
];

const srv = (status: string, task: string | null = null, fault?: { message: string }) =>
  ({
    id: "srv-1",
    name: "web-prod-01",
    status,
    "OS-EXT-STS:task_state": task,
    fault,
  }) as Parameters<typeof serverFault>[0];

describe("LIFECYCLE_VERB — every lifecycle action carries a grammar verb", () => {
  it("has a verb for every action", () => {
    for (const a of ALL_ACTIONS) {
      expect(LIFECYCLE_VERB[a]).toBeTruthy();
      expect(typeof LIFECYCLE_VERB[a].gerund).toBe("string");
      expect(typeof LIFECYCLE_VERB[a].past).toBe("string");
      expect(typeof LIFECYCLE_VERB[a].base).toBe("string");
    }
  });
});

describe("lifecycleMessages — grammar: <Verb[state]> Instance <name>", () => {
  it("builds the start lifecycle copy with the instance name", () => {
    expect(lifecycleMessages("start", "web-prod-01")).toEqual({
      pending: "Starting Instance web-prod-01",
      success: "Started Instance web-prod-01",
      failure: "Failed to start Instance web-prod-01",
    });
  });

  it("builds stop / delete / lock copy", () => {
    expect(lifecycleMessages("stop", "web-prod-01")).toEqual({
      pending: "Stopping Instance web-prod-01",
      success: "Stopped Instance web-prod-01",
      failure: "Failed to stop Instance web-prod-01",
    });
    expect(lifecycleMessages("delete", "web-prod-01")).toEqual({
      pending: "Deleting Instance web-prod-01",
      success: "Deleted Instance web-prod-01",
      failure: "Failed to delete Instance web-prod-01",
    });
    expect(lifecycleMessages("lock", "web-prod-01")).toEqual({
      pending: "Locking Instance web-prod-01",
      success: "Locked Instance web-prod-01",
      failure: "Failed to lock Instance web-prod-01",
    });
  });

  it("distinguishes hard reboot from soft reboot in the pending copy", () => {
    expect(lifecycleMessages("reboot", "db-01").pending).toBe("Rebooting Instance db-01");
    expect(lifecycleMessages("hardReboot", "db-01").pending).toBe("Hard rebooting Instance db-01");
    // both settle to ACTIVE → "rebooted"
    expect(lifecycleMessages("hardReboot", "db-01").success).toBe("Hard rebooted Instance db-01");
  });
});

const ACTIVE: Terminal = { kind: "status", states: ["ACTIVE"] };

describe("isServerReady — status ∈ target && task_state == null", () => {
  it("ready when the target status is reached and task_state is null", () => {
    expect(isServerReady(ACTIVE, srv("ACTIVE", null))).toBe(true);
  });

  it("NOT ready while a task_state is still set, even at the target status", () => {
    expect(isServerReady(ACTIVE, srv("ACTIVE", "rebooting"))).toBe(false);
  });

  it("NOT ready at a non-target status", () => {
    expect(isServerReady(ACTIVE, srv("SHUTOFF", null))).toBe(false);
  });

  it("a multi-state terminal matches any listed status", () => {
    const shelved: Terminal = { kind: "status", states: ["SHELVED", "SHELVED_OFFLOADED"] };
    expect(isServerReady(shelved, srv("SHELVED_OFFLOADED", null))).toBe(true);
    expect(isServerReady(shelved, srv("SHELVED", null))).toBe(true);
    expect(isServerReady(shelved, srv("ACTIVE", null))).toBe(false);
  });

  it("a 'gone' or 'sync' terminal is never ready on a successful read", () => {
    expect(isServerReady({ kind: "gone" }, srv("ACTIVE", null))).toBe(false);
    expect(isServerReady({ kind: "sync" }, srv("ACTIVE", null))).toBe(false);
  });
});

describe("serverFault — ERROR / UNKNOWN are terminal failures", () => {
  it("surfaces the Nova fault message on ERROR", () => {
    expect(serverFault(srv("ERROR", null, { message: "No valid host was found." }))).toBe(
      "No valid host was found.",
    );
  });

  it("falls back to a default message when ERROR carries no fault", () => {
    expect(serverFault(srv("ERROR", null))).toMatch(/error state/i);
  });

  it("treats UNKNOWN as terminal failure too", () => {
    expect(serverFault(srv("UNKNOWN", null))).toMatch(/error state/i);
  });

  it("returns false for healthy / transitional statuses", () => {
    expect(serverFault(srv("ACTIVE", null))).toBe(false);
    expect(serverFault(srv("BUILD", "spawning"))).toBe(false);
    expect(serverFault(srv("SHUTOFF", null))).toBe(false);
  });
});
