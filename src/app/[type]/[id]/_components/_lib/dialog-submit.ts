/**
 * dialog-submit.ts — the instance detail page's parameter-dialog submit.
 *
 * The counterpart to `hydrate-dialog.ts`: hydration injects the live picker
 * data into an open dialog's field config, this routes the resulting values to
 * the matching live mutation. It lives outside `ServerDetailClient` so the
 * routing is testable AS SHIPPED, including the real call-site lookups
 * (`cfg.fields.find(...)?.liveOptions`): renaming a field key fails the tests.
 *
 * A rule this switch enforces itself (a required selection left empty, a
 * description over the length cap) is a CLIENT-side rule break, never a
 * backend rejection: it returns a `FieldError` instead of dispatching, and
 * `ParamDialog` renders it on the owning field via `FormDialog`'s
 * `keepOpenOnSubmit` contract — no toast, the dialog stays open, the user's
 * input survives. A genuine Nova/Neutron rejection is a different thing
 * entirely and is never raised here: it is reported by the tracked toast
 * inside the param-action hook once the dispatched mutation actually settles.
 */

import type { UseServerParamActionsResult } from "@/hooks/use-server-param-actions";
import {
  diffSecurityGroups,
  isNoOpSecurityGroupDiff,
  prepareDescription,
  resolveFixedIpCidr,
  validateFixedIp,
  type FieldError,
} from "../../_lib/dialog-logic";
import type { DialogConfig, DialogValues } from "../server-detail-dialog-types";

/** Exactly the mutations this switch dispatches — pinned to the hook's own
 *  result type, so a signature change there fails here rather than drifting. */
export type DialogSubmitActions = Pick<
  UseServerParamActionsResult,
  | "snapshot"
  | "resize"
  | "rescue"
  | "attachInterface"
  | "attachVolume"
  | "attachFloatingIp"
  | "manageSecurityGroups"
  | "updateDescription"
>;

export interface DialogSubmitDeps {
  actions: DialogSubmitActions;
  /** The instance's CURRENT security group names — the left-hand side of the
   *  membership diff. */
  currentSgNames: readonly string[];
  /** Manage-security-groups submitted with no membership change: nothing is
   *  dispatched and the screen says so. The only non-mutation side effect this
   *  module has, injected so the routing itself stays pure. */
  onNoOpSecurityGroups: () => void;
}

/**
 * Route one submitted dialog to its live mutation.
 *
 * `cfg` is the HYDRATED config (carries `liveOptions`), so a select the
 * operator never touched resolves to the first live option — EXCEPT on a
 * `noDefault` field, where "never touched" is not a selection at all and must
 * not silently become one (see `pick`).
 */
export function submitDialog(
  cfg: DialogConfig,
  values: DialogValues,
  deps: DialogSubmitDeps,
): FieldError | void {
  const { actions, currentSgNames, onNoOpSecurityGroups } = deps;

  // Resolve a select/flavor field value against its live options.
  //
  // The first-live-option fallback is the default for an ordinary select: the
  // operator who leaves it alone gets the option the control already shows.
  // A `noDefault` field is the exact opposite — rebuild-from-image, resize,
  // rescue, attach-to-network and allocate-from-external-network suppress that
  // fallback precisely so nothing destructive or allocating fires against an
  // arbitrary first option. Applying it to them would make every one of those
  // fields' guards below unreachable: `pick("image")` on an untouched Rescue
  // dialog would return the first live rescue image, leaving "Rescue requires an
  // explicit image" enforced only by `ParamDialog.needsExplicitChoice` disabling
  // the button. Returning "" for an unchosen `noDefault` field keeps the guard
  // real — defence in depth behind that disabled button, not a replacement for it.
  const pick = (key: string): string => {
    const f = cfg.fields.find((x) => x.key === key);
    const v = ((values[key] as string) ?? "").trim();
    const opts = f?.liveOptions ?? [];
    if (opts.length > 0) {
      if (opts.some((o) => o.value === v) && v) return v;
      return f?.noDefault ? "" : opts[0].value;
    }
    return v;
  };
  const text = (key: string) => ((values[key] as string) ?? "").trim();

  switch (cfg.kind) {
    case "snapshot": {
      const name = text("name");
      if (!name) return { field: "name", message: "Enter an image name." };
      actions.snapshot(name);
      break;
    }
    case "resize": {
      const flavorRef = pick("flavor");
      if (!flavorRef) return { field: "flavor", message: "Select a target flavor." };
      actions.resize(flavorRef);
      break;
    }
    case "rescue": {
      const img = pick("image");
      if (!img) return { field: "image", message: "Select a rescue image." };
      actions.rescue({ rescue_image_ref: img });
      break;
    }
    case "attach-interface": {
      const mode = (values.mode as string) ?? "network";
      if (mode === "port") {
        const port = pick("port");
        if (!port) return { field: "port", message: "Select a port to attach." };
        actions.attachInterface({ port_id: port });
      } else {
        const net = pick("net");
        if (!net) return { field: "net", message: "Select a network to attach." };
        const fixedIp = text("fixedIp");
        // A specific subnet (≠ "Any subnet") routes through the
        // create-port-then-attach flow (Nova won't take subnet_id).
        const subnetSel = pick("subnet");
        const subnetId =
          subnetSel && subnetSel !== "Any subnet" ? subnetSel : undefined;
        // An address outside the chosen subnet reaches Nova and comes back as an
        // HTTP 500 carrying a launchpad URL and a Python class name, so it is
        // checked before dispatch. The subnet's CIDR rides on its own picker
        // option (`toSubnetOptions`) — resolved here, not parsed back out
        // of the "name (cidr)" label. `resolveFixedIpCidr` (not a bare "was a
        // subnet explicitly picked?" check) also covers the single-subnet
        // auto-collapse case, where this field never renders at all — see its
        // doc comment for why that case differs from "several subnets, no choice".
        const subnetOptions =
          cfg.fields.find((f) => f.key === "subnet")?.liveOptions ?? [];
        const subnetCidr = resolveFixedIpCidr(subnetSel, subnetOptions);
        const fixedIpError = validateFixedIp(fixedIp, subnetCidr);
        if (fixedIpError) return fixedIpError;
        actions.attachInterface({
          net_id: net,
          ...(fixedIp ? { fixed_ips: [{ ip_address: fixedIp }] } : {}),
          ...(subnetId ? { subnet_id: subnetId } : {}),
        });
      }
      break;
    }
    case "attach-detach-volume": {
      const vol = pick("vol");
      if (!vol) return { field: "vol", message: "Select a volume to attach." };
      // There is no device field — Nova auto-assigns the device.
      actions.attachVolume(vol);
      break;
    }
    case "attach-detach-floating-ip": {
      // A "Source" segment chooses between associating an existing
      // free FIP and allocating a fresh one from an external network. The
      // target port is required in both modes. `pick` resolves the selected
      // (or first live) option per field.
      const port = pick("port");
      if (!port) return { field: "port", message: "Select a target port." };
      const mode = (values.fipMode as string) ?? "existing";
      if (mode === "allocate") {
        const extNet = pick("extNet");
        if (!extNet) return { field: "extNet", message: "Select an external network." };
        // Thread the optional external subnet into the Neutron
        // createFloatingIp body (subnet_id); "Any subnet" → omit.
        const extSubnetSel = pick("extSubnet");
        const allocateSubnetId =
          extSubnetSel && extSubnetSel !== "Any subnet" ? extSubnetSel : undefined;
        actions.attachFloatingIp({
          allocateNetworkId: extNet,
          allocateSubnetId,
          portId: port,
        });
      } else {
        const fip = pick("fip");
        if (!fip) return { field: "fip", message: "Select a floating IP." };
        actions.attachFloatingIp({ fipId: fip, portId: port });
      }
      break;
    }
    case "manage-security-groups": {
      const selected = (values.groups as Record<string, boolean>) ?? {};
      const diff = diffSecurityGroups(selected, currentSgNames);
      if (isNoOpSecurityGroupDiff(diff)) {
        onNoOpSecurityGroups();
        return;
      }
      actions.manageSecurityGroups(diff.add, diff.remove);
      break;
    }
    case "desc": {
      // PUT /servers/{id} description. An empty value CLEARS it (Nova
      // accepts ""), so we don't require a value; we only cap the length
      // (Nova rejects > 255). Success is toasted on resolve (DATA-class).
      const descResult = prepareDescription((values.desc as string) ?? "");
      if ("error" in descResult) return descResult.error;
      actions.updateDescription(descResult.value);
      break;
    }
    default:
      return;
  }
  // Every dispatched dialog action — TRANSITION (resize/rescue) and DATA-class
  // alike — reports its outcome through the global tracked toast driven inside
  // the param-action hook. No optimistic "… requested" toast is fired here; only
  // the validation guards above return a `FieldError` instead of dispatching.
}
