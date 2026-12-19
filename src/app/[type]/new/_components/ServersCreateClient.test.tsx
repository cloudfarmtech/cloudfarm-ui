/**
 * ServersCreateClient.test.tsx — pins down structure plus the screen's
 * validation contract.
 *
 * Two treatments, split by what kind of problem it is:
 *
 *  - DEFERRED, the contract shared with the other create clients (Images is the
 *    reference): a required choice the user has not made yet — no network
 *    selected, an empty name — does not light up a freshly opened page. The
 *    first blocked submit attempt touches the form, revealing the section error
 *    and visually disabling the CTA; fixing the field clears it.
 *  - LIVE: a value the user supplied that the form REFUSES (an invalid Count, a
 *    260-character name, a flavor below the image floor), and an option list
 *    that is loading or failed to load. These mark the field and disable the
 *    CTA at once — there is nothing the user is still getting around to.
 *
 * Either way the message goes through `FormField`'s `error` prop, which is what
 * generates `aria-invalid`, `aria-describedby` and `role="alert"`.
 *
 * Offline — every data hook and the create launcher are stubbed
 * (jsdom, @testing-library/react + user-event, no network), following the
 * VolumesCreateClient.test.tsx stubbing conventions.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ServersCreateClient } from "./ServersCreateClient";

/** One input event instead of one per character; see the metadata test's note. */
async function pasteInto(
  user: ReturnType<typeof userEvent.setup>,
  el: HTMLElement,
  text: string,
) {
  await user.click(el);
  await user.paste(text);
}

let searchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useSearchParams: () => searchParams,
}));

const readyPickerLike = <T,>(labels: string[], byLabel: Record<string, T>) => ({
  labels,
  byLabel,
  state: "ready" as const,
  refetch: vi.fn(),
});

vi.mock("@/hooks/use-boot-sources", () => ({
  useBootVolumeOptions: () => readyPickerLike<{ id: string; size: number }>([], {}),
  useBootSnapshotOptions: () => readyPickerLike<{ id: string; size: number }>([], {}),
}));

const FLAVOR = { id: "flavor-1", name: "m1.medium", vcpus: 2, ram: 4096, disk: 40 };
const IMAGE = { id: "image-1", name: "ubuntu-24.04", min_ram: 512, min_disk: 8, status: "active" };
// An instance snapshot in the boot-image picker: it is an ordinary Glance image
// there, and the `?image=<id>` deep link must be able to preselect it over the
// picker's own first-option default.
const SNAPSHOT_IMAGE = {
  id: "image-snap-2",
  name: "web-prod-01-pre-upgrade",
  min_ram: 0,
  min_disk: 0,
  status: "active",
};
// A BOOT-FROM-VOLUME instance snapshot: its own Glance block_device_mapping
// defines the disks, so the screen has nothing to decide about the boot volume.
const BFV_SNAPSHOT_IMAGE = {
  id: "image-bfv-3",
  name: "app-bfv-nightly",
  min_ram: 0,
  min_disk: 0,
  status: "active",
  size: 0,
  block_device_mapping: JSON.stringify([
    {
      boot_index: 0,
      source_type: "snapshot",
      destination_type: "volume",
      snapshot_id: "snap-root",
      volume_size: 20,
      delete_on_termination: true,
    },
  ]),
  bdm_v2: "True",
};
// Mutable so a test can widen the picker before render. Reset in beforeEach.
let imagesResult: { images: Array<Record<string, unknown>> } = { images: [IMAGE] };
const NETWORK = { id: "net-1", name: "project-net", shared: false, "router:external": false };
// Pure-external nets (router:external && !shared) — offered only in the FIP step.
const EXT_NET_A = { id: "ext-a", name: "service-net", shared: false, "router:external": true };
const EXT_NET_B = { id: "ext-b", name: "public-pool", shared: false, "router:external": true };
const SG = { id: "sg-1", name: "default", description: "Default security group" };

// Mutable so a test can inject extra external networks before render (the FIP
// "no auto-pick when >1 external net" case). Reset in beforeEach.
let networksResult: { networks: Array<Record<string, unknown>> } = { networks: [NETWORK] };
const KEYPAIR = { name: "my-key", fingerprint: "aa:bb:cc" };
const AZ = { zoneName: "nova" };

function query<T>(data: T) {
  return { data, isPending: false, isError: false, refetch: vi.fn() };
}

/** A query in a non-ready state, for the CTA-gate cases. */
function stalled(kind: "loading" | "error") {
  return {
    data: undefined,
    isPending: kind === "loading",
    isError: kind === "error",
    refetch: vi.fn(),
  };
}

// Mutable so a test can widen the flavor list (the default-flavor auto-pick) or
// stall the query (the CTA gate) before render. Reset in beforeEach.
let flavorsQuery: ReturnType<typeof query<{ flavors: Array<Record<string, unknown>> }>> | ReturnType<typeof stalled>;

vi.mock("@/hooks/use-create-pickers", () => ({
  useFlavors: () => flavorsQuery,
  useFlavorFamilies: () => query([]),
  useImages: () => query(imagesResult),
  useNetworks: () => query(networksResult),
  useSecurityGroups: () => query({ security_groups: [SG] }),
  useKeyPairs: () => query({ keypairs: [KEYPAIR] }),
  useAvailabilityZones: () => query({ availabilityZones: [AZ] }),
  useServerGroups: () => query({ server_groups: [] }),
  usePorts: () => query({ ports: [] }),
  useSubnets: () => query({ subnets: [] }),
  useVolumeTypes: () => query({ volume_types: [{ name: "SSD" }] }),
}));

const launchCreateMock = vi.fn();
vi.mock("@/hooks/use-create-server", () => ({
  useServerCreateLauncher: () => launchCreateMock,
}));

/** Sections in the errored (red-border) state — CreateShell's `sectionCardError`. */
const erroredSections = () => document.querySelectorAll('[class*="sectionCardError"]');
/** Any field flagged invalid to assistive tech. */
const invalidFields = () => document.querySelectorAll('[aria-invalid="true"]');
/** The Flavor combobox's own closed display text — the name and its specs. */
const flavorFieldValue = () =>
  (screen.getByRole("combobox", { name: "Flavor" }) as HTMLInputElement).value;

beforeEach(() => {
  searchParams = new URLSearchParams();
  launchCreateMock.mockClear();
  networksResult = { networks: [NETWORK] };
  imagesResult = { images: [IMAGE] };
  flavorsQuery = query({ flavors: [FLAVOR] });
});

/** The Summary "Floating IP" review row's value text. */
const fipSummaryValue = () =>
  screen
    .getByText("Floating IP")
    .closest('[class*="reviewRow"]')
    ?.querySelector('[class*="reviewVal"]')?.textContent;

/* -------------------------------------------------------------------------- *
 * Launch deep link — /servers/new?image=<id>
 * -------------------------------------------------------------------------- */

describe("ServersCreateClient — boot-image deep link", () => {
  it("preselects the seeded image over the picker's first-option default", () => {
    imagesResult = { images: [IMAGE, SNAPSHOT_IMAGE] };
    searchParams = new URLSearchParams({ image: SNAPSHOT_IMAGE.id });
    render(<ServersCreateClient />);
    expect(
      (screen.getByLabelText("Distribution image", { exact: false }) as HTMLSelectElement).value,
    ).toBe(SNAPSHOT_IMAGE.name);
  });

  // A snapshot deleted between opening the list and landing here must not blank
  // the picker or throw — it falls back to the picker's own default.
  it("ignores an id that matches no present image", () => {
    imagesResult = { images: [IMAGE, SNAPSHOT_IMAGE] };
    searchParams = new URLSearchParams({ image: "image-gone" });
    render(<ServersCreateClient />);
    expect((screen.getByLabelText("Distribution image", { exact: false }) as HTMLSelectElement).value).toBe(
      IMAGE.name,
    );
  });

  it("keeps the default when no image param is present", () => {
    imagesResult = { images: [IMAGE, SNAPSHOT_IMAGE] };
    render(<ServersCreateClient />);
    expect((screen.getByLabelText("Distribution image", { exact: false }) as HTMLSelectElement).value).toBe(
      IMAGE.name,
    );
  });
});

/* -------------------------------------------------------------------------- *
 * Boot-from-volume instance snapshot — the disks come from the snapshot itself
 * -------------------------------------------------------------------------- */

describe("ServersCreateClient — an image that carries its own disks", () => {
  it("withdraws the boot-volume fields and says why", () => {
    imagesResult = { images: [IMAGE, BFV_SNAPSHOT_IMAGE] };
    searchParams = new URLSearchParams({ image: BFV_SNAPSHOT_IMAGE.id });
    render(<ServersCreateClient />);

    // Nova recreates these disks from the snapshot and overrides anything the
    // request says about them — so the screen must not collect a size, and must
    // not offer a destructive delete rule it cannot honour.
    expect(screen.queryByLabelText("Boot volume size (GB)", { exact: false })).toBeNull();
    expect(screen.queryByLabelText("Boot volume type", { exact: false })).toBeNull();
    expect(
      screen.queryByText(
        "Delete this boot volume when the instance is terminated",
      ),
    ).toBeNull();
    expect(
      screen.getByText(/carries its own disks/, { exact: false }),
    ).toBeVisible();

    // The Summary must not restate a decision the request does not carry — the
    // same dishonesty one section down.
    expect(screen.queryByText("Boot vol on delete")).toBeNull();
    // The size it DOES show is the backing snapshot's own, read off the bdm.
    expect(
      screen.getByText("app-bfv-nightly · 20 GB", { exact: false }),
    ).toBeVisible();
  });

  it("keeps those fields for an ordinary image", () => {
    imagesResult = { images: [IMAGE, BFV_SNAPSHOT_IMAGE] };
    render(<ServersCreateClient />);
    expect(
      screen.getByLabelText("Boot volume size (GB)", { exact: false }),
    ).toBeVisible();
    expect(
      screen.getByText("Delete this boot volume when the instance is terminated"),
    ).toBeVisible();
    expect(screen.getByText("Boot vol on delete")).toBeVisible();
  });

  it("submits imageRef with no boot-volume decision attached", async () => {
    const user = userEvent.setup();
    imagesResult = { images: [IMAGE, BFV_SNAPSHOT_IMAGE] };
    searchParams = new URLSearchParams({ image: BFV_SNAPSHOT_IMAGE.id });
    render(<ServersCreateClient />);

    await user.click(screen.getByText("project-net"));
    await user.click(screen.getByRole("button", { name: "Create Instance" }));
    expect(launchCreateMock).toHaveBeenCalledTimes(1);
    const form = launchCreateMock.mock.calls[0][0];
    expect(form.bootSource).toBe("snapshot-image");
    expect(form.imageRef).toBe(BFV_SNAPSHOT_IMAGE.id);
    expect(form.bootVolumeSize).toBeUndefined();
    expect(form.bootDeleteOnTermination).toBeUndefined();
  });
});

describe("ServersCreateClient", () => {
  it("renders all 6 sections, with Advanced collapsed by default", () => {
    render(<ServersCreateClient />);
    expect(screen.getAllByText("General").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Source").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Networks").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Security").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Advanced").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Summary").length).toBeGreaterThan(0);

    // Advanced starts closed — its own chevron is the only "Expand section"
    // control (CreateShell clips collapsed bodies visually, keeps them mounted).
    const expandButtons = screen.getAllByRole("button", { name: "Expand section" });
    expect(expandButtons.length).toBe(1);
  });

  // Neither create-wizard field label may carry a leading glyph; both are
  // text-only.
  it("Boot volume type and Availability zone labels carry no leading glyph", () => {
    render(<ServersCreateClient />);
    const findLabel = (text: string) => {
      const label = screen
        .getAllByText(text)
        .map((el) => el.closest("label"))
        .find((el): el is HTMLLabelElement => el !== null);
      expect(label).not.toBeUndefined();
      return label!;
    };
    expect(findLabel("Boot volume type").querySelector("svg")).toBeNull();
    expect(findLabel("Availability zone").querySelector("svg")).toBeNull();
  });

  it("shows no upfront validation and an enabled CTA before any interaction", () => {
    render(<ServersCreateClient />);
    // Default state is invalid (no network selected) — but nothing lights up
    // until the user makes a blocked submit attempt.
    const cta = screen.getByRole("button", { name: "Create Instance" });
    expect(cta).toBeEnabled();
    expect(erroredSections().length).toBe(0);
    expect(invalidFields().length).toBe(0);
    expect(
      screen.queryByText("At least one network or port is required"),
    ).not.toBeInTheDocument();
  });

  it("a blocked submit attempt reveals the section error and visually disables the CTA", async () => {
    const user = userEvent.setup();
    render(<ServersCreateClient />);

    const cta = screen.getByRole("button", { name: "Create Instance" });
    expect(cta).toBeEnabled();

    await user.click(cta);

    // Does not submit; reveals the error surfaces.
    expect(launchCreateMock).not.toHaveBeenCalled();
    expect(erroredSections().length).toBeGreaterThan(0);
    expect(
      screen.getAllByText("At least one network or port is required").length,
    ).toBeGreaterThan(0);
    // Now the CTA visually disables (post-touch).
    expect(screen.getByRole("button", { name: "Create Instance" })).toBeDisabled();
  });

  it("fixing the field after a blocked submit clears the error and re-enables the CTA", async () => {
    const user = userEvent.setup();
    render(<ServersCreateClient />);

    await user.click(screen.getByRole("button", { name: "Create Instance" }));
    expect(erroredSections().length).toBeGreaterThan(0);

    await user.click(screen.getByText("project-net"));

    expect(erroredSections().length).toBe(0);
    expect(screen.getByRole("button", { name: "Create Instance" })).toBeEnabled();
  });

  it("footer footprint derives from flavor × count (1 instance, 2 vCPU, 4 GB RAM, boot-volume disk)", () => {
    render(<ServersCreateClient />);
    // "2 vCPU" also appears as a spec pill in General — scope to the shared
    // CreateFootprint's own metric nodes to avoid ambiguity. Disk is the
    // boot-volume size, not the flavor's local disk (40 GB) — image boot always
    // provisions a new boot volume (see `bootDisk`). That size defaults to the
    // selected image's `min_disk` (IMAGE.min_disk = 8), not the flat 80 GB
    // fallback, which applies only when the image states no minimum.
    //
    // This is the ONLY place the footprint appears: the sticky footer is
    // visible the whole way down the form, so the Summary section has no
    // CPU/Memory/Disk card grid.
    const values = Array.from(document.querySelectorAll('[class*="footprintMetric"]')).map(
      (el) => el.textContent,
    );
    expect(values).toEqual(["1 instance", "2 vCPU", "4 GB RAM", "8 GB disk"]);
  });

  it("a Summary Edit link re-expands its owning (initially-collapsed) section", async () => {
    const user = userEvent.setup();
    render(<ServersCreateClient />);

    // Collapse General first (chevron toggles collapsed state — the body
    // stays mounted under a CSS grid-rows clip, so we assert via the
    // section's own chevron accessible name, not field visibility).
    const collapseButtons = screen.getAllByRole("button", { name: "Collapse section" });
    await user.click(collapseButtons[0]); // General is the first collapsible section
    expect(screen.getAllByRole("button", { name: "Expand section" }).length).toBe(2); // General + Advanced

    // "Name" is the first Summary review row and maps to the "general" group.
    const nameRow = screen.getByText("Name").closest("div");
    const editBtn = nameRow?.parentElement?.querySelector("button");
    expect(editBtn).toBeTruthy();
    await user.click(editBtn as HTMLButtonElement);

    // General re-opened (only Advanced remains collapsed).
    expect(screen.getAllByRole("button", { name: "Expand section" }).length).toBe(1);
  });

  it("submitting a valid form calls the create launcher", async () => {
    const user = userEvent.setup();
    render(<ServersCreateClient />);

    await user.click(screen.getByText("project-net"));

    const cta = screen.getByRole("button", { name: "Create Instance" });
    expect(cta).toBeEnabled();
    await user.click(cta);

    expect(launchCreateMock).toHaveBeenCalledTimes(1);
    const form = launchCreateMock.mock.calls[0][0];
    expect(form).toMatchObject({
      name: "web-prod-08",
      flavorRef: "flavor-1",
      bootSource: "image",
      imageRef: "image-1",
    });
  });

  // ─── tags reach the payload as an ARRAY, and the review step ────────────
  // The field is the shared TagField, so the screen carries a real array and
  // there is no comma string to re-split.
  describe("tags", () => {
    it("a pasted comma list becomes separate tags in the payload, not one string", async () => {
      const user = userEvent.setup();
      render(<ServersCreateClient />);
      await user.click(screen.getByText("project-net"));

      await user.click(screen.getByRole("button", { name: /Advanced/ }));
      const input = screen.getByLabelText("Tags");
      await user.type(input, "web, prod, eu{enter}");

      await user.click(screen.getByRole("button", { name: "Create Instance" }));
      expect(launchCreateMock.mock.calls[0][0].tags).toEqual(["web", "prod", "eu"]);
    });

    it("the review step shows a Tags row, printed as chips", async () => {
      const user = userEvent.setup();
      render(<ServersCreateClient />);
      await user.click(screen.getByText("project-net"));

      // With no tags the review row is omitted, so the only "Tags" on screen is
      // the Advanced field's own label.
      const before = screen.getAllByText("Tags").length;

      await user.click(screen.getByRole("button", { name: /Advanced/ }));
      await user.type(screen.getByLabelText("Tags"), "web{enter}");

      // The review row appears...
      expect(screen.getAllByText("Tags").length).toBe(before + 1);
      // ...printed as chips: one in the editor, one in the review row.
      expect(screen.getAllByText("web")).toHaveLength(2);
    });
  });

  // ─── floating IP is opt-in ────────────────────────────────────────────────
  // Attaching a network only ENABLES the option; it never auto-checks it, and
  // no floating IP is allocated unless the user explicitly opts in.
  describe("floating IP is opt-in", () => {
    it("is unchecked (and disabled) on initial render, before any network is attached", () => {
      render(<ServersCreateClient />);
      const fip = screen.getByRole("checkbox", { name: "Assign a floating IP" });
      expect(fip).toHaveAttribute("aria-checked", "false");
      // No network attached yet → the option is not even actionable.
      expect(fip).toBeDisabled();
    });

    it("attaching a network ENABLES the option but leaves it UNCHECKED", async () => {
      const user = userEvent.setup();
      render(<ServersCreateClient />);

      await user.click(screen.getByText("project-net"));

      const fip = screen.getByRole("checkbox", { name: "Assign a floating IP" });
      expect(fip).toBeEnabled();
      // wantFip defaults to false, so attaching a network never auto-checks it.
      expect(fip).toHaveAttribute("aria-checked", "false");
    });

    it("the Summary shows Floating IP: No and the submit payload carries no FIP until the user opts in", async () => {
      const user = userEvent.setup();
      render(<ServersCreateClient />);

      await user.click(screen.getByText("project-net"));

      // Summary reads "No" while the option is unchecked.
      expect(fipSummaryValue()).toBe("No");

      const cta = screen.getByRole("button", { name: "Create Instance" });
      await user.click(cta);

      expect(launchCreateMock).toHaveBeenCalledTimes(1);
      const opts = launchCreateMock.mock.calls[0][1];
      expect(opts.wantFip).toBe(false);
    });

    it("checking the option opts in — the submit payload sets wantFip true", async () => {
      const user = userEvent.setup();
      render(<ServersCreateClient />);

      await user.click(screen.getByText("project-net"));
      await user.click(screen.getByRole("checkbox", { name: "Assign a floating IP" }));

      const cta = screen.getByRole("button", { name: "Create Instance" });
      expect(cta).toBeEnabled();
      await user.click(cta);

      expect(launchCreateMock).toHaveBeenCalledTimes(1);
      const opts = launchCreateMock.mock.calls[0][1];
      expect(opts.wantFip).toBe(true);
    });

    it("raising Count above 1 disables the option, unchecks it, and the submit payload carries no FIP", async () => {
      const user = userEvent.setup();
      render(<ServersCreateClient />);

      await user.click(screen.getByText("project-net"));
      await user.click(screen.getByRole("checkbox", { name: "Assign a floating IP" }));
      expect(fipSummaryValue()).toBe("After create · —");

      const count = screen.getByLabelText("Count");
      await user.clear(count);
      await user.type(count, "3");

      const fip = screen.getByRole("checkbox", { name: "Assign a floating IP" });
      expect(fip).toBeDisabled();
      expect(fip).toHaveAttribute("aria-checked", "false");
      expect(fipSummaryValue()).toBe("No");

      const cta = screen.getByRole("button", { name: "Create 3 instances" });
      await user.click(cta);

      expect(launchCreateMock).toHaveBeenCalledTimes(1);
      const [form, opts] = launchCreateMock.mock.calls[0];
      expect(form.count).toBe(3);
      expect(opts.wantFip).toBe(false);
    });

    it("does NOT auto-pick an external network when more than one exists (avoids defaulting to a service net)", async () => {
      networksResult = { networks: [NETWORK, EXT_NET_A, EXT_NET_B] };
      const user = userEvent.setup();
      render(<ServersCreateClient />);

      await user.click(screen.getByText("project-net"));
      await user.click(screen.getByRole("checkbox", { name: "Assign a floating IP" }));

      // No silent default: the chosen external network (React state) is empty,
      // so the Summary shows no network (not "service-net"). Note the
      // native <select> DOM node may cosmetically display the first option
      // until the user picks — assert on the state-derived Summary value, which
      // is what actually feeds the submit payload.
      const extSelect = screen.getByLabelText("External network", { exact: false });
      expect(fipSummaryValue()).toBe("After create · —");

      // Submit is gated until the user explicitly chooses one.
      await user.click(screen.getByRole("button", { name: "Create Instance" }));
      expect(launchCreateMock).not.toHaveBeenCalled();
      expect(
        screen.getAllByText("Choose an external network for the floating IP").length,
      ).toBeGreaterThan(0);

      // Choosing one clears the gate and submits with that network id.
      await user.selectOptions(extSelect, "public-pool");
      await user.click(screen.getByRole("button", { name: "Create Instance" }));
      expect(launchCreateMock).toHaveBeenCalledTimes(1);
      const opts = launchCreateMock.mock.calls[0][1];
      expect(opts.wantFip).toBe(true);
      expect(opts.fipExternalNetworkId).toBe("ext-b");
    });
  });
});

/* -------------------------------------------------------------------------- *
 * Create validation
 * -------------------------------------------------------------------------- */

/** The Summary "Count" review row's value text. */
const countSummaryValue = () =>
  screen
    .getAllByText("Count")
    .map((el) => el.closest('[class*="reviewRow"]'))
    .find(Boolean)
    ?.querySelector('[class*="reviewVal"]')?.textContent;

/** Select the one project network, so only the field under test is in error. */
const makeOtherwiseValid = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByText("project-net"));

describe("ServersCreateClient — Count", () => {
  // Coercing each of these to 1 on the client would send
  // `min_count: 1, max_count: 1` and create a real machine while the field still
  // displays what was typed. What is asserted here is that NO request happens at
  // all — a coerced request is the defect, not a badly worded message.
  it.each([
    ["0", "Count must be between 1 and 100"],
    ["-1", "Count must be between 1 and 100"],
    ["1.5", "Count must be an integer"],
    ["abc", "Count must be an integer"],
    ["999999999", "Count must be between 1 and 100"],
  ])("refuses %s at the field and sends no request", async (typed, message) => {
    const user = userEvent.setup();
    render(<ServersCreateClient />);
    await makeOtherwiseValid(user);

    const countInput = screen.getByLabelText("Count");
    await user.clear(countInput);
    await user.type(countInput, typed);

    // Marked, explained and blocked — with no click needed: a value the user
    // typed and the form refuses is not something they are still getting to.
    expect(countInput).toHaveAttribute("aria-invalid", "true");
    expect(screen.getAllByText(message).length).toBeGreaterThan(0);
    const cta = screen.getByRole("button", { name: /^Create/ });
    expect(cta).toBeDisabled();

    await user.click(cta);
    expect(launchCreateMock).not.toHaveBeenCalled();
  });

  it("an empty Count is refused too, rather than defaulting to one instance", async () => {
    const user = userEvent.setup();
    render(<ServersCreateClient />);
    await makeOtherwiseValid(user);

    await user.clear(screen.getByLabelText("Count"));

    expect(screen.getAllByText("Count is required").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /^Create/ })).toBeDisabled();
    expect(launchCreateMock).not.toHaveBeenCalled();
  });

  // The positive leg — this pins that there is no coercion. The number that
  // reaches the payload is the number that was typed.
  it("a valid Count reaches the payload as typed", async () => {
    const user = userEvent.setup();
    render(<ServersCreateClient />);
    await makeOtherwiseValid(user);

    const countInput = screen.getByLabelText("Count");
    await user.clear(countInput);
    await user.type(countInput, "3");

    await user.click(screen.getByRole("button", { name: "Create 3 instances" }));
    expect(launchCreateMock).toHaveBeenCalledTimes(1);
    expect(launchCreateMock.mock.calls[0][0].count).toBe(3);
  });

  it("the Summary shows the refused value, not a substituted 1", async () => {
    const user = userEvent.setup();
    render(<ServersCreateClient />);

    const countInput = screen.getByLabelText("Count");
    await user.clear(countInput);
    await user.type(countInput, "0");

    expect(countSummaryValue()).toBe("0");
    // …and the CTA does not announce a batch it will not submit.
    expect(screen.getByRole("button", { name: "Create Instance" })).toBeInTheDocument();
  });
});

describe("ServersCreateClient — messages reach the field", () => {
  it("a too-long name is marked, explained and blocked at the field", async () => {
    const user = userEvent.setup();
    render(<ServersCreateClient />);
    await makeOtherwiseValid(user);

    const nameInput = screen.getByLabelText("Instance name", { exact: false });
    // Pasted, not typed: the field carries no `maxLength`, precisely so a long
    // paste is REFUSED with a message rather than silently truncated to 255.
    await user.clear(nameInput);
    await user.click(nameInput);
    await user.paste("a".repeat(260));

    expect(nameInput).toHaveAttribute("aria-invalid", "true");
    expect(nameInput.getAttribute("aria-describedby")).toBeTruthy();
    expect(
      screen.getAllByText("Instance name must be 255 characters or fewer").length,
    ).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /^Create/ })).toBeDisabled();
  });

  it("the required-name message lands on the field after a blocked submit", async () => {
    const user = userEvent.setup();
    render(<ServersCreateClient />);
    await makeOtherwiseValid(user);

    const nameInput = screen.getByLabelText("Instance name", { exact: false });
    await user.clear(nameInput);
    await user.click(screen.getByRole("button", { name: /^Create/ }));

    expect(launchCreateMock).not.toHaveBeenCalled();
    expect(nameInput).toHaveAttribute("aria-invalid", "true");
    const messages = screen.getAllByText("Instance name is required");
    expect(messages.length).toBeGreaterThan(0);
    // The message is announced, not just drawn.
    expect(messages.some((m) => m.getAttribute("role") === "alert")).toBe(true);
  });

  it("the boot-volume floor lands on the size field, not on the image picker", async () => {
    const user = userEvent.setup();
    render(<ServersCreateClient />);
    await makeOtherwiseValid(user);

    const sizeInput = screen.getByLabelText("Boot volume size (GB)", { exact: false });
    await user.clear(sizeInput);
    await user.type(sizeInput, "1");

    expect(sizeInput).toHaveAttribute("aria-invalid", "true");
    expect(
      screen.getAllByText(
        "Boot volume size must be at least 8 GB to meet the image minimum disk requirement",
      ).length,
    ).toBeGreaterThan(0);
    // Discriminating, not fail-open: the image picker CAN carry the wiring (it
    // is the same FormField > PickerSurface > Select chain, asserted above for
    // the flavor combobox), so its absence here means the message was filed on
    // the right field.
    expect(sizeInput.getAttribute("aria-describedby")).toBeTruthy();
    expect(
      screen.getByLabelText("Distribution image", { exact: false }),
    ).not.toHaveAttribute("aria-invalid");
  });

  it("trims a padded instance name before the write", async () => {
    const user = userEvent.setup();
    render(<ServersCreateClient />);
    await makeOtherwiseValid(user);

    const nameInput = screen.getByLabelText("Instance name", { exact: false });
    await user.clear(nameInput);
    await user.type(nameInput, "  vt-padded  ");

    await user.click(screen.getByRole("button", { name: "Create Instance" }));
    expect(launchCreateMock).toHaveBeenCalledTimes(1);
    expect(launchCreateMock.mock.calls[0][0].name).toBe("vt-padded");
  });
});

describe("ServersCreateClient — the CTA waits for its option lists", () => {
  it("does not light up a page nobody has touched while the lists load", () => {
    flavorsQuery = stalled("loading");
    render(<ServersCreateClient />);

    // A list still arriving is "not yet", not a refusal — every query is
    // pending on first paint, and marking them all would open the screen in
    // four red sections over a disabled button.
    expect(erroredSections().length).toBe(0);
    expect(screen.queryByText("Wait for the flavors to load")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create Instance" })).toBeEnabled();
  });

  it("says to wait, and blocks, when submit is pressed mid-load", async () => {
    flavorsQuery = stalled("loading");
    const user = userEvent.setup();
    render(<ServersCreateClient />);

    await user.click(screen.getByRole("button", { name: "Create Instance" }));

    expect(launchCreateMock).not.toHaveBeenCalled();
    expect(screen.getAllByText("Wait for the flavors to load").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Create Instance" })).toBeDisabled();
  });

  it("blocks, and says to retry, when the flavor list failed to load", async () => {
    flavorsQuery = stalled("error");
    const user = userEvent.setup();
    render(<ServersCreateClient />);

    // The picker's own honest degradation is untouched…
    expect(screen.getAllByText("Couldn’t load these options.").length).toBeGreaterThan(0);
    // …and the primary action now says so too, instead of staying live over a
    // half-loaded Summary.
    expect(screen.getAllByText("Retry loading the flavors").length).toBeGreaterThan(0);
    const cta = screen.getByRole("button", { name: "Create Instance" });
    expect(cta).toBeDisabled();

    await user.click(cta);
    expect(launchCreateMock).not.toHaveBeenCalled();
  });
});

describe("ServersCreateClient — the screen opens submittable", () => {
  // The FIRST flavor cannot boot the default image, so a naive default would
  // open the screen needing a repair the user never asked for.
  const TINY = { id: "flavor-tiny", name: "m1.nano", vcpus: 1, ram: 256, disk: 0 };
  const SMALL = { id: "flavor-small", name: "m1.small", vcpus: 1, ram: 1024, disk: 20 };

  it("defaults to the smallest flavor that clears the image floor", async () => {
    flavorsQuery = query({ flavors: [TINY, FLAVOR, SMALL] });
    const user = userEvent.setup();
    render(<ServersCreateClient />);

    // The pick reads off the control itself; there is no spec line under the
    // field.
    expect(flavorFieldValue()).toContain("m1.small");
    expect(screen.queryByText("Undersized for this image.")).not.toBeInTheDocument();

    await makeOtherwiseValid(user);
    const cta = screen.getByRole("button", { name: "Create Instance" });
    expect(cta).toBeEnabled();
    await user.click(cta);
    expect(launchCreateMock.mock.calls[0][0].flavorRef).toBe("flavor-small");
  });

  it("falls back to the first flavor, and says why, when none qualifies", () => {
    flavorsQuery = query({ flavors: [TINY] });
    render(<ServersCreateClient />);

    expect(flavorFieldValue()).toContain("m1.nano");
    // No invalid pick is invented — the marker and the message both stand.
    expect(screen.getByText("Undersized for this image.")).toBeInTheDocument();
    expect(
      screen.getAllByText("Flavor RAM (256 MiB) is below the image minimum RAM (512 MiB)").length,
    ).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Create Instance" })).toBeDisabled();

    // …and it reaches the CONTROL, not just the page. `FormField` clones the
    // wiring onto its direct child, which here is `PickerSurface` — a component
    // that would drop it silently unless it forwards.
    const flavorInput = screen.getByRole("combobox", { name: "Flavor" });
    expect(flavorInput).toHaveAttribute("aria-invalid", "true");
    expect(flavorInput.getAttribute("aria-describedby")).toBeTruthy();
  });

  it("a user's own pick still wins over the default", async () => {
    flavorsQuery = query({ flavors: [TINY, FLAVOR, SMALL] });
    const user = userEvent.setup();
    render(<ServersCreateClient />);

    await user.click(screen.getByRole("combobox", { name: "Flavor" }));
    await user.click(screen.getByText("m1.medium"));

    expect(flavorFieldValue()).toContain("m1.medium");
  });
});

describe("ServersCreateClient — metadata (draft mode, repeatable)", () => {
  it("collects MULTIPLE metadata pairs", async () => {
    const user = userEvent.setup();
    render(<ServersCreateClient />);
    await user.click(screen.getByText("project-net"));

    // Paste rather than type: 36 keystrokes across four controlled fields are
    // 36 renders, which risks vitest's 5000ms default timeout under load.
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    await pasteInto(user, screen.getByRole("textbox", { name: "Metadata key 1" }), "environment");
    await pasteInto(user, screen.getByRole("textbox", { name: "Metadata value 1" }), "staging");
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    await pasteInto(user, screen.getByRole("textbox", { name: "Metadata key 2" }), "owner");
    await pasteInto(user, screen.getByRole("textbox", { name: "Metadata value 2" }), "platform-team");

    await user.click(screen.getByRole("button", { name: "Create Instance" }));

    expect(launchCreateMock).toHaveBeenCalledTimes(1);
    const form = launchCreateMock.mock.calls[0][0];
    expect(form.metadata).toEqual({ environment: "staging", owner: "platform-team" });
  });

  it("omits metadata entirely when no pair was entered", async () => {
    const user = userEvent.setup();
    render(<ServersCreateClient />);
    await user.click(screen.getByText("project-net"));

    await user.click(screen.getByRole("button", { name: "Create Instance" }));

    expect(launchCreateMock).toHaveBeenCalledTimes(1);
    const form = launchCreateMock.mock.calls[0][0];
    expect(form.metadata).toBeUndefined();
  });

  it("drops a pair whose key is blank rather than sending an empty key", async () => {
    const user = userEvent.setup();
    render(<ServersCreateClient />);
    await user.click(screen.getByText("project-net"));

    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    await user.type(screen.getByRole("textbox", { name: "Metadata value 1" }), "orphan");

    await user.click(screen.getByRole("button", { name: "Create Instance" }));

    expect(launchCreateMock).toHaveBeenCalledTimes(1);
    const form = launchCreateMock.mock.calls[0][0];
    expect(form.metadata).toBeUndefined();
  });

  it("keeps a keyed row whose value is blank, and drops a row whose key is blank", async () => {
    // `{ env: "" }` is a legitimate payload. A filter that also required a
    // non-blank value would silently drop it, and every other test in this file
    // would stay green.
    const user = userEvent.setup();
    render(<ServersCreateClient />);
    await user.click(screen.getByText("project-net"));

    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    await user.type(screen.getByRole("textbox", { name: "Metadata key 1" }), "env");
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    await user.type(screen.getByRole("textbox", { name: "Metadata value 2" }), "orphan");

    await user.click(screen.getByRole("button", { name: "Create Instance" }));

    expect(launchCreateMock).toHaveBeenCalledTimes(1);
    const form = launchCreateMock.mock.calls[0][0];
    expect(form.metadata).toEqual({ env: "" });
  });
});

describe("ServersCreateClient — data volume size", () => {
  // `parseInt("abc") || 100` would attach a 100 GB volume the user never asked
  // for; under `type="number"` the browser handed over "" and the same fallback
  // applied.
  it("refuses `abc` at the field instead of attaching a 100 GB volume", async () => {
    const user = userEvent.setup();
    render(<ServersCreateClient />);
    await makeOtherwiseValid(user);

    await user.click(screen.getByText("Attach a new data volume"));
    const sizeInput = screen.getByLabelText(/^Volume size \(GB\)/);
    await user.clear(sizeInput);
    await user.type(sizeInput, "abc");

    expect(sizeInput).toHaveValue("abc");
    expect(sizeInput).toHaveAttribute("aria-invalid", "true");
    expect(screen.getAllByText("Volume size (GB) must be an integer").length).toBeGreaterThan(0);
    const cta = screen.getByRole("button", { name: /^Create/ });
    expect(cta).toBeDisabled();
    await user.click(cta);
    expect(launchCreateMock).not.toHaveBeenCalled();
  });
});
