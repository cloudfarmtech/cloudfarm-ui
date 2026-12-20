/**
 * K8sCreateClient.test.tsx — the field-validation contract for Create Kubernetes cluster.
 *
 * What is asserted here:
 *   - A worker count above the ceiling (`999999999`) makes NO create call, the field is
 *     marked and the rule is under it.
 *   - A fractional value (`1.5`) makes no create call at all — NOT a rounded 1.
 *   - The name rule is WIRED to the name input and stated under it even before anything is
 *     wrong.
 *   - Each numeric/CIDR field is marked AND its message is linked, asserted per field via
 *     `wiredError`, which resolves a message the way an assistive technology would and
 *     returns null for a message that is merely rendered nearby.
 *
 * Offline — every data hook and the create launcher are stubbed (jsdom,
 * @testing-library/react + user-event, no network), mirroring
 * VolumesCreateClient.test.tsx's conventions.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { K8sCreateClient } from "./K8sCreateClient";
import { WORKER_COUNT_MAX } from "@/app/[type]/new/_lib/k8s-create-validate";
import { remainingGigabytes } from "@/hooks/use-volume-pickers";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const TEMPLATE = {
  uuid: "tmpl-1",
  name: "kubernetes-v1.30.1",
  labels: { kube_tag: "v1.30.1" },
  flavor_id: "flavor-worker",
  master_flavor_id: "flavor-master",
  keypair_id: "",
  hidden: false,
};

type TemplateStub = {
  templates: (typeof TEMPLATE)[];
  state: "ready" | "empty" | "loading" | "error";
  refetch: () => void;
};
let templateStub: TemplateStub = { templates: [TEMPLATE], state: "ready", refetch: vi.fn() };

vi.mock("@/hooks/use-k8s-pickers", () => ({
  useClusterTemplatePicker: () => templateStub,
  useK8sNetworkPicker: () => ({
    networks: [{ id: "net-1", name: "tenant-net" }],
    subnetsByNetwork: { "net-1": [{ id: "sub-1", label: "sub-1 · 10.0.0.0/24" }] },
    routedSubnetsByNetwork: { "net-1": [{ id: "sub-1", label: "sub-1 · 10.0.0.0/24" }] },
    state: "ready",
    refetch: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-flavors", () => ({
  useFlavorList: () => ({
    rows: [
      { id: "flavor-master", name: "mem.2vcpu.8gb", vcpus: 2, ram: 8192 },
      { id: "flavor-worker", name: "mem.4vcpu.16gb", vcpus: 4, ram: 16384 },
    ],
    isLoading: false,
    isError: false,
    taxonomyAbsent: false,
    refetch: vi.fn(),
    dataUpdatedAt: 0,
  }),
}));

vi.mock("@/hooks/use-keypairs", () => ({
  useKeypairList: () => ({
    rows: [{ name: "ops-key" }],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
    dataUpdatedAt: 0,
  }),
}));

// `remainingGigabytes` is the REAL implementation, imported below and driven
// from raw `limits.absolute` payloads — so the `-1` ("no limit") case in these
// tests exercises the actual sentinel handling rather than a hand-set null.
let capacityStub: { remainingGb: number | null } = { remainingGb: null };

vi.mock("@/hooks/use-volume-pickers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-volume-pickers")>();
  return {
    remainingGigabytes: actual.remainingGigabytes,
    useVolumeTypesPicker: () => ({
      types: [{ id: "vt-1", name: "standard", encrypted: false }],
      state: "ready",
      refetch: vi.fn(),
    }),
    useStorageCapacity: () => capacityStub,
  };
});

const launchMock = vi.fn();
vi.mock("@/hooks/use-create-k8s", () => ({
  useClusterCreateLauncher: () => launchMock,
}));

/* --------------------------------- helpers -------------------------------- */

const cta = () => screen.getByRole("button", { name: "Create cluster" });

/**
 * The message a control is actually WIRED to, resolved the way an assistive
 * technology would: `aria-invalid` on the control, `aria-describedby` pointing
 * at a live element, and that element carrying `role="alert"`. A message merely
 * rendered NEXT to the field resolves to `null` here.
 */
const wiredError = (control: HTMLElement): string | null => {
  if (control.getAttribute("aria-invalid") !== "true") return null;
  const ids = (control.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
  const alert = ids
    .map((id) => document.getElementById(id))
    .find((el) => el?.getAttribute("role") === "alert");
  return alert?.textContent?.trim() ?? null;
};

/** The blocking reason shown beside the CTA, resolved via its own aria-describedby. */
const ctaReason = (): string | null => {
  const id = cta().getAttribute("aria-describedby");
  return id ? (document.getElementById(id)?.textContent?.trim() ?? null) : null;
};

/** Set a value `user.type` cannot express keystroke-by-keystroke (an astral
 *  character, a long run, a partial decimal a number input sanitizes away). */
const setValue = (field: HTMLElement, value: string) =>
  fireEvent.change(field, { target: { value } });

const nameField = () => screen.getByLabelText(/^Cluster name/);
const workerCountField = () => screen.getByLabelText(/^Worker count/);
const bootSizeField = () => screen.getByLabelText(/^Boot volume size \(GB\)/);
const subnetCidrField = () => screen.getByLabelText(/^Node subnet CIDR/);

beforeEach(() => {
  launchMock.mockClear();
  templateStub = { templates: [TEMPLATE], state: "ready", refetch: vi.fn() };
  capacityStub = { remainingGb: null };
});

describe("K8sCreateClient", () => {
  it("shows no upfront validation and an enabled CTA before any interaction", () => {
    render(<K8sCreateClient />);
    expect(cta()).toBeEnabled();
    expect(wiredError(nameField())).toBeNull();
    expect(wiredError(workerCountField())).toBeNull();
  });

  /* ---------------------------------------------------------------------- *
   * The worker-count ceiling: no create call above it.                      *
   * ---------------------------------------------------------------------- */
  it("refuses a worker count above the ceiling without sending anything", async () => {
    const user = userEvent.setup();
    render(<K8sCreateClient />);
    await user.type(nameField(), "vt-k8s");

    setValue(workerCountField(), "999999999");

    const expected = `Worker count must be between 1 and ${WORKER_COUNT_MAX}`;
    expect(wiredError(workerCountField())).toBe(expected);
    expect(ctaReason()).toBe(expected);
    expect(cta()).toBeDisabled();

    await user.click(cta());
    expect(launchMock).not.toHaveBeenCalled();
  });

  it("still accepts a worker count at the ceiling", async () => {
    const user = userEvent.setup();
    render(<K8sCreateClient />);
    await user.type(nameField(), "vt-k8s");

    setValue(workerCountField(), String(WORKER_COUNT_MAX));

    expect(wiredError(workerCountField())).toBeNull();
    expect(cta()).toBeEnabled();
  });

  /* ---------------------------------------------------------------------- *
   * Fractions — no request at all, rather than a silently rounded one.      *
   * ---------------------------------------------------------------------- */
  it("refuses a fractional worker count instead of rounding it to 1", async () => {
    const user = userEvent.setup();
    render(<K8sCreateClient />);
    await user.type(nameField(), "vt-k8s");

    setValue(workerCountField(), "1.5");

    expect(wiredError(workerCountField())).toBe("Worker count must be an integer");
    expect(cta()).toBeDisabled();
    await user.click(cta());
    expect(launchMock).not.toHaveBeenCalled();
  });

  it("names `abc` in Worker count as not a whole number instead of reading it as blank", async () => {
    const user = userEvent.setup();
    render(<K8sCreateClient />);
    await user.type(nameField(), "vt-k8s");

    setValue(workerCountField(), "abc");

    expect(workerCountField()).toHaveValue("abc");
    expect(wiredError(workerCountField())).toBe("Worker count must be an integer");
    expect(cta()).toBeDisabled();
    await user.click(cta());
    expect(launchMock).not.toHaveBeenCalled();
  });

  it("refuses a fractional boot volume size instead of rounding it", async () => {
    const user = userEvent.setup();
    render(<K8sCreateClient />);
    await user.type(nameField(), "vt-k8s");

    setValue(bootSizeField(), "1.5");

    expect(wiredError(bootSizeField())).toBe("Boot volume size (GB) must be an integer");
    expect(cta()).toBeDisabled();
    await user.click(cta());
    expect(launchMock).not.toHaveBeenCalled();
  });

  /* ---------------------------------------------------------------------- *
   * The name rule, on the field it governs.                                 *
   * ---------------------------------------------------------------------- */
  it("states the name rule under the input before anything is wrong", () => {
    render(<K8sCreateClient />);
    const described = (nameField().getAttribute("aria-describedby") ?? "")
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => document.getElementById(id)?.textContent?.trim())
      .join(" ");
    expect(described).toContain(
      "Use lowercase letters, digits and hyphens; start with a letter. 30 characters or fewer.",
    );
  });

  it("states the accepted source range form under the API source ranges field", () => {
    render(<K8sCreateClient />);
    expect(
      screen.getByText(/listing source ranges here, in IPv4 CIDR form such as 10\.0\.0\.0\/8\./),
    ).toBeTruthy();
  });

  it.each([
    ["a".repeat(260), "Cluster name must be 30 characters or fewer"],
    ["<>&\"'`;|\\/", "Use lowercase letters, digits and hyphens; start with a letter (max 30)"],
    ["vt-🚀-emoji", "Use lowercase letters, digits and hyphens; start with a letter (max 30)"],
  ])("marks the Cluster name field for %#", async (value, message) => {
    const user = userEvent.setup();
    render(<K8sCreateClient />);

    setValue(nameField(), value);

    expect(wiredError(nameField())).toBe(message);
    expect(cta()).toBeDisabled();
    await user.click(cta());
    expect(launchMock).not.toHaveBeenCalled();
  });

  // The empty case is gated on a blocked submit; every other refusal above marks the field as
  // it is typed.
  it("still marks an empty Cluster name once a submit is blocked", async () => {
    const user = userEvent.setup();
    render(<K8sCreateClient />);

    await user.click(cta());

    expect(wiredError(nameField())).toBe("Cluster name is required");
    expect(launchMock).not.toHaveBeenCalled();
  });

  /* ---------------------------------------------------------------------- *
   * Every refused field is both marked and linked to its message.           *
   * ---------------------------------------------------------------------- */
  it("marks the node subnet CIDR field AND links its message", async () => {
    const user = userEvent.setup();
    render(<K8sCreateClient />);
    await user.type(nameField(), "vt-k8s");

    setValue(subnetCidrField(), "not-a-cidr");

    expect(wiredError(subnetCidrField())).toBe("Node subnet CIDR must be a valid IPv4 CIDR");
    expect(cta()).toBeDisabled();
  });

  it("marks the Kubernetes version select when no template can be chosen", async () => {
    templateStub = { templates: [], state: "empty", refetch: vi.fn() };
    const user = userEvent.setup();
    render(<K8sCreateClient />);
    await user.type(nameField(), "vt-k8s");

    await user.click(cta());

    expect(ctaReason()).toBe("Select a Kubernetes version");
    expect(launchMock).not.toHaveBeenCalled();
  });

  it("submits a valid form", async () => {
    const user = userEvent.setup();
    render(<K8sCreateClient />);
    await user.type(nameField(), "vt-k8s");

    expect(cta()).toBeEnabled();
    await user.click(cta());

    expect(launchMock).toHaveBeenCalledTimes(1);
    expect(launchMock.mock.calls[0][0]).toMatchObject({ name: "vt-k8s", nodeCount: 3 });
  });
});

/* -------------------------------------------------------------------------- *
 * The storage advisory: `999999999` in Boot volume size is ACCEPTED (there is   *
 * no documented maximum to refuse it with — `boot_volume_size` is an untyped,   *
 * unvalidated cluster label and block storage documents no size ceiling), so    *
 * the screen warns with the one number the API does report: what the project    *
 * has left. Non-blocking by contract — the field stays valid and the CTA stays  *
 * enabled, because a quota can be raised between typing and submitting.         *
 * -------------------------------------------------------------------------- */

/** The advisory's sentence, or null when it is not on the page. */
const capacityWarning = () =>
  screen.queryByText(/GB of storage and only/)?.textContent?.trim() ?? null;

describe("block-storage capacity advisory", () => {
  it("warns when the cluster cannot fit in what the project has left", async () => {
    // 1000 GB ceiling, 950 already used → 50 left.
    capacityStub = {
      remainingGb: remainingGigabytes({ maxTotalVolumeGigabytes: 1000, totalGigabytesUsed: 950 }),
    };
    const user = userEvent.setup();
    render(<K8sCreateClient />);
    await user.type(nameField(), "vt-k8s");

    setValue(bootSizeField(), "999999999");

    // 999999999 GB × (1 control-plane + 3 workers).
    expect(capacityWarning()).toBe(
      "This cluster needs 3,999,999,996 GB of storage and only 50 GB is available in this project.",
    );
    // Required states: no service name, no HTTP status code in user-facing copy.
    expect(capacityWarning()).not.toMatch(/cinder|magnum|nova|neutron|octavia|HTTP/i);

    // Advisory, not a gate: the field is still valid and the CTA still fires.
    expect(wiredError(bootSizeField())).toBeNull();
    expect(bootSizeField()).not.toHaveAttribute("aria-invalid", "true");
    expect(cta()).toBeEnabled();
    await user.click(cta());
    expect(launchMock).toHaveBeenCalledTimes(1);
  });

  it("counts the AUTOSCALING maximum, not the desired count", async () => {
    // 4 nodes × 30 GB = 120 fits in 200; 1 + 6 max nodes × 30 = 210 does not.
    capacityStub = {
      remainingGb: remainingGigabytes({ maxTotalVolumeGigabytes: 200, totalGigabytesUsed: 0 }),
    };
    const user = userEvent.setup();
    render(<K8sCreateClient />);
    await user.type(nameField(), "vt-k8s");
    expect(capacityWarning()).toBeNull();

    await user.click(screen.getByLabelText("Autoscaling"));

    expect(capacityWarning()).toBe(
      "This cluster needs 210 GB of storage and only 200 GB is available in this project.",
    );
    expect(cta()).toBeEnabled();
  });

  it("says nothing when the cluster fits", async () => {
    capacityStub = {
      remainingGb: remainingGigabytes({ maxTotalVolumeGigabytes: 1000, totalGigabytesUsed: 100 }),
    };
    const user = userEvent.setup();
    render(<K8sCreateClient />);
    await user.type(nameField(), "vt-k8s");

    // Default cluster: 30 GB × 4 nodes = 120, well under the 900 left.
    expect(capacityWarning()).toBeNull();
    expect(cta()).toBeEnabled();
  });

  it("says nothing when the project has no limit — `-1` is infinite, not a ceiling", async () => {
    capacityStub = {
      remainingGb: remainingGigabytes({ maxTotalVolumeGigabytes: -1, totalGigabytesUsed: 5000 }),
    };
    expect(capacityStub.remainingGb).toBeNull();

    const user = userEvent.setup();
    render(<K8sCreateClient />);
    await user.type(nameField(), "vt-k8s");

    setValue(bootSizeField(), "999999999");

    expect(capacityWarning()).toBeNull();
    expect(cta()).toBeEnabled();
    await user.click(cta());
    expect(launchMock).toHaveBeenCalledTimes(1);
  });
});
