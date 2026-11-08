// Pure validation for the k8s cluster create form.
//
// Every rule here COMPOSES `src/lib/validation/field-rules.ts` — the product's
// one shared rule set (docs/UI-CONVENTIONS.md, "Field validation"). No regex is
// written locally except NAME_RE, which encodes a Magnum/CAPI-driver naming
// constraint the shared module has no rule for.
//
// The result is per FIELD, not only per section, so every field can state its own
// rule next to its input and set `aria-invalid`. A section's error is the FIRST
// of its field errors VERBATIM, so the inline message and CreateShell's
// `ctaReason` are always the same string.

import {
  cidrError,
  maxLengthError,
  numberRangeError,
  requiredError,
} from "@/lib/validation/field-rules";

// From the Magnum + CAPI-helm driver source (upstream source; not observed):
// - Magnum's own API constraint is far looser — wtypes.StringType(min_length=1,
//   max_length=242, pattern='^[a-zA-Z][a-zA-Z0-9_.-]*$') — magnum/api/controllers/v1/cluster.py:74-76.
// - The CAPI-helm driver derives the Helm release name from the cluster name and
//   hard-truncates it to exactly 30 chars before appending a 12-char random suffix:
//   driver.py _generate_release_name — `base_name = driver_utils.sanitized_name(cluster.name)`;
//   `trimmed_name = base_name[:30]`; `cluster.stack_id = f"{trimmed_name}-{random_bit}"`
//   (driver.py:1016-1029). sanitized_name() itself
//   lowercases and collapses any non-`[a-z0-9]` run to a hyphen (magnum_capi_helm/driver_utils.py:30-37).
//   Total release name = 30 + 1 + 12 = 43 chars, comfortably under Helm's 53-char cap — the
//   driver's 30-char truncation is its own conservative choice, not the Helm limit itself.
// Our 30-char max lines up exactly with that truncation boundary, so a name we accept is
// never silently mangled by the driver.
const NAME_RE = /^[a-z](?:[a-z0-9-]{0,28}[a-z0-9])?$/;

/** Max cluster name length — the driver's own truncation boundary (see above). */
export const CLUSTER_NAME_MAX = 30;

/**
 * The name rule, stated once and rendered BOTH under the field (as its hint)
 * and as its error.
 */
export const CLUSTER_NAME_RULE =
  "Use lowercase letters, digits and hyphens; start with a letter (max 30)";

/**
 * Worker-count ceiling.
 *
 * Magnum itself has no maximum `node_count`, so an unbounded value such as
 * `999999999` is accepted (202) and handed straight to CAPI, which then acts on
 * it. The field therefore needs a ceiling as well as a floor.
 *
 * 5000 is Kubernetes' OWN documented large-cluster limit ("no more than 5,000
 * nodes" — kubernetes.io Considerations for large clusters), so refusing above
 * it refuses only clusters upstream Kubernetes does not support. Deliberately
 * NOT a smaller, tidier number: the practical bound is the project's Nova
 * quota, which fails honestly with a backend fault the user can read, and a
 * client rule stricter than the service's own would refuse valid input.
 */
export const WORKER_COUNT_MAX = 5000;

export function isValidClusterName(name: string): boolean {
  return NAME_RE.test(name);
}

/**
 * Delegates the shape check to the shared `cidrError`, but keeps this
 * predicate's own blank contract: `cidrError` returns `undefined` (= acceptable)
 * for a blank value because emptiness is `requiredError`'s message, whereas
 * `isValidCidr("")` is `false` and callers rely on that. Dropping the guard
 * would fail OPEN.
 */
export function isValidCidr(v: string): boolean {
  const s = String(v).trim();
  if (!s) return false;
  return !cidrError(s, "4", "CIDR");
}

/** Every validated field on the screen — the key is the field, not the section. */
export type K8sFieldKey =
  | "name"
  | "templateId"
  | "masterCount"
  | "nodeCount"
  | "minNodes"
  | "maxNodes"
  | "apiCidrs"
  | "networkId"
  | "subnetId"
  | "subnetCidr"
  | "bootSize"
  | "etcdSize";

export type K8sFieldErrors = Partial<Record<K8sFieldKey, string>>;

export interface K8sCreateValidationInput {
  name: string;
  templateId: string;
  masterCount: 1 | 3;
  /** RAW field text — see the coercion note on `validateK8sCreate`. */
  nodeCount: string;
  autoscale: boolean;
  minNodes: string;
  maxNodes: string;
  cidrs: string[];
  netMode: "auto" | "existing";
  networkId: string;
  subnetId: string;
  subnetCidr: string;
  /** `k8s-create-body.ts`'s `octaviaProvider` — "amphora" | "ovn". */
  octaviaProvider: string;
  bootSize: string;
  etcdDedicated: boolean;
  etcdSize: string;
  /**
   * Whether a submit has already been REJECTED. It gates the MESSAGES only, not
   * `ok`: an emptiness message ("… is required", "Select a …") appears only once
   * a submit has been blocked, so a pristine form shows nothing; every format,
   * range and character message marks its field the moment it is typed, so a
   * refused input never leaves a live CTA to swallow the click
   * (docs/UI-CONVENTIONS.md, "Field validation").
   */
  touched: boolean;
}

export interface K8sCreateValidationResult {
  /** True validity — UNGATED by `touched`. This is what gates the submit. */
  ok: boolean;
  /** Every field error, ungated. */
  fields: K8sFieldErrors;
  /** Field errors as they should be RENDERED (emptiness gated on `touched`). */
  shown: K8sFieldErrors;
  // Section errors, derived from `shown` — the FIRST field error of the section,
  // verbatim. These feed CreateShell's `sections[].error`.
  cluster?: string;
  controlplane?: string;
  workers?: string;
  networking?: string;
  storage?: string;
}

/** Which fields belong to which CreateShell section, in render order. */
const SECTION_FIELDS: Record<
  "cluster" | "controlplane" | "workers" | "networking" | "storage",
  K8sFieldKey[]
> = {
  cluster: ["name", "templateId"],
  controlplane: ["masterCount"],
  workers: ["nodeCount", "minNodes", "maxNodes"],
  networking: ["apiCidrs", "networkId", "subnetId", "subnetCidr"],
  storage: ["bootSize", "etcdSize"],
};

/**
 * Validates the create form.
 *
 * Numeric fields arrive as RAW STRINGS. Parsing first (`parseInt(nodeCount, 10)`)
 * would turn `1.5` into 1 before any rule ran, silently rounding the fraction
 * and creating a cluster whose shape is not what was typed. Keeping the text is
 * what lets `integerError`/`numberRangeError` see `1.5` at all.
 */
export function validateK8sCreate(input: K8sCreateValidationInput): K8sCreateValidationResult {
  const fields: K8sFieldErrors = {};
  /** Field keys whose message is an emptiness/selection one — gated on `touched`. */
  const blank = new Set<K8sFieldKey>();

  const fail = (key: K8sFieldKey, msg: string | undefined, kind: "blank" | "rule" = "rule") => {
    if (!msg || fields[key]) return;
    fields[key] = msg;
    if (kind === "blank") blank.add(key);
  };

  // ── Cluster ───────────────────────────────────────────────────────────────
  const nameBlank = requiredError(input.name, "Cluster name");
  if (nameBlank) fail("name", nameBlank, "blank");
  else {
    // The trimmed value is what the payload sends (k8s-create-body.ts), so it
    // is what the rule judges.
    const trimmed = input.name.trim();
    fail(
      "name",
      maxLengthError(trimmed, CLUSTER_NAME_MAX, "Cluster name") ??
        (isValidClusterName(trimmed) ? undefined : CLUSTER_NAME_RULE),
    );
  }
  if (!input.templateId) fail("templateId", "Select a Kubernetes version", "blank");

  // ── Control plane ─────────────────────────────────────────────────────────
  if (input.masterCount !== 1 && input.masterCount !== 3) {
    fail("masterCount", "Control plane size must be 1 or 3 nodes");
  }

  // ── Workers ───────────────────────────────────────────────────────────────
  // The field's own label flips with autoscaling, and the message carries the
  // label the operator can actually see.
  const nodeLabel = input.autoscale ? "Desired count" : "Worker count";
  const countRange = { min: 1, max: WORKER_COUNT_MAX, integer: true } as const;
  fail("nodeCount", requiredError(input.nodeCount, nodeLabel), "blank");
  fail("nodeCount", numberRangeError(input.nodeCount, countRange, nodeLabel));

  if (input.autoscale) {
    // The same ceiling applies to the autoscaler bounds: `max_node_count` is a
    // cluster LABEL the autoscaler acts on, so an unbounded maximum reaches the
    // control plane by the same mechanism as an unbounded worker count.
    fail("minNodes", requiredError(input.minNodes, "Minimum nodes"), "blank");
    fail("minNodes", numberRangeError(input.minNodes, countRange, "Minimum nodes"));
    fail("maxNodes", requiredError(input.maxNodes, "Maximum nodes"), "blank");
    fail("maxNodes", numberRangeError(input.maxNodes, countRange, "Maximum nodes"));

    const min = Number(input.minNodes);
    const max = Number(input.maxNodes);
    const desired = Number(input.nodeCount);
    if (!fields.minNodes && !fields.maxNodes && max < min) {
      fail("maxNodes", "Maximum nodes must be greater than or equal to minimum");
    }
    if (
      !fields.nodeCount &&
      !fields.minNodes &&
      !fields.maxNodes &&
      (desired < min || desired > max)
    ) {
      fail("nodeCount", "Desired count must be between the minimum and maximum");
    }
  }

  // ── Networking ────────────────────────────────────────────────────────────
  for (const c of input.cidrs) {
    // The message names the offending chip rather than the field: the list is
    // a chip row, not a single control, so "which one" is the whole point.
    if (!isValidCidr(c)) {
      fail("apiCidrs", `“${c}” is not a valid CIDR`);
      break;
    }
  }
  // The OVN Octavia driver rejects `allowed_cidrs` outright (a 501
  // UnsupportedOptionError) — the same incompatibility for which the Load
  // Balancers detail screen withholds its own allowed-CIDRs control on OVN
  // listeners. Amphora is unaffected: it supports this.
  if (input.octaviaProvider === "ovn" && input.cidrs.length > 0) {
    fail("apiCidrs", "OVN doesn't support restricting the API by source range");
  }
  if (input.netMode === "existing") {
    if (!input.networkId) fail("networkId", "Select a network", "blank");
    else if (!input.subnetId) fail("subnetId", "Select a subnet", "blank");
  } else {
    fail("subnetCidr", requiredError(input.subnetCidr, "Node subnet CIDR"), "blank");
    fail("subnetCidr", cidrError(input.subnetCidr, "4", "Node subnet CIDR"));
  }

  // ── Storage ───────────────────────────────────────────────────────────────
  // No ceiling is invented for a volume size — Cinder's quota is the real bound
  // and it fails with a backend fault the operator can read. `integer: true`
  // stops `Boot volume size = 1.5` from being rounded to 1 on its way to Magnum.
  const sizeRule = { min: 1, integer: true } as const;
  fail("bootSize", requiredError(input.bootSize, "Boot volume size (GB)"), "blank");
  fail("bootSize", numberRangeError(input.bootSize, sizeRule, "Boot volume size (GB)"));
  if (input.etcdDedicated) {
    fail("etcdSize", requiredError(input.etcdSize, "etcd volume size (GB)"), "blank");
    fail("etcdSize", numberRangeError(input.etcdSize, sizeRule, "etcd volume size (GB)"));
  }

  // ── reveal ────────────────────────────────────────────────────────────────
  const shown: K8sFieldErrors = {};
  for (const [key, msg] of Object.entries(fields) as [K8sFieldKey, string][]) {
    if (input.touched || !blank.has(key)) shown[key] = msg;
  }

  const result: K8sCreateValidationResult = {
    ok: Object.keys(fields).length === 0,
    fields,
    shown,
  };
  for (const [section, keys] of Object.entries(SECTION_FIELDS)) {
    const first = keys.map((k) => shown[k]).find(Boolean);
    if (first) result[section as keyof typeof SECTION_FIELDS] = first;
  }
  return result;
}
