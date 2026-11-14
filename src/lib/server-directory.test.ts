/**
 * @vitest-environment node
 */
/**
 * server-directory.test.ts — the shared instance id→name directory.
 *
 *  - N callers inside the stale window cost ONE `GET /servers`;
 *  - the entry lives under its own key, never the Servers list key, so a failed
 *    directory read rejects only its callers and never errors the Servers list;
 *  - invalidation makes the next caller read again;
 *  - the caller's query owns retry — the directory never retries on its own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";

vi.mock("@/lib/openstack/nova", () => ({ listServers: vi.fn(), getServer: vi.fn() }));

import { getServer, listServers } from "@/lib/openstack/nova";
import { qk } from "@/lib/query-keys";
import {
  SERVER_DIRECTORY_STALE_MS,
  fetchServerDirectory,
  invalidateServerDirectory,
  resolveServerNames,
  serverNameMap,
} from "./server-directory";

const mockListServers = vi.mocked(listServers);
const mockGetServer = vi.mocked(getServer);
const SCOPE = { projectId: "p1", region: "fra1" };
const DIR = { servers: [{ id: "s1", name: " web-01 " }, { id: "s2", name: "" }] };

/** The app's own defaults: `retry: 1` is what the directory must override. */
function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 30_000 } } });
}

beforeEach(() => {
  mockListServers.mockReset();
  mockListServers.mockResolvedValue(DIR);
  mockGetServer.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("fetchServerDirectory", () => {
  it("serves N concurrent callers with ONE network read", async () => {
    const qc = client();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => fetchServerDirectory(qc, SCOPE)),
    );
    expect(mockListServers).toHaveBeenCalledTimes(1);
    for (const r of results) expect(r).toBe(results[0]);
  });

  it("serves later callers from the cache inside the stale window, and reads again after it", async () => {
    vi.useFakeTimers();
    const qc = client();
    await fetchServerDirectory(qc, SCOPE);
    vi.advanceTimersByTime(SERVER_DIRECTORY_STALE_MS - 1_000);
    await fetchServerDirectory(qc, SCOPE);
    await fetchServerDirectory(qc, SCOPE);
    expect(mockListServers).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2_000);
    await fetchServerDirectory(qc, SCOPE);
    expect(mockListServers).toHaveBeenCalledTimes(2);
  });

  it("keeps one entry per project and region", async () => {
    const qc = client();
    await fetchServerDirectory(qc, SCOPE);
    await fetchServerDirectory(qc, { projectId: "p2", region: "fra1" });
    await fetchServerDirectory(qc, { projectId: "p1", region: "ams1" });
    expect(mockListServers).toHaveBeenCalledTimes(3);
  });

  it("lives under its own key, never the Servers list key", async () => {
    const qc = client();
    await fetchServerDirectory(qc, SCOPE);
    expect(qc.getQueryData(qk.serverDirectory.scoped("p1", "fra1"))).toBe(DIR);
    expect(qc.getQueryCache().findAll({ queryKey: qk.vms.all })).toHaveLength(0);
  });

  it("rejects only its own callers — the Servers list entry is untouched", async () => {
    const qc = client();
    qc.setQueryData(qk.vms.list("p1", "fra1"), { rows: ["kept"] });
    mockListServers.mockRejectedValue(new Error("nova down"));

    await expect(fetchServerDirectory(qc, SCOPE)).rejects.toThrow("nova down");
    // Each caller applies its own fallback, exactly as before.
    await expect(
      fetchServerDirectory(qc, SCOPE).catch(() => ({ servers: [] })),
    ).resolves.toEqual({ servers: [] });

    const servers = qc.getQueryState(qk.vms.list("p1", "fra1"));
    expect(servers?.status).toBe("success");
    expect(servers?.data).toEqual({ rows: ["kept"] });
  });

  it("does not retry on its own — the caller's query owns retry", async () => {
    const qc = client();
    mockListServers.mockRejectedValue(new Error("nova down"));
    await expect(fetchServerDirectory(qc, SCOPE)).rejects.toThrow();
    expect(mockListServers).toHaveBeenCalledTimes(1);
  });

  it("reads again after a failed read rather than caching the failure", async () => {
    const qc = client();
    mockListServers.mockRejectedValueOnce(new Error("nova down"));
    await expect(fetchServerDirectory(qc, SCOPE)).rejects.toThrow();
    await expect(fetchServerDirectory(qc, SCOPE)).resolves.toBe(DIR);
    expect(mockListServers).toHaveBeenCalledTimes(2);
  });
});

describe("invalidateServerDirectory", () => {
  it("makes the next caller read again inside the stale window, in every scope", async () => {
    const qc = client();
    await fetchServerDirectory(qc, SCOPE);
    await fetchServerDirectory(qc, { projectId: "p2", region: "fra1" });
    expect(mockListServers).toHaveBeenCalledTimes(2);

    await invalidateServerDirectory(qc);
    await fetchServerDirectory(qc, SCOPE);
    await fetchServerDirectory(qc, { projectId: "p2", region: "fra1" });
    expect(mockListServers).toHaveBeenCalledTimes(4);
  });

  it("does not cache a read that was in flight when the invalidation landed", async () => {
    const qc = client();
    const STALE_DIR = { servers: [{ id: "s1", name: "web-01" }] };
    const FRESH_DIR = { servers: [{ id: "s1", name: "web-01" }, { id: "s9", name: "new-vm" }] };
    let releaseFirst: (v: typeof STALE_DIR) => void = () => {};
    mockListServers
      .mockReturnValueOnce(
        new Promise((resolve) => {
          releaseFirst = resolve;
        }),
      )
      .mockResolvedValue(FRESH_DIR);

    // A join read starts before the create, the create invalidates, then the
    // pre-create answer arrives.
    const inFlight = fetchServerDirectory(qc, SCOPE);
    await invalidateServerDirectory(qc);
    releaseFirst(STALE_DIR);

    // The waiting caller gets the post-create answer, not the stale one …
    await expect(inFlight).resolves.toBe(FRESH_DIR);
    expect(mockListServers).toHaveBeenCalledTimes(2);
    // … and that is what is cached: the next caller inside the window reuses it.
    await expect(fetchServerDirectory(qc, SCOPE)).resolves.toBe(FRESH_DIR);
    expect(mockListServers).toHaveBeenCalledTimes(2);
  });

  it("bounds the re-reads when invalidations keep landing mid-read", async () => {
    const qc = client();
    mockListServers.mockImplementation(async () => {
      await invalidateServerDirectory(qc);
      return DIR;
    });
    await expect(fetchServerDirectory(qc, SCOPE)).resolves.toBe(DIR);
    expect(mockListServers).toHaveBeenCalledTimes(3);
  });

  it("leaves the Servers list alone", async () => {
    const qc = client();
    qc.setQueryData(qk.vms.list("p1", "fra1"), { rows: [] });
    await invalidateServerDirectory(qc);
    expect(qc.getQueryState(qk.vms.list("p1", "fra1"))?.isInvalidated).toBe(false);
  });
});

describe("serverNameMap", () => {
  it("maps id → trimmed name, falling back to the id for a blank name", () => {
    expect(Object.fromEntries(serverNameMap(DIR))).toEqual({ s1: "web-01", s2: "s2" });
  });
});

describe("resolveServerNames", () => {
  it("names every id the directory holds without a per-id read", async () => {
    const names = await resolveServerNames(client(), SCOPE, new Set(["s1", "s2"]));
    expect(names).toEqual({ s1: "web-01", s2: "s2" });
    expect(mockGetServer).not.toHaveBeenCalled();
  });

  it("reads exactly one GET /servers/{id} per id the directory does not hold", async () => {
    mockGetServer.mockResolvedValue({ server: { id: "x", name: " other-vm " } as never });
    const names = await resolveServerNames(client(), SCOPE, new Set(["s1", "x"]));
    expect(names).toEqual({ s1: "web-01", x: "other-vm" });
    expect(mockGetServer).toHaveBeenCalledTimes(1);
    expect(mockGetServer).toHaveBeenCalledWith("x");
  });

  it("leaves out an id whose per-id read fails, so the caller falls back to it", async () => {
    mockGetServer.mockRejectedValue(new Error("404"));
    await expect(resolveServerNames(client(), SCOPE, new Set(["s1", "x"]))).resolves.toEqual({
      s1: "web-01",
    });
  });

  it("reads per id when the directory read fails", async () => {
    mockListServers.mockRejectedValue(new Error("nova down"));
    mockGetServer.mockResolvedValue({ server: { id: "s1", name: "web-01" } as never });
    const names = await resolveServerNames(client(), SCOPE, new Set(["s1"]));
    expect(names).toEqual({ s1: "web-01" });
    expect(mockGetServer).toHaveBeenCalledTimes(1);
  });

  it("reads nothing for an empty set", async () => {
    await expect(resolveServerNames(client(), SCOPE, new Set())).resolves.toEqual({});
    expect(mockListServers).not.toHaveBeenCalled();
    expect(mockGetServer).not.toHaveBeenCalled();
  });
});
