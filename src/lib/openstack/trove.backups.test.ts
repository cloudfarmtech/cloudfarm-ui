/**
 * @vitest-environment node
 */
/**
 * trove.backups.test.ts — `listBackups()` (offset paging, which is NOT the
 * instances/configurations rule) and the `POST /backups` body.
 */

import { vi, test, expect, describe, beforeEach } from "vitest";

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn(async () => ({})) };
});
vi.mock("@/lib/openstack/catalog", () => ({
  troveBase: () => "/api/openstack/RegionOne/trove/v1.0/proj-a-0001",
  serviceBase: () => "/api/openstack/RegionOne/trove/v1.0",
}));

import { apiFetch } from "@/lib/api";
import { createBackup, createBackupBody, listBackups, type TroveBackup } from "./trove";

const mockApiFetch = vi.mocked(apiFetch);
const BASE = "/api/openstack/RegionOne/trove/v1.0/proj-a-0001";

beforeEach(() => {
  mockApiFetch.mockReset();
});

function backup(id: string, created: string): TroveBackup {
  return { id, name: `b-${id}`, status: "COMPLETED", created, instance_id: "i-1" };
}

/** Trove's `next` link: wrong path (proxy prefix dropped), integer offset marker. */
function nextLink(offset: number) {
  return [{ rel: "next", href: `https://openstack.example.com/v1.0/proj-a-0001/backups?marker=${offset}` }];
}

describe("listBackups", () => {
  test("reads one page when there is no next link, and never asks for other projects", async () => {
    mockApiFetch.mockResolvedValueOnce({ backups: [backup("a", "2026-09-01T10:00:00")] });

    const { backups } = await listBackups();

    expect(backups).toHaveLength(1);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch).toHaveBeenCalledWith(`${BASE}/backups`);
  });

  test("follows the server's offset marker, rebuilt against the proxy base", async () => {
    mockApiFetch
      .mockResolvedValueOnce({ backups: [backup("a", "2026-09-01T10:00:00")], links: nextLink(20) })
      .mockResolvedValueOnce({ backups: [backup("b", "2026-09-02T10:00:00")] });

    const { backups } = await listBackups();

    expect(mockApiFetch).toHaveBeenNthCalledWith(2, `${BASE}/backups?marker=20`);
    expect(backups.map((b) => b.id)).toEqual(["b", "a"]);
  });

  test("stops on the empty page an exactly-full last page links to", async () => {
    mockApiFetch
      .mockResolvedValueOnce({ backups: [backup("a", "2026-09-01T10:00:00")], links: nextLink(20) })
      .mockResolvedValueOnce({ backups: [], links: nextLink(40) });

    const { backups } = await listBackups();

    expect(mockApiFetch).toHaveBeenCalledTimes(2);
    expect(backups).toHaveLength(1);
  });

  test("de-duplicates a row that shifted across a page boundary while paging", async () => {
    mockApiFetch
      .mockResolvedValueOnce({
        backups: [backup("a", "2026-09-01T10:00:00"), backup("b", "2026-09-02T10:00:00")],
        links: nextLink(2),
      })
      .mockResolvedValueOnce({ backups: [backup("b", "2026-09-02T10:00:00"), backup("c", "2026-09-03T10:00:00")] });

    const { backups } = await listBackups();

    expect(backups.map((b) => b.id)).toEqual(["c", "b", "a"]);
  });

  test("never falls back to an id marker when the next link carries none", async () => {
    mockApiFetch.mockResolvedValueOnce({
      backups: [backup("a", "2026-09-01T10:00:00")],
      links: [{ rel: "next", href: "https://openstack.example.com/v1.0/proj-a-0001/backups" }],
    });

    await listBackups();

    expect(mockApiFetch).toHaveBeenCalledTimes(1);
  });

  test("sorts newest first by the naive Trove timestamp", async () => {
    mockApiFetch.mockResolvedValueOnce({
      backups: [backup("old", "2026-01-01T00:00:00"), backup("new", "2026-09-01T00:00:00"), backup("mid", "2026-05-01T00:00:00")],
    });

    const { backups } = await listBackups();

    expect(backups.map((b) => b.id)).toEqual(["new", "mid", "old"]);
  });
});

describe("createBackupBody", () => {
  test("a full backup sends name and instance only", () => {
    expect(createBackupBody({ name: "n", instance: "i-1" })).toEqual({ name: "n", instance: "i-1" });
  });

  test("a blank description is omitted — Trove refuses an empty string", () => {
    expect(createBackupBody({ name: "n", instance: "i-1", description: "   " })).not.toHaveProperty("description");
    expect(createBackupBody({ name: "n", instance: "i-1", description: " nightly " }).description).toBe("nightly");
  });

  test("incremental is the schema's integer 1, never JSON true, and absent for a full backup", () => {
    expect(createBackupBody({ name: "n", instance: "i-1", incremental: true }).incremental).toBe(1);
    expect(createBackupBody({ name: "n", instance: "i-1", incremental: false })).not.toHaveProperty("incremental");
  });

  test("createBackup POSTs the body under `backup` to /backups", async () => {
    mockApiFetch.mockResolvedValueOnce({ backup: backup("a", "2026-09-01T10:00:00") });

    await createBackup({ name: "n", instance: "i-1", incremental: true });

    expect(mockApiFetch).toHaveBeenCalledWith(`${BASE}/backups`, {
      method: "POST",
      body: JSON.stringify({ backup: { name: "n", instance: "i-1", incremental: 1 } }),
    });
  });
});
