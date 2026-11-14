import { render, act, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Mock the branded sonner adapter so we assert the store→sonner mapping without
// touching the DOM toaster.
vi.mock("@/components/ui/sonner", () => {
  const toast = Object.assign(vi.fn(), {
    loading: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    dismiss: vi.fn(),
  });
  return { toast, Toaster: () => null };
});

import { toast } from "@/components/ui/sonner";
import { useOperationsStore } from "./operations-store";
import { OperationToaster } from "./operation-toaster";

const store = useOperationsStore;

afterEach(() => {
  store.getState().clear();
  vi.clearAllMocks();
});

describe("OperationToaster — store → sonner mapping", () => {
  it("maps pending → loading, then in place to success by the same id", async () => {
    render(<OperationToaster />);

    let id = "";
    act(() => {
      id = store.getState().start({ title: "Creating volume" });
    });

    await waitFor(() =>
      expect(toast.loading).toHaveBeenCalledWith(
        "Creating volume",
        expect.objectContaining({ id }),
      ),
    );

    act(() => store.getState().succeed(id, { title: "Volume created" }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Volume created",
        expect.objectContaining({ id }),
      ),
    );
  });

  it("maps processing to a loading toast under the same id", async () => {
    render(<OperationToaster />);
    let id = "";
    act(() => {
      id = store.getState().start({ title: "Creating volume" });
    });
    act(() => store.getState().setProcessing(id, { description: "provisioning…" }));

    await waitFor(() =>
      expect(toast.loading).toHaveBeenCalledWith(
        "Creating volume",
        expect.objectContaining({ id, description: "provisioning…" }),
      ),
    );
  });

  it("maps fail → error toast with the message under the same id", async () => {
    render(<OperationToaster />);
    let id = "";
    act(() => {
      id = store.getState().start({ title: "Deleting volume" });
    });
    act(() => store.getState().fail(id, "Request failed (409)."));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Deleting volume",
        expect.objectContaining({ id, description: "Request failed (409)." }),
      ),
    );
  });

  it("appends the HTTP code to the error description when errorCode is set", async () => {
    render(<OperationToaster />);
    let id = "";
    act(() => {
      id = store.getState().start({ title: "Deleting snapshot" });
    });
    act(() =>
      store.getState().fail(id, "Snapshot has dependent volumes.", { errorCode: 400 }),
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Deleting snapshot",
        expect.objectContaining({
          id,
          description: "Snapshot has dependent volumes. (HTTP 400)",
        }),
      ),
    );
  });

  it("dismisses the sonner toast when the operation is removed", async () => {
    render(<OperationToaster />);
    let id = "";
    act(() => {
      id = store.getState().start({ title: "Creating volume" });
    });
    await waitFor(() => expect(toast.loading).toHaveBeenCalled());

    act(() => store.getState().remove(id));

    await waitFor(() => expect(toast.dismiss).toHaveBeenCalledWith(id));
  });
});

describe("OperationToaster — accepted renders with success's affordance", () => {
  it("maps pending → accepted in place, with success's affordance and short timer", async () => {
    render(<OperationToaster />);

    let id = "";
    act(() => {
      id = store.getState().start({ title: "Creating Load Balancer web-lb" });
    });
    act(() =>
      store.getState().accept(id, { title: "Load Balancer “web-lb” is being created" }),
    );

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Load Balancer “web-lb” is being created",
        expect.objectContaining({ id, duration: 4_500 }),
      ),
    );
    // An accepted operation is finished — it must not leave a spinner behind.
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("self-dismisses: the auto-close hook drops the op, which dismisses the toast", async () => {
    render(<OperationToaster />);

    let id = "";
    act(() => {
      id = store.getState().start({ title: "Creating Volume data-01" });
    });
    act(() => store.getState().accept(id, { title: "Volume “data-01” is being created" }));

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const opts = vi.mocked(toast.success).mock.calls.at(-1)![1] as {
      onAutoClose: () => void;
    };

    act(() => opts.onAutoClose());
    expect(store.getState().operations).toHaveLength(0);
    await waitFor(() => expect(toast.dismiss).toHaveBeenCalledWith(id));
  });

  it("an action click runs the action, then drops the op (sonner skips onDismiss)", async () => {
    render(<OperationToaster />);
    const retry = vi.fn();

    let id = "";
    act(() => {
      id = store.getState().start({ title: "Deleting Volume data-01" });
    });
    act(() => store.getState().fail(id, "Volume is busy.", { action: { label: "Retry", onClick: retry } }));

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    const opts = vi.mocked(toast.error).mock.calls.at(-1)![1] as {
      action: { label: string; onClick: () => void };
    };
    expect(opts.action.label).toBe("Retry");

    act(() => opts.action.onClick());
    expect(retry).toHaveBeenCalledTimes(1);
    expect(store.getState().operations).toHaveLength(0);
    await waitFor(() => expect(toast.dismiss).toHaveBeenCalledWith(id));
  });

  it("maps a warning terminal to a persistent warning toast", async () => {
    render(<OperationToaster />);

    let id = "";
    act(() => {
      id = store.getState().start({ title: "Uploading 3 Files" });
    });
    act(() =>
      store.getState().warn(id, {
        title: "Uploaded 2 of 3 Files",
        description: "1 failed — hero@2x.png was rejected.",
        action: { label: "View details", onClick: () => {} },
      }),
    );

    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        "Uploaded 2 of 3 Files",
        expect.objectContaining({
          id,
          duration: Infinity,
          action: expect.objectContaining({ label: "View details" }),
        }),
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });
});
