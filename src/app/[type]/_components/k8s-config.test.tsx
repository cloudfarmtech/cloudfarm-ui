import { describe, it, expect } from "vitest";
import { K8S_STATUS, k8sConfig } from "./k8s-config";

describe("k8sConfig.filterPlaceholder", () => {
  // Every list toolbar filter placeholder opens with "Filter by …" and ends
  // with an ellipsis.
  it("follows the canonical 'Filter by …' construction with a trailing ellipsis", () => {
    expect(k8sConfig.filterPlaceholder).toMatch(/^Filter by /);
    expect(k8sConfig.filterPlaceholder).toMatch(/…$/);
  });
});

describe("K8S_STATUS", () => {
  it("maps Magnum statuses to indicator kinds", () => {
    expect(K8S_STATUS.CREATE_IN_PROGRESS).toEqual({ kind: "progress", label: "Creating" });
    expect(K8S_STATUS.CREATE_COMPLETE).toEqual({ kind: "success", label: "Ready" });
    expect(K8S_STATUS.CREATE_FAILED).toEqual({ kind: "error", label: "Failed" });
    expect(K8S_STATUS.UPDATE_IN_PROGRESS).toEqual({ kind: "progress", label: "Updating" });
    expect(K8S_STATUS.UPDATE_COMPLETE).toEqual({ kind: "success", label: "Ready" });
    expect(K8S_STATUS.UPDATE_FAILED).toEqual({ kind: "error", label: "Failed" });
    expect(K8S_STATUS.DELETE_IN_PROGRESS).toEqual({ kind: "progress", label: "Deleting" });
    expect(K8S_STATUS.DELETE_FAILED).toEqual({ kind: "error", label: "Failed" });
    expect(K8S_STATUS.ROLLBACK_IN_PROGRESS).toEqual({ kind: "progress", label: "Rolling back" });
    expect(K8S_STATUS.ROLLBACK_COMPLETE).toEqual({ kind: "warning", label: "Rolled back" });
    expect(K8S_STATUS.ROLLBACK_FAILED).toEqual({ kind: "error", label: "Failed" });
  });
});
