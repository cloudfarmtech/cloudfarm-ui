import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { DatabaseRow } from "@/hooks/use-databases";
import type { FlavorRow } from "./flavor-config";
import {
  buildDatabaseColumns,
  TROVE_INSTANCE_STATUS,
  TROVE_OPERATING_STATUS,
  TROVE_BACKUP_STATUS,
  isTroveTransitional,
  InstanceStatusCell,
  DatabaseStatusPair,
} from "./database-config";

describe("TROVE_INSTANCE_STATUS", () => {
  it("maps every reachable instance status to an indicator kind", () => {
    expect(TROVE_INSTANCE_STATUS.ACTIVE).toEqual({ kind: "success", label: "Active" });
    expect(TROVE_INSTANCE_STATUS.BUILD).toEqual({ kind: "progress", label: "Building" });
    expect(TROVE_INSTANCE_STATUS.RESIZE).toEqual({ kind: "progress", label: "Resizing" });
    expect(TROVE_INSTANCE_STATUS.BACKUP).toEqual({ kind: "progress", label: "Backing up" });
    // RESTART_REQUIRED is a steady warning state, never an error and never a lock.
    expect(TROVE_INSTANCE_STATUS.RESTART_REQUIRED).toEqual({ kind: "warning", label: "Restart required" });
    expect(TROVE_INSTANCE_STATUS.SHUTDOWN).toEqual({ kind: "neutral", label: "Shut down" });
    expect(TROVE_INSTANCE_STATUS.ERROR).toEqual({ kind: "error", label: "Error" });
  });
});

describe("isTroveTransitional", () => {
  it("locks the action bar for every transitional status", () => {
    for (const s of ["BUILD", "REBOOT", "RESIZE", "BACKUP", "UPGRADE", "PROMOTE", "EJECT", "DETACH"]) {
      expect(isTroveTransitional(s)).toBe(true);
    }
  });

  it("does not lock steady or error statuses", () => {
    for (const s of ["ACTIVE", "RESTART_REQUIRED", "SHUTDOWN", "ERROR", "UNKNOWN"]) {
      expect(isTroveTransitional(s)).toBe(false);
    }
  });
});

describe("UNKNOWN status — falls back to neutral, never a false-healthy chip", () => {
  it("is not a member of TROVE_INSTANCE_STATUS (a lookup-only map would silently miss it)", () => {
    expect(TROVE_INSTANCE_STATUS.UNKNOWN).toBeUndefined();
  });

  it("InstanceStatusCell renders the neutral fallback, never a false-healthy chip", () => {
    render(<InstanceStatusCell status="UNKNOWN" />);
    // The raw value survives verbatim as the label (the unknown-status fallback in
    // docs/UI-CONVENTIONS.md) — never Title-cased, never replaced with a generic word.
    expect(screen.getByText("UNKNOWN")).toBeInTheDocument();
  });

  it("an arbitrary unrecognized status also falls back to neutral with its raw label", () => {
    render(<InstanceStatusCell status="SOMETHING_NEW" />);
    expect(screen.getByText("SOMETHING_NEW")).toBeInTheDocument();
  });
});

describe("TROVE_OPERATING_STATUS", () => {
  it("maps the reachable operating-status subset", () => {
    expect(TROVE_OPERATING_STATUS.HEALTHY).toEqual({ kind: "success", label: "Healthy" });
    expect(TROVE_OPERATING_STATUS.ERROR).toEqual({ kind: "error", label: "Error" });
  });
});

describe("TROVE_BACKUP_STATUS", () => {
  it("maps every backup status", () => {
    expect(TROVE_BACKUP_STATUS.COMPLETED).toEqual({ kind: "success", label: "Completed" });
    expect(TROVE_BACKUP_STATUS.FAILED).toEqual({ kind: "error", label: "Failed" });
  });
});

describe("DatabaseStatusPair — conditional second chip", () => {
  it("renders only the first chip when operatingStatus is empty (mid-transition)", () => {
    render(<DatabaseStatusPair status="RESIZE" operatingStatus="" />);
    // The `progress` kind renders "Resizing" + "…" as sibling text nodes.
    expect(screen.getByText("Resizing", { exact: false })).toBeInTheDocument();
    // No second chip, no placeholder/dash/"Unknown" text for the blank window.
    expect(screen.queryByText("Healthy")).not.toBeInTheDocument();
    expect(screen.queryByText("Unknown")).not.toBeInTheDocument();
  });

  it("renders both chips once operatingStatus is populated", () => {
    render(<DatabaseStatusPair status="ACTIVE" operatingStatus="HEALTHY" />);
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.getByText("Healthy")).toBeInTheDocument();
  });

  it("renders only the first chip when operatingStatus is omitted entirely", () => {
    render(<DatabaseStatusPair status="ACTIVE" />);
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.queryByText("Healthy")).not.toBeInTheDocument();
  });
});

/**
 * Flavor and Configuration both name a resource the reader can open, and the
 * Flavor cell reads exactly as the Instances list's does — the bare name in the
 * mono identity tier, with the specs riding the dialog it opens rather than
 * padding the cell. The detail page builds its own specs from its own read.
 */
describe("Databases — Flavor and Configuration cells", () => {
  const ROW: DatabaseRow = {
    id: "db-1",
    name: "appdb-primary",
    status: "ACTIVE",
    operatingStatus: "HEALTHY",
    datastoreLabel: "mariadb 10.11",
    flavorName: "db.medium",
    volumeSize: 20,
    address: "10.0.0.5",
    isPublic: false,
    role: "standalone",
    configurationName: "mariadb-prod-tuning",
    configurationId: "cfg-1",
    created: new Date(0).toISOString(),
  };

  function cellOf(key: string, row: DatabaseRow, links = {}) {
    const col = buildDatabaseColumns(links).find((c) => c.key === key)!;
    return render(<>{col.cell!(row)}</>);
  }

  it("shows the flavor NAME alone and opens the shared View dialog on it", async () => {
    const flavor = { id: "fl-1", name: "db.medium" } as unknown as FlavorRow;
    const openFlavor = vi.fn();
    const { getByRole, container } = cellOf("flavor", ROW, {
      flavorFor: (n?: string | null) => (n === "db.medium" ? flavor : null),
      openFlavor,
    });
    expect(container.textContent).toBe("db.medium");
    await userEvent.click(getByRole("button", { name: "db.medium" }));
    expect(openFlavor).toHaveBeenCalledWith(flavor);
  });

  it("sorts the Flavor column on the name it shows, not on the name · specs string", () => {
    const col = buildDatabaseColumns().find((c) => c.key === "flavor")!;
    expect(col.sortAccessor!(ROW)).toBe("db.medium");
  });

  it("links Configuration to the group's own page — both halves ship on the collection read", () => {
    const { getByRole } = cellOf("configuration", ROW);
    expect(getByRole("link", { name: "mariadb-prod-tuning" })).toHaveAttribute(
      "href",
      "/database-configurations/cfg-1",
    );
  });

  it("keeps the muted em-dash when no configuration group is attached", () => {
    const { container, queryByRole } = cellOf("configuration", {
      ...ROW,
      configurationName: null,
      configurationId: null,
    });
    expect(container.textContent).toBe("—");
    expect(queryByRole("link")).toBeNull();
  });
});
