/**
 * create-dialog-widths.test.tsx — which width step each create dialog takes.
 *
 * A form with a picker, a textarea or more than two fields is the `wide` role step; a form
 * that is one short column of one or two plain inputs is `narrow`. The step is a class from
 * DialogShell, never an inline width, so the class is what is asserted.
 */

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup } from "@testing-library/react";

vi.mock("@/hooks/use-create-database-configuration", () => ({
  useCreateDatabaseConfigurationLauncher: () => ({ launch: vi.fn() }),
  useConfigurationDatastores: () => ({
    datastores: [{ name: "MariaDB", versions: [{ id: "v-1", name: "11.4" }] }],
    isLoading: false,
  }),
}));

import { CreateBackupDialog } from "./CreateBackupDialog";
import { CreateBucketDialog } from "./CreateBucketDialog";
import { CreateDatabaseConfigurationDialog } from "./CreateDatabaseConfigurationDialog";
import { CreateSnapshotDialog } from "./CreateSnapshotDialog";
import { CreateVolumeFromSnapshotDialog } from "./CreateVolumeFromSnapshotDialog";
import type { SnapshotRow } from "./snapshot-config";

afterEach(cleanup);

const VOLUME = { id: "v1", name: "vol", size: 10, status: "available" as const, attached: "" };
const SNAPSHOT: SnapshotRow = {
  id: "s1",
  name: "snap",
  status: "available",
  size: 20,
  volume_id: "v1",
  created: "28 Jun 2026",
  createdAt: "2026-06-28T09:14:00Z",
  updated: "28 Jun 2026",
  updatedAt: "2026-06-28T09:14:00Z",
  progress: 100,
  desc: "",
  meta: {},
  sourceName: "web-data",
};

function dialogClass(): string {
  const dialog = document.querySelector('[role="dialog"]') as HTMLElement | null;
  expect(dialog).not.toBeNull();
  expect(dialog!.style.maxWidth).toBe("");
  return dialog!.className;
}

describe("create dialog widths", () => {
  it("Create bucket (one name field) is narrow", () => {
    render(<CreateBucketDialog open onClose={() => {}} existingNames={[]} />);
    expect(dialogClass()).toMatch(/narrow/);
  });

  it("Create volume from snapshot (a name and a size) is narrow", () => {
    render(
      <CreateVolumeFromSnapshotDialog open snapshot={SNAPSHOT} onClose={() => {}} onCreate={() => {}} />,
    );
    expect(dialogClass()).toMatch(/narrow/);
  });

  it("Create snapshot (picker, name, description, switch) is wide", () => {
    render(<CreateSnapshotDialog open volumes={[VOLUME]} onClose={() => {}} onCreate={() => {}} />);
    expect(dialogClass()).toMatch(/wide/);
  });

  it("Create backup (picker, name, description, switches) is wide", () => {
    render(
      <CreateBackupDialog
        open
        volumes={[VOLUME]}
        hasFull={{ v1: true }}
        onClose={() => {}}
        onCreate={() => {}}
      />,
    );
    expect(dialogClass()).toMatch(/wide/);
  });

  it("Create database configuration (name, description, two pickers) is wide", () => {
    render(<CreateDatabaseConfigurationDialog open onClose={() => {}} />);
    expect(dialogClass()).toMatch(/wide/);
  });
});
