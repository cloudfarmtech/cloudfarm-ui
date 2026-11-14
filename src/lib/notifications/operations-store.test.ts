/**
 * @vitest-environment node
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  useOperationsStore,
  isInFlightStatus,
} from "./operations-store";

const store = useOperationsStore;

afterEach(() => {
  store.getState().clear();
});

describe("operations store — state machine", () => {
  it("start() adds a pending operation and returns its id", () => {
    const id = store.getState().start({ title: "Creating volume" });

    const ops = store.getState().operations;
    expect(ops).toHaveLength(1);
    expect(id).toBeTruthy();
    expect(ops[0]).toMatchObject({
      id,
      status: "pending",
      title: "Creating volume",
    });
    expect(typeof ops[0].createdAt).toBe("number");
  });

  it("start() honours a caller-supplied id", () => {
    const id = store.getState().start({ id: "op-fixed", title: "X" });
    expect(id).toBe("op-fixed");
    expect(store.getState().operations[0].id).toBe("op-fixed");
  });

  it("setProcessing() moves pending → processing and applies a patch", () => {
    const id = store.getState().start({ title: "Creating volume" });
    store.getState().setProcessing(id, { description: "provisioning…" });

    const op = store.getState().operations.find((o) => o.id === id)!;
    expect(op.status).toBe("processing");
    expect(op.description).toBe("provisioning…");
  });

  it("succeed() moves to success and applies a patch", () => {
    const id = store.getState().start({ title: "Creating volume" });
    store.getState().succeed(id, { title: "Volume created" });

    const op = store.getState().operations.find((o) => o.id === id)!;
    expect(op.status).toBe("success");
    expect(op.title).toBe("Volume created");
  });

  it("fail() moves to error and records the message", () => {
    const id = store.getState().start({ title: "Creating volume" });
    const retry = { label: "Retry", onClick: () => {} };
    store.getState().fail(id, "Request failed (409).", { action: retry });

    const op = store.getState().operations.find((o) => o.id === id)!;
    expect(op.status).toBe("error");
    expect(op.error).toBe("Request failed (409).");
    expect(op.action).toBe(retry);
  });

  it("a terminal operation is final: later transitions leave it untouched", () => {
    const ok = store.getState().start({ title: "Creating volume" });
    store.getState().succeed(ok, { title: "Created Volume data-01" });
    store.getState().fail(ok, "late failure");
    store.getState().setProcessing(ok);
    expect(store.getState().operations[0]).toMatchObject({
      status: "success",
      title: "Created Volume data-01",
    });
    expect(store.getState().operations[0].error).toBeUndefined();

    const bad = store.getState().start({ title: "Deleting volume" });
    store.getState().fail(bad, "Volume is busy.");
    store.getState().succeed(bad, { title: "Deleted Volume data-01" });
    expect(store.getState().operations[1]).toMatchObject({
      status: "error",
      error: "Volume is busy.",
      title: "Deleting volume",
    });
  });

  it("mutating actions on an unknown id are no-ops", () => {
    expect(() => store.getState().setProcessing("nope")).not.toThrow();
    expect(() => store.getState().succeed("nope")).not.toThrow();
    expect(() => store.getState().fail("nope", "x")).not.toThrow();
    expect(store.getState().operations).toHaveLength(0);
  });

  it("remove() drops a single operation", () => {
    const a = store.getState().start({ title: "A" });
    const b = store.getState().start({ title: "B" });
    store.getState().remove(a);

    const ops = store.getState().operations;
    expect(ops).toHaveLength(1);
    expect(ops[0].id).toBe(b);
  });

  it("clear() empties the registry", () => {
    store.getState().start({ title: "A" });
    store.getState().start({ title: "B" });
    store.getState().clear();
    expect(store.getState().operations).toHaveLength(0);
  });
});

const inFlight = () =>
  store.getState().operations.filter((op) => isInFlightStatus(op.status)).length;

describe("isInFlightStatus", () => {
  it("is true for pending + processing only", () => {
    const a = store.getState().start({ title: "A" }); // pending
    const b = store.getState().start({ title: "B" });
    store.getState().setProcessing(b); // processing
    const c = store.getState().start({ title: "C" });
    store.getState().succeed(c); // success
    const d = store.getState().start({ title: "D" });
    store.getState().fail(d, "x"); // error

    expect(inFlight()).toBe(2);

    store.getState().succeed(a);
    expect(inFlight()).toBe(1);
  });
});

/**
 * The `accepted` terminal — the shared-pattern contract every accept-and-return
 * operation relies on. Asserted ONCE here rather than per consumer: the hooks'
 * own tests assert their titles, this asserts the lifecycle those titles land
 * in.
 */
describe("operations store — accepted terminal", () => {
  it("accept() is terminal and distinguishable from a confirmed success", () => {
    const id = store.getState().start({ title: "Creating Volume data-01" });
    store.getState().accept(id, { title: "Volume “data-01” is being created" });

    expect(store.getState().operations[0]).toMatchObject({
      id,
      status: "accepted",
      title: "Volume “data-01” is being created",
    });
  });

  it("accept() carries the same patch slots as succeed() (description + action)", () => {
    const id = store.getState().start({ title: "Creating Backup nightly" });
    const action = { label: "Open backups", onClick: () => {} };
    store.getState().accept(id, { description: "Full backup of web-data.", action });

    expect(store.getState().operations[0]).toMatchObject({
      status: "accepted",
      // The pending title survives when the patch does not replace it.
      title: "Creating Backup nightly",
      description: "Full backup of web-data.",
      action,
    });
  });

  it("an accepted operation is no longer in flight", () => {
    const id = store.getState().start({ title: "Resizing Kubernetes Cluster prod" });
    expect(inFlight()).toBe(1);

    store.getState().accept(id);
    expect(inFlight()).toBe(0);
  });

  it("accept() leaves an unknown id alone", () => {
    const id = store.getState().start({ title: "A" });
    store.getState().accept("op-nope");

    expect(store.getState().operations).toHaveLength(1);
    expect(store.getState().operations[0]).toMatchObject({ id, status: "pending" });
  });

  it("remove() drops an accepted operation the same way it drops a success", () => {
    const id = store.getState().start({ title: "A" });
    store.getState().accept(id);
    store.getState().remove(id);

    expect(store.getState().operations).toHaveLength(0);
  });

  describe("setProgress", () => {
    it("records a percentage on an in-flight operation", () => {
      const id = store.getState().start({ title: "Uploading" });
      store.getState().setProgress(id, 42);

      expect(store.getState().operations[0].progress).toBe(42);
    });

    it("keeps updating while the operation is processing", () => {
      const id = store.getState().start({ title: "Uploading" });
      store.getState().setProcessing(id);
      store.getState().setProgress(id, 80);

      expect(store.getState().operations[0].progress).toBe(80);
    });

    // A chunk callback can land after the upload already failed. Letting it
    // through would put a progress rail on an error toast.
    it("ignores progress once the operation is terminal", () => {
      const id = store.getState().start({ title: "Uploading" });
      store.getState().fail(id, "Connection lost");
      store.getState().setProgress(id, 99);

      expect(store.getState().operations[0].progress).toBeUndefined();
      expect(store.getState().operations[0].status).toBe("error");
    });

    it("is a no-op for an unknown id", () => {
      store.getState().setProgress("nope", 50);
      expect(store.getState().operations).toHaveLength(0);
    });
  });

  it("warn() lands a terminal warning carrying its patch", () => {
    const store = useOperationsStore.getState();
    store.start({ id: "up-1", title: "Uploading 3 Files" });
    store.warn("up-1", {
      title: "Uploaded 2 of 3 Files",
      description: "1 failed — hero@2x.png was rejected.",
      action: { label: "View details", onClick: () => {} },
    });

    const op = useOperationsStore.getState().operations.find((o) => o.id === "up-1");
    expect(op?.status).toBe("warning");
    expect(op?.title).toBe("Uploaded 2 of 3 Files");
    expect(op?.action?.label).toBe("View details");
  });
});
