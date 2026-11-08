/**
 * @vitest-environment node
 *
 * bulk-delete.test.ts — the contract of the shared delete fan-out, once, for
 * every list surface that runs on it. The store is REAL, so what these tests
 * read is what the toast shows.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  runBulkDelete,
  runConfirmedBulkDelete,
  type BulkDeleteConfig,
  type ConfirmedBulkDeleteConfig,
} from "./bulk-delete";
import { useOperationsStore } from "./operations-store";

/** The one live operation — the runner drives exactly one per call. */
function liveOp() {
  const ops = useOperationsStore.getState().operations;
  return ops[ops.length - 1];
}

function config(over: Partial<BulkDeleteConfig> = {}): BulkDeleteConfig {
  return {
    type: "backups",
    deleteOne: vi.fn(async () => undefined),
    fault: (err) => (err as Error).message,
    describe: (n) => (n === 1 ? "Removing the backup…" : `Removing ${n} backups…`),
    invalidate: vi.fn(),
    ...over,
  };
}

const rows = [
  { id: "b1", name: "nightly-1" },
  { id: "b2", name: "nightly-2" },
  { id: "b3", name: "nightly-3" },
];

describe("runBulkDelete", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useOperationsStore.getState().clear();
  });

  it("no targets → no operation, no request", async () => {
    const cfg = config();
    await runBulkDelete([], cfg);
    expect(cfg.deleteOne).not.toHaveBeenCalled();
    expect(useOperationsStore.getState().operations).toHaveLength(0);
  });

  it("one row, accepted → ACCEPTED with the state-report title, list invalidated", async () => {
    const cfg = config();
    await runBulkDelete([rows[0]], cfg);
    expect(cfg.deleteOne).toHaveBeenCalledTimes(1);
    expect(cfg.deleteOne).toHaveBeenCalledWith(rows[0]);
    const op = liveOp();
    // A 202 never claims the row is gone.
    expect(op.status).toBe("accepted");
    expect(op.title).toContain("nightly-1");
    expect(op.title).toContain("is being deleted");
    expect(cfg.invalidate).toHaveBeenCalledTimes(1);
  });

  it("one row, refused → ERROR carrying the verbatim fault, Retry offered, NOT invalidated", async () => {
    const cfg = config({
      deleteOne: vi.fn(async () => {
        throw new Error("Backup has dependent backups. (HTTP 400)");
      }),
    });
    await runBulkDelete([rows[0]], cfg);
    const op = liveOp();
    expect(op.status).toBe("error");
    expect(op.error).toBe("Backup has dependent backups. (HTTP 400)");
    expect(op.action?.label).toBe("Retry");
    expect(cfg.invalidate).not.toHaveBeenCalled();
  });

  it("every row accepted → one ACCEPTED operation, one request per row", async () => {
    const cfg = config();
    await runBulkDelete(rows, cfg);
    expect(cfg.deleteOne).toHaveBeenCalledTimes(3);
    expect(liveOp().status).toBe("accepted");
    expect(useOperationsStore.getState().operations).toHaveLength(1);
  });

  it("every row refused → ERROR on the bulk title, nothing invalidated", async () => {
    const cfg = config({
      deleteOne: vi.fn(async () => {
        throw new Error("Snapshot has dependent volumes. (HTTP 400)");
      }),
    });
    await runBulkDelete(rows, cfg);
    const op = liveOp();
    expect(op.status).toBe("error");
    expect(op.error).toBe("Snapshot has dependent volumes. (HTTP 400)");
    expect(cfg.invalidate).not.toHaveBeenCalled();
  });

  it("partial → every row still attempted, ACCEPTED with the failed tally and the fault", async () => {
    const cfg = config({
      deleteOne: vi.fn(async (t) => {
        if (t.id === "b2") throw new Error("Backup has dependent backups. (HTTP 400)");
      }),
    });
    await runBulkDelete(rows, cfg);
    // One refusal does not abort the batch — attempt-and-report.
    expect(cfg.deleteOne).toHaveBeenCalledTimes(3);
    const op = liveOp();
    expect(op.status).toBe("accepted");
    expect(op.description).toContain("1 failed");
    expect(op.description).toContain("Backup has dependent backups. (HTTP 400)");
    // Something went through, so the list is stale either way.
    expect(cfg.invalidate).toHaveBeenCalledTimes(1);
  });

  it("Retry re-runs the failed rows only", async () => {
    const attempted: string[] = [];
    let b2Attempts = 0;
    const cfg = config({
      deleteOne: vi.fn(async (t) => {
        attempted.push(t.id);
        // b2 refuses once, then goes through — so the Retry lands somewhere.
        if (t.id === "b2" && ++b2Attempts === 1) {
          throw new Error("Backup has dependent backups. (HTTP 400)");
        }
      }),
    });
    await runBulkDelete(rows, cfg);
    const retry = liveOp().action;
    expect(retry?.label).toBe("Retry");

    attempted.length = 0;
    // The toast action is fire-and-forget (it returns void), so wait the second
    // run out rather than assuming `onClick` resolves it.
    retry?.onClick?.();
    await vi.waitFor(() => expect(liveOp().status).toBe("accepted"));
    // Retry keeps the row: only what failed is attempted again.
    expect(attempted).toEqual(["b2"]);
  });

  it("describe drives the pending body, and omitting it leaves the toast title-only", async () => {
    const withBody = config();
    await runBulkDelete(rows, withBody);
    const started = useOperationsStore.getState().operations[0];
    expect(started.description).toBe("Removing 3 backups…");

    useOperationsStore.getState().clear();
    const titleOnly = config({ describe: undefined });
    await runBulkDelete(rows, titleOnly);
    expect(useOperationsStore.getState().operations[0].description).toBeUndefined();
  });
});

/* -------------------------- the confirmed policy -------------------------- */

interface Labelled {
  id: string;
  label: string;
}

function confirmedConfig(
  over: Partial<ConfirmedBulkDeleteConfig<Labelled>> = {},
): ConfirmedBulkDeleteConfig<Labelled> {
  return {
    type: "key-manager",
    label: (t) => t.label,
    deleteOne: vi.fn(async () => undefined),
    fault: (err) => (err as Error).message,
    plural: "secrets",
    describe: (n) => (n === 1 ? "Removing the secret…" : `Removing ${n} secrets…`),
    invalidate: vi.fn(),
    ...over,
  };
}

const secrets: Labelled[] = [
  { id: "s1", label: "tls-prod" },
  { id: "s2", label: "tls-stage" },
  { id: "s3", label: "1a2b3c4d" },
];

describe("runConfirmedBulkDelete", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useOperationsStore.getState().clear();
  });

  it("one row → SUCCESS in the simple past, no Retry", async () => {
    const cfg = confirmedConfig();
    await runConfirmedBulkDelete([secrets[0]], cfg);
    const op = liveOp();
    // 204 and an immediate 404 on re-read: the toast may say it is done.
    expect(op.status).toBe("success");
    expect(op.description).toBe("tls-prod was removed.");
    // Nothing to retry — the service either did the work or refused outright.
    expect(op.action).toBeUndefined();
    expect(cfg.invalidate).toHaveBeenCalledTimes(1);
  });

  it("one row refused → ERROR quoting the service verbatim, still no Retry", async () => {
    const cfg = confirmedConfig({
      deleteOne: vi.fn(async () => {
        throw new Error("Secret not found.");
      }),
    });
    await runConfirmedBulkDelete([secrets[0]], cfg);
    const op = liveOp();
    expect(op.status).toBe("error");
    expect(op.error).toBe("Secret not found.");
    expect(op.action).toBeUndefined();
    expect(cfg.invalidate).not.toHaveBeenCalled();
  });

  it("every row refused → ERROR summarising, not quoting one row of many", async () => {
    const cfg = confirmedConfig({
      deleteOne: vi.fn(async () => {
        throw new Error("Secret not found.");
      }),
    });
    await runConfirmedBulkDelete(secrets, cfg);
    expect(liveOp().error).toBe("None of the selected secrets could be deleted.");
  });

  it("partial → SUCCESS with the failed tally, and the list refreshed", async () => {
    const cfg = confirmedConfig({
      deleteOne: vi.fn(async (t) => {
        if (t.id === "s2") throw new Error("Secret not found.");
      }),
    });
    await runConfirmedBulkDelete(secrets, cfg);
    expect(cfg.deleteOne).toHaveBeenCalledTimes(3);
    const op = liveOp();
    expect(op.status).toBe("success");
    expect(op.description).toBe("1 failed — some secrets could not be deleted. Check the list.");
    expect(cfg.invalidate).toHaveBeenCalledTimes(1);
  });

  it("describe sees the lone target, so a resource can name what it is deleting", async () => {
    // Certificates need this: a single pending signing request is toasted under
    // its own noun, a mixed selection under "certificates".
    const describe = vi.fn((n: number, single: Labelled | null) =>
      single ? `Removing ${single.label}…` : `Removing ${n} secrets…`,
    );
    await runConfirmedBulkDelete([secrets[2]], confirmedConfig({ describe }));
    expect(describe).toHaveBeenCalledWith(1, secrets[2]);

    describe.mockClear();
    await runConfirmedBulkDelete(secrets, confirmedConfig({ describe }));
    expect(describe).toHaveBeenCalledWith(3, null);
  });
});
