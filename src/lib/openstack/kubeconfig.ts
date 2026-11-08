/**
 * kubeconfig.ts — turns a Magnum cluster into a downloadable kubeconfig, the
 * same way `openstack coe cluster config` does.
 *
 * Flow:
 *   1. `GET /certificates/{cluster}` → the cluster CA. A driver that already
 *      returns a whole kubeconfig short-circuits here; capi-helm does not.
 *   2. Generate an RSA key + CSR for `CN=admin, O=system:masters` in the
 *      browser — the private half never leaves it (see `pkcs10.ts`).
 *   3. `POST /certificates {cluster_uuid, csr}` → the signed client cert.
 *   4. Assemble the YAML with the CA, the cert, the key and `api_address`.
 *
 * `certificate:get` / `certificate:create` both hold for the `member` role, so
 * this is not an admin-only path.
 *
 * Everything except `buildClusterKubeconfig` is pure; the orchestrator takes an
 * injectable client so the whole flow is unit-testable without the network.
 */

import { generateClientKeyAndCsr, type ClientKeyAndCsr } from "@/lib/pkcs10";
import {
  getClusterCertificate,
  signClusterCertificate,
  type ClusterCertificate,
} from "@/lib/openstack/magnum";

/** Subject Magnum's CA maps to Kubernetes cluster-admin. */
const ADMIN_SUBJECT = { commonName: "admin", organization: "system:masters" } as const;

const YAML_MARKERS = ["apiVersion:", "clusters:", "kind:"];

function looksLikeKubeconfig(text: string): boolean {
  return YAML_MARKERS.some((m) => text.includes(m));
}

/** A driver may hand back the kubeconfig either as plain YAML or base64-wrapped. */
export function decodeMaybeBase64Yaml(raw: string): string {
  const trimmed = raw.trim();
  if (YAML_MARKERS.some((m) => trimmed.startsWith(m))) return trimmed;
  try {
    const decoded = atob(trimmed.replace(/\s/g, ""));
    if (looksLikeKubeconfig(decoded)) return decoded;
  } catch {
    // Not base64 — fall through and hand back what we were given.
  }
  return raw;
}

/**
 * The short-circuit: a complete kubeconfig already in the certificate response,
 * under `files.kubeconfig` (any casing) or a bare `kubeconfig` key. Returns
 * `null` when the driver only supplied a CA, which is the capi-helm case.
 */
export function extractKubeconfigFromCertificate(res: unknown): string | null {
  if (res == null) return null;
  if (typeof res === "string") {
    return looksLikeKubeconfig(res.trim()) ? res.trim() : null;
  }
  if (typeof res !== "object") return null;

  const root = res as ClusterCertificate & { kubeconfig?: unknown };
  const files = root.files;
  if (files && typeof files === "object") {
    const named = Object.entries(files).find(
      ([key, value]) => key.toLowerCase() === "kubeconfig" && typeof value === "string",
    );
    const anyYaml = Object.values(files).find(
      (v) => typeof v === "string" && looksLikeKubeconfig(v),
    );
    const hit = named?.[1] ?? anyYaml;
    if (typeof hit === "string") return decodeMaybeBase64Yaml(hit);
  }
  if (typeof root.kubeconfig === "string") return decodeMaybeBase64Yaml(root.kubeconfig);
  return null;
}

/** The `pem` of a certificate GET or signing POST; `""` when absent. */
export function extractCertificatePem(res: unknown): string {
  if (res == null || typeof res !== "object") return "";
  const pem = (res as ClusterCertificate).pem;
  return typeof pem === "string" ? pem : "";
}

/** `api_address` → a kubeconfig `server` URL. Magnum reports it with a scheme,
 *  but an address without one is still valid input and gets `https://`. */
export function kubeconfigServerUrl(apiAddress: string | null | undefined): string {
  const trimmed = (apiAddress ?? "").trim();
  if (!trimmed) return "";
  return /^https?:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
}

/** Cluster name → download file name, e.g. `prod-eu` → `prod-eu-kubeconfig.yaml`. */
export function kubeconfigFileName(clusterName: string): string {
  const safe =
    String(clusterName || "")
      .replace(/[^a-z0-9-_]+/gi, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 64) || "cluster";
  return `${safe}-kubeconfig.yaml`;
}

export interface KubeconfigParts {
  /** Names the cluster, context and user entries — the cluster's own name. */
  contextName: string;
  serverUrl: string;
  caPem: string;
  clientCertPem: string;
  clientKeyPem: string;
}

/** The embedded `*-data` fields are base64 of the PEM TEXT, not of its DER. */
function pemToKubeData(pem: string): string {
  return btoa(pem);
}

export function buildKubeconfigYaml(parts: KubeconfigParts): string {
  const name = (parts.contextName || "cluster").replace(/\s+/g, "-");
  return `apiVersion: v1
kind: Config
clusters:
- cluster:
    certificate-authority-data: ${pemToKubeData(parts.caPem)}
    server: ${parts.serverUrl}
  name: ${name}
contexts:
- context:
    cluster: ${name}
    user: ${name}
  name: ${name}
current-context: ${name}
users:
- name: ${name}
  user:
    client-certificate-data: ${pemToKubeData(parts.clientCertPem)}
    client-key-data: ${pemToKubeData(parts.clientKeyPem)}
`;
}

export interface BuildKubeconfigInput {
  clusterId: string;
  clusterName: string;
  /** The cluster's `api_address`. The action is gated on it upstream. */
  apiAddress: string | null | undefined;
}

/** The transport + crypto the orchestrator needs, injectable for tests. */
export interface KubeconfigDeps {
  getCertificate: (clusterId: string) => Promise<ClusterCertificate>;
  signCertificate: (clusterId: string, csr: string) => Promise<ClusterCertificate>;
  generateKeyAndCsr: () => Promise<ClientKeyAndCsr>;
}

const defaultDeps: KubeconfigDeps = {
  getCertificate: getClusterCertificate,
  signCertificate: signClusterCertificate,
  generateKeyAndCsr: () => generateClientKeyAndCsr(ADMIN_SUBJECT),
};

/**
 * Fetch, sign and assemble the kubeconfig YAML for one cluster. Throws on a
 * refused or incomplete certificate call — the caller's tracked toast surfaces
 * the backend message verbatim.
 */
export async function buildClusterKubeconfig(
  input: BuildKubeconfigInput,
  deps: KubeconfigDeps = defaultDeps,
): Promise<string> {
  const serverUrl = kubeconfigServerUrl(input.apiAddress);
  if (!serverUrl) {
    throw new Error("The cluster has no API endpoint yet.");
  }

  const caResponse = await deps.getCertificate(input.clusterId);

  const ready = extractKubeconfigFromCertificate(caResponse);
  if (ready) return ready;

  const caPem = extractCertificatePem(caResponse);
  if (!caPem) {
    throw new Error("Magnum returned no CA certificate for this cluster.");
  }

  const { csrPem, clientKeyPem } = await deps.generateKeyAndCsr();
  const signed = await deps.signCertificate(input.clusterId, csrPem);

  const clientCertPem = extractCertificatePem(signed);
  if (!clientCertPem) {
    throw new Error("Magnum returned no signed client certificate for this cluster.");
  }

  return buildKubeconfigYaml({
    contextName: input.clusterName || input.clusterId,
    serverUrl,
    caPem,
    clientCertPem,
    clientKeyPem,
  });
}
