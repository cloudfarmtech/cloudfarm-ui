/**
 * sub-section-state-slot-inventory.test.tsx — every detail page's sub-section
 * carries a state-resolver slot (`SectionState`), including Overview, which is
 * ERROR-only (page-level loading already covers the primary read — networks/k8s
 * form: `state={pageState === "error" ? "error" : "ready"}`, or a literal
 * `"ready"` where the screen's own top-of-function guard clauses have already
 * made TypeScript narrow pageState so the ternary would be dead code).
 *
 * Overview (and, on Ports, Fixed IPs / Allowed address pairs) must never be a
 * bare `<div>` — always `<SectionState>`. Volumes' guard clauses come AFTER its
 * section is built, so the ternary form is NOT dead code there: a hardwired
 * `state="ready"` would mask a real error path. Every one of these renders
 * `<SectionState>{...}` with a "ready" Fragment passthrough, so the slot is
 * invisible in the rendered DOM — verified here at the source level instead
 * (structural presence + the right derivation form per file).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";

function read(name: string): string {
  return readFileSync(resolve(__dirname, `./${name}`), "utf8");
}

/** The `const overview = ( <SectionState ...> <div ...overviewGrid...>` shape. */
function overviewIsWrapped(src: string): boolean {
  const m = src.match(/const overview = \(\s*([^]*?)\n\s*<div className=\{styles\.overviewGrid\}>/);
  return !!m && /<SectionState\b/.test(m[1]);
}

describe("Overview sections carry the SectionState slot (never a bare div)", () => {
  it("RoutersDetailClient", () => {
    expect(overviewIsWrapped(read("RoutersDetailClient.tsx"))).toBe(true);
  });
  it("SecurityGroupsDetailClient", () => {
    expect(overviewIsWrapped(read("SecurityGroupsDetailClient.tsx"))).toBe(true);
  });
  it("ImagesDetailClient", () => {
    expect(overviewIsWrapped(read("ImagesDetailClient.tsx"))).toBe(true);
  });
  it("PortsDetailClient", () => {
    expect(overviewIsWrapped(read("PortsDetailClient.tsx"))).toBe(true);
  });
  it("LoadBalancersDetailClient", () => {
    expect(overviewIsWrapped(read("LoadBalancersDetailClient.tsx"))).toBe(true);
  });
});

describe("Volumes' Overview derives its state from pageState, never a hardwired literal", () => {
  it("does not read state=\"ready\" (the ternary form's guard clauses come AFTER this section, so a literal would mask an error path)", () => {
    const src = read("VolumesDetailClient.tsx");
    expect(src).not.toMatch(/<SectionState state="ready" label="overview"/);
    expect(src).toMatch(/<SectionState state=\{pageState === "error" \? "error" : "ready"\} label="overview"/);
  });
});

describe("Ports' Fixed IPs and Allowed address pairs carry their own state slot", () => {
  const src = read("PortsDetailClient.tsx");
  it("Fixed IPs", () => {
    expect(src).toMatch(/<SectionState state="ready" label="fixed IPs" onRetry=\{onRetry\}>\s*<SubResourceTable\s*\n\s*tableId="ports:fixed-ips"/);
  });
  it("Allowed address pairs", () => {
    expect(src).toMatch(/<SectionState state="ready" label="allowed address pairs" onRetry=\{onRetry\}>\s*<SubResourceTable\s*\n\s*tableId="ports:address-pairs"/);
  });
});

describe("ServerDetailClient's Overview section carries a `state` key", () => {
  it("the 'overview' Section entry has a state, so it renders through the shared SectionState wrapper like every sibling section", () => {
    const src = read("ServerDetailClient.tsx");
    const m = src.match(/id: "overview",[^]*?\n\s*\},\n\s*\{\n\s*id: "security"/);
    expect(m, "could not locate the 'overview' section entry").toBeTruthy();
    expect(m![0]).toMatch(/state: \{ isLoading: false, isError: false, refetch: onRetryPrimary \}/);
  });
});
