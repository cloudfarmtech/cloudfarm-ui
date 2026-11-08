import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi } from "vitest";

import { SectionState } from "./SectionState";
import type { ColumnLike } from "@/lib/table-layout";

describe("SectionState", () => {
  it("renders a flat 4-bar row per skeletonRows when no columns are given (non-table section)", () => {
    render(<SectionState state="loading" label="subnets" onRetry={() => {}} skeletonRows={3}><div>x</div></SectionState>);
    const rows = Array.from(screen.getByTestId("section-loading").children);
    expect(rows).toHaveLength(3);
    rows.forEach((row) => expect(row.childElementCount).toBe(4));
    expect(screen.queryByText("x")).not.toBeInTheDocument();
  });

  it("a table-shaped skeleton (columns given) draws ONE bar per resolved column track — never a hand-picked count", () => {
    const columns: ColumnLike[] = [
      { key: "name", preset: "primaryName" },
      { key: "cidr", preset: "cidr" },
      { key: "ip", preset: "ipVersion" },
      { key: "gateway", preset: "ip" },
      { key: "dhcp", preset: "boolean" },
    ];
    render(
      <SectionState state="loading" label="subnets" onRetry={() => {}} skeletonRows={2} columns={columns}>
        <div>x</div>
      </SectionState>,
    );
    const rows = Array.from(screen.getByTestId("section-loading").children);
    expect(rows).toHaveLength(2);
    // 5 data columns, no action track requested (actionCount omitted → 0).
    rows.forEach((row) => expect(row.childElementCount).toBe(5));
  });

  it("adds ONE extra bar for the action track when actionCount resolves to a real width (1 or 2+)", () => {
    const columns: ColumnLike[] = [{ key: "a", preset: "text" }, { key: "b", preset: "text" }];
    const { rerender } = render(
      <SectionState state="loading" label="x" onRetry={() => {}} skeletonRows={1} columns={columns} actionCount={0}>
        <div>x</div>
      </SectionState>,
    );
    expect(screen.getByTestId("section-loading").firstElementChild!.childElementCount).toBe(2);

    rerender(
      <SectionState state="loading" label="x" onRetry={() => {}} skeletonRows={1} columns={columns} actionCount={1}>
        <div>x</div>
      </SectionState>,
    );
    expect(screen.getByTestId("section-loading").firstElementChild!.childElementCount).toBe(3);

    rerender(
      <SectionState state="loading" label="x" onRetry={() => {}} skeletonRows={1} columns={columns} actionCount={2}>
        <div>x</div>
      </SectionState>,
    );
    expect(screen.getByTestId("section-loading").firstElementChild!.childElementCount).toBe(3);
  });

  it("the table-shaped skeleton's grid-template-columns matches buildAutoTemplate's real-table template exactly", () => {
    const columns: ColumnLike[] = [
      { key: "name", preset: "primaryName" },
      { key: "size", preset: "numeric" },
    ];
    const { container } = render(
      <SectionState state="loading" label="x" onRetry={() => {}} columns={columns} actionCount={1}>
        <div>x</div>
      </SectionState>,
    );
    const skel = container.querySelector('[data-testid="section-loading"]') as HTMLElement;
    // Mirrors SubResourceTable.test.tsx's "builds the automatic share
    // template from column meta" assertion — same resolver, same result.
    expect(skel.style.gridTemplateColumns).toBe("minmax(140px, 1.8fr) minmax(96px, 0.8fr) 56px");
  });

  it("renders the error heading + Retry, and NO service subline", () => {
    render(<SectionState state="error" label="subnets" onRetry={() => {}}><div>x</div></SectionState>);
    expect(screen.getByText("Couldn’t load subnets")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Retry/ })).toBeInTheDocument();
    expect(screen.queryByText(/separate/i)).not.toBeInTheDocument();
  });

  it("calls onRetry when Retry is clicked", async () => {
    const onRetry = vi.fn();
    render(<SectionState state="error" label="subnets" onRetry={onRetry}><div>x</div></SectionState>);
    await userEvent.click(screen.getByRole("button", { name: /Retry/ }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("renders children when ready", () => {
    render(<SectionState state="ready" label="subnets" onRetry={() => {}}><div>the table</div></SectionState>);
    expect(screen.getByText("the table")).toBeInTheDocument();
  });

  describe("pending — the resource is not ready, nothing has failed", () => {
    it("states what is being waited on, with no Retry and no alert role", () => {
      const onRetry = vi.fn();
      const { container } = render(
        <SectionState
          state="pending"
          label="databases"
          onRetry={onRetry}
          pendingNote="Schemas appear once appdb finishes starting up."
        >
          <div>the table</div>
        </SectionState>,
      );
      expect(screen.getByText("Schemas appear once appdb finishes starting up.")).toBeInTheDocument();
      // A Retry would be a lie: no request the operator can make brings the
      // data forward, and the section has not failed.
      expect(screen.queryByRole("button", { name: /Retry/ })).not.toBeInTheDocument();
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(screen.queryByText(/Couldn/)).not.toBeInTheDocument();
    });

    it("hides the children rather than rendering an empty table", () => {
      render(
        <SectionState state="pending" label="users" onRetry={() => {}}>
          <div>the table</div>
        </SectionState>,
      );
      expect(screen.queryByText("the table")).not.toBeInTheDocument();
    });

    it("falls back to a note naming the section when the caller gives none", () => {
      render(
        <SectionState state="pending" label="backups" onRetry={() => {}}>
          <div>x</div>
        </SectionState>,
      );
      expect(screen.getByText(/backups/)).toBeInTheDocument();
    });
  });
});
