/**
 * @vitest-environment node
 */
/**
 * use-bulk-server-actions.track.test.ts — unit tests for the bulk tracked-op
 * copy, which follows the shared notification grammar: batch titles read
 * "<Verb> <N> Instances"; the single-target form reuses the single-resource
 * grammar; the done/skipped/failed tally rides the description (`bulkOpSummary`,
 * tested in list-logic).
 */

import { describe, it, expect } from "vitest";

import {
  BULK_VERB,
  bulkServerPendingTitle,
  bulkServerSingleTitle,
  bulkServerTitle,
} from "./use-bulk-server-actions";

describe("bulkServerPendingTitle — in-progress fan-out title", () => {
  it("counts and pluralizes the instances", () => {
    expect(bulkServerPendingTitle("stop", 1)).toBe("Stopping 1 Instances");
    expect(bulkServerPendingTitle("stop", 3)).toBe("Stopping 3 Instances");
  });

  it("uses the grammar verb per action", () => {
    expect(bulkServerPendingTitle("start", 2)).toBe("Starting 2 Instances");
    expect(bulkServerPendingTitle("delete", 5)).toBe("Deleting 5 Instances");
    expect(bulkServerPendingTitle("softreboot", 2)).toBe("Rebooting 2 Instances");
    expect(bulkServerPendingTitle("hardreboot", 2)).toBe("Hard rebooting 2 Instances");
  });
});

describe("bulkServerTitle — batch terminal titles", () => {
  it("all succeed → past tense; partial → 'X of N'; none → 'Failed to …'", () => {
    expect(bulkServerTitle("success", "delete", 5)).toBe("Deleted 5 Instances");
    expect(bulkServerTitle("success", "delete", 5, 3)).toBe("Deleted 3 of 5 Instances");
    expect(bulkServerTitle("error", "delete", 5)).toBe("Failed to delete 5 Instances");
  });
});

describe("bulkServerSingleTitle — single-target reuses the single-resource grammar", () => {
  it("pending / success / error", () => {
    expect(bulkServerSingleTitle("pending", "stop", "web-01")).toBe("Stopping Instance web-01");
    expect(bulkServerSingleTitle("success", "stop", "web-01")).toBe("Stopped Instance web-01");
    expect(bulkServerSingleTitle("error", "stop", "web-01")).toBe("Failed to stop Instance web-01");
  });
});

describe("BULK_VERB — every bulk action key carries a grammar verb", () => {
  it("has gerund + past + base for each", () => {
    for (const verb of Object.values(BULK_VERB)) {
      expect(verb.gerund).toMatch(/ing/i);
      expect(verb.past).toBeTruthy();
      expect(verb.base).toBeTruthy();
    }
  });
});
