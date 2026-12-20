/**
 * database-backup-list-controller.test.tsx — the Restore row action on
 * `/database-backups`: enabled on a backup that can seed a new database, where
 * it opens Create database for that backup, and disabled with its reason on
 * one that cannot or that is already being deleted.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn() }),
}));

import type { TroveBackup } from "@/lib/openstack/trove";
import {
  useDatabaseBackupListController,
  type DatabaseBackupControllerExtra,
} from "./database-backup-list-controller";
import { toDatabaseBackupRows } from "./_lib/database-backup-rules";

function backup(over: Partial<TroveBackup> & { id: string }): TroveBackup {
  return {
    name: over.id,
    status: "COMPLETED",
    created: "2026-09-20T03:00:00",
    instance_id: "i-1",
    size: 1.42,
    datastore: { type: "MariaDB", version: "11.4" },
    ...over,
  };
}

const ROWS = toDatabaseBackupRows([
  backup({ id: "bk-ok", name: "appdb-nightly" }),
  backup({ id: "bk-failed", name: "appdb-broken", status: "FAILED" }),
]);
const BY_ID = Object.fromEntries(ROWS.map((r) => [r.id, r]));

const DEPS = { rows: ROWS, byId: BY_ID, session: { projectId: "p1", isAdmin: false } };

const EXTRA: DatabaseBackupControllerExtra = {
  instances: [],
  instancesLoading: false,
  instancesError: false,
  createOpen: false,
  setCreateOpen: () => {},
  createPending: false,
  createError: null,
  onCreate: () => {},
  onDelete: () => {},
  pendingDeletes: new Set(),
};

function Harness({ id, extra = EXTRA }: { id: string; extra?: DatabaseBackupControllerExtra }) {
  const ctrl = useDatabaseBackupListController(DEPS, extra);
  return <>{ctrl.renderRowActions?.(BY_ID[id])}</>;
}

async function openMenu() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Actions" }));
  return user;
}

describe("database-backup-list-controller — Restore", () => {
  beforeEach(() => push.mockClear());

  it("is enabled on a completed backup and opens Create database for it", async () => {
    render(<Harness id="bk-ok" />);
    const user = await openMenu();
    const restore = screen.getByRole("menuitem", { name: /^Restore/ });
    expect(restore).not.toHaveAttribute("aria-disabled", "true");
    await user.click(restore);
    expect(push).toHaveBeenCalledWith("/databases/new?backup=bk-ok");
  });

  it("is disabled with the reason on a failed backup and goes nowhere", async () => {
    render(<Harness id="bk-failed" />);
    const user = await openMenu();
    const restore = screen.getByRole("menuitem", { name: /^Restore/ });
    expect(restore).toHaveAttribute("aria-disabled", "true");
    expect(restore).toHaveTextContent("the backup failed");
    await user.click(restore);
    expect(push).not.toHaveBeenCalled();
  });

  it("is disabled while the backup is being deleted", async () => {
    render(<Harness id="bk-ok" extra={{ ...EXTRA, pendingDeletes: new Set(["bk-ok"]) }} />);
    const user = await openMenu();
    const restore = screen.getByRole("menuitem", { name: /^Restore/ });
    expect(restore).toHaveAttribute("aria-disabled", "true");
    expect(restore).toHaveTextContent("already being deleted");
    await user.click(restore);
    expect(push).not.toHaveBeenCalled();
  });

  it("is not in the bulk selection bar", () => {
    function Bar() {
      const ctrl = useDatabaseBackupListController(DEPS, EXTRA);
      return <>{ctrl.renderSelectionBar?.(new Set<string | number>(["bk-ok"]), () => {})}</>;
    }
    render(<Bar />);
    expect(screen.queryByRole("button", { name: /restore/i })).toBeNull();
  });
});
