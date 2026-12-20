/**
 * use-restore-source.test.tsx — how `/databases/new?backup=<id>` resolves its
 * backup from the project's backup list: every outcome the form must fail
 * closed on, and the one it may proceed on.
 *
 * The scope is stubbed so the query enables without a real login, and
 * `listBackups` is the only client call replaced.
 */

import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const scope = vi.hoisted(() => ({ projectId: "proj-1" as string | null, region: "fra1" }));

vi.mock("@/hooks/use-overview", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-overview")>();
  return { ...actual, useScope: () => scope };
});
vi.mock("@/lib/openstack/trove", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/trove")>();
  return { ...actual, listBackups: vi.fn() };
});

import * as trove from "@/lib/openstack/trove";
import { useRestoreSource } from "./use-create-database";

const backup = (over: Partial<trove.TroveBackup> & { id: string }): trove.TroveBackup => ({
  name: "appdb-nightly",
  status: "COMPLETED",
  created: "2026-09-20T03:00:00",
  instance_id: "i-1",
  size: 1.42,
  datastore: { type: "MariaDB", version: "11.4", version_id: "v-114" },
  ...over,
});

function run(backupId: string | null | undefined) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useRestoreSource(backupId), { wrapper });
}

describe("useRestoreSource", () => {
  beforeEach(() => {
    scope.projectId = "proj-1";
    vi.mocked(trove.listBackups).mockReset();
  });

  it("is undefined without a backup param, and reads nothing", () => {
    const { result } = run(null);
    expect(result.current).toBeUndefined();
    expect(trove.listBackups).not.toHaveBeenCalled();
  });

  it("is loading until the list arrives", async () => {
    vi.mocked(trove.listBackups).mockReturnValue(new Promise(() => {}));
    const { result } = run("bk-1");
    expect(result.current).toEqual({ state: "loading" });
  });

  it("is loading, never missing, while the project scope is unresolved", () => {
    scope.projectId = null;
    const { result } = run("bk-1");
    expect(result.current).toEqual({ state: "loading" });
    expect(trove.listBackups).not.toHaveBeenCalled();
  });

  it("is ready for a completed backup, with its datastore and the smallest volume that holds it", async () => {
    vi.mocked(trove.listBackups).mockResolvedValue({ backups: [backup({ id: "bk-1", size: 44.3 })] });
    const { result } = run("bk-1");
    await waitFor(() => expect(result.current?.state).toBe("ready"));
    expect(result.current).toEqual({
      state: "ready",
      id: "bk-1",
      name: "appdb-nightly",
      datastoreType: "MariaDB",
      versionId: "v-114",
      versionName: "11.4",
      minVolumeGb: 45,
    });
  });

  it("is missing when the list does not hold the backup", async () => {
    vi.mocked(trove.listBackups).mockResolvedValue({ backups: [backup({ id: "other" })] });
    const { result } = run("bk-1");
    await waitFor(() => expect(result.current?.state).toBe("missing"));
  });

  it("is blocked, with the reason, for a backup that cannot be restored", async () => {
    vi.mocked(trove.listBackups).mockResolvedValue({ backups: [backup({ id: "bk-1", status: "FAILED" })] });
    const { result } = run("bk-1");
    await waitFor(() => expect(result.current?.state).toBe("blocked"));
    expect(result.current).toEqual({ state: "blocked", name: "appdb-nightly", reason: "the backup failed" });
  });

  it("is blocked for a backup with no datastore", async () => {
    vi.mocked(trove.listBackups).mockResolvedValue({ backups: [backup({ id: "bk-1", datastore: undefined })] });
    const { result } = run("bk-1");
    await waitFor(() => expect(result.current?.state).toBe("blocked"));
    expect(result.current).toMatchObject({ reason: "its datastore is unknown" });
  });

  it("is an error with a retry when the list fails to load", async () => {
    vi.mocked(trove.listBackups).mockRejectedValueOnce(new Error("503"));
    const { result } = run("bk-1");
    await waitFor(() => expect(result.current?.state).toBe("error"));

    vi.mocked(trove.listBackups).mockResolvedValue({ backups: [backup({ id: "bk-1" })] });
    if (result.current?.state === "error") result.current.retry();
    await waitFor(() => expect(result.current?.state).toBe("ready"));
  });
});
