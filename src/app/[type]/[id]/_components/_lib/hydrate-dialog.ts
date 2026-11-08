// Pure mapping: injects live picker data + state into the open dialog's field
// config for ServerDetailClient. Static fields (text/password) pass through
// unchanged. Hydration is wiring, not layout — the dialog markup is untouched —
// and a pure transform with no hooks or dispatches.

import type { PickerOption, PickerResult, SgPickerResult } from "@/hooks/use-server-pickers";
import type { DialogField, DialogConfig } from "../server-detail-dialog-types";

export interface HydrateDialogArgs {
  dialog: DialogConfig | null;
  flavorsP: PickerResult;
  rescueImagesP: PickerResult;
  networksP: PickerResult;
  unboundPortsP: PickerResult;
  subnetsP: PickerResult;
  volumesP: PickerResult;
  fipsP: PickerResult;
  serverPortsP: PickerResult;
  extNetworksP: PickerResult;
  extSubnetsP: PickerResult;
  sgP: SgPickerResult;
  currentSgNames: string[];
  /**
   * The instance's own fixed IPs that already carry a floating IP — filters
   * the attach-detach-floating-ip target-port field so it never offers a fixed
   * IP Neutron will 409 on
   * (`FloatingIPPortAlreadyAssociated`). Ignored by every other dialog kind.
   */
  associatedFixedIps: string[];
}

export function hydrateDialog({
  dialog,
  flavorsP,
  rescueImagesP,
  networksP,
  unboundPortsP,
  subnetsP,
  volumesP,
  fipsP,
  serverPortsP,
  extNetworksP,
  extSubnetsP,
  sgP,
  currentSgNames,
  associatedFixedIps,
}: HydrateDialogArgs): DialogConfig | null {
  if (!dialog) return null;
  const st = (p: PickerResult | SgPickerResult) => ({
    isLoading: p.isLoading,
    isError: p.isError,
    isEmpty: p.isEmpty,
  });
  const patch = (key: string, opts: PickerOption[], state?: DialogField["liveState"]) =>
    (f: DialogField): DialogField =>
      f.key === key ? { ...f, liveOptions: opts, liveState: state } : f;
  const mapFields = (fn: (f: DialogField) => DialogField) => ({
    ...dialog,
    fields: dialog.fields.map(fn),
  });

  switch (dialog.kind) {
    case "resize":
      return mapFields(patch("flavor", flavorsP.options, st(flavorsP)));
    case "rescue":
      // No cloud-default entry: see the field's own comment. The live list is
      // the whole set, and `noDefault` renders the placeholder.
      return mapFields(patch("image", rescueImagesP.options, st(rescueImagesP)));
    case "attach-interface":
      return mapFields((f) => {
        if (f.key === "net")
          return { ...f, liveOptions: networksP.options, liveState: st(networksP) };
        if (f.key === "port")
          return { ...f, liveOptions: unboundPortsP.options, liveState: st(unboundPortsP) };
        if (f.key === "subnet")
          // Live subnets for the chosen network, "Any subnet" first.
          // Auto-collapse: shown only when the network has >1 subnet.
          return {
            ...f,
            liveOptions: [{ value: "Any subnet", label: "Any subnet" }, ...subnetsP.options],
            liveState: st(subnetsP),
            when: (v) => v.mode === "network" && subnetsP.options.length > 1,
          };
        return f;
      });
    case "attach-detach-volume":
      return mapFields(patch("vol", volumesP.options, st(volumesP)));
    case "attach-detach-floating-ip": {
      // Two sources. "Use a free floating IP" → the project's
      // UNASSOCIATED FIPs (fipsP). "Allocate from external network" → an
      // external-network select (extNetworksP) + optional external subnet
      // (extSubnetsP, keyed on the chosen external net). The target port is
      // the instance's own ports (serverPortsP) in both modes.
      return mapFields((f) => {
        if (f.key === "fip")
          return { ...f, liveOptions: fipsP.options, liveState: st(fipsP) };
        if (f.key === "port") {
          // Filter by (port, fixed IP) PAIR, not by port: a port can carry
          // several fixed IPs and Neutron's constraint is per fixed IP, so a
          // port survives as long as at least one of its own fixed IPs is
          // still free. This function's OWN filter is exact per pair — the
          // over-exclusion noted at `associatedFixedIpsFromNetworks`
          // (_lib/associated-fixed-ips.ts) is in how `associatedFixedIps`
          // itself gets BUILT from the Networks section, not in this filter.
          // `liveState` is recomputed from the FILTERED list (not
          // `st(serverPortsP)`, which reflects the raw unfiltered picker) —
          // otherwise a single-fixed-IP instance whose only port gets
          // filtered to zero would report `isEmpty: false`, the submit gate
          // would stay open, and the dialog would dispatch with an undefined
          // port.
          const targets = serverPortsP.options.filter((o) =>
            (o.fixedIps ?? []).some((ip) => !associatedFixedIps.includes(ip)),
          );
          return {
            ...f,
            liveOptions: targets,
            liveState: {
              isLoading: serverPortsP.isLoading,
              isError: serverPortsP.isError,
              isEmpty:
                !serverPortsP.isLoading && !serverPortsP.isError && targets.length === 0,
            },
          };
        }
        if (f.key === "extNet")
          return { ...f, liveOptions: extNetworksP.options, liveState: st(extNetworksP) };
        if (f.key === "extSubnet")
          return {
            ...f,
            liveOptions: [{ value: "Any subnet", label: "Any subnet" }, ...extSubnetsP.options],
            liveState: st(extSubnetsP),
          };
        return f;
      });
    }
    case "manage-security-groups":
      return {
        ...dialog,
        // Seed membership from the instance's CURRENT groups.
        initial: {
          groups: Object.fromEntries(
            sgP.groups.map(([n]) => [n, currentSgNames.includes(n)]),
          ),
        },
        fields: dialog.fields.map((f) =>
          f.key === "groups"
            ? { ...f, groups: sgP.groups, liveState: st(sgP) }
            : f,
        ),
      };
    default:
      return dialog;
  }
}
