/**
 * @vitest-environment node
 */
/**
 * kubeconfig — response-shape extraction, YAML assembly and the two-call
 * orchestration, all against injected deps so no test touches the network.
 *
 * The shapes asserted here are the capi-helm driver's: `GET /certificates/{id}`
 * answers `{cluster_uuid, links, pem}` with no `files`, and `POST /certificates`
 * answers `{cluster_uuid, links, csr, pem}`. The `files.kubeconfig` branch
 * covers drivers that short-circuit the signing step, which is why it is
 * exercised without being the capi-helm path.
 */
import { describe, it, expect, vi } from "vitest";

import {
  buildClusterKubeconfig,
  buildKubeconfigYaml,
  decodeMaybeBase64Yaml,
  extractCertificatePem,
  extractKubeconfigFromCertificate,
  kubeconfigFileName,
  kubeconfigServerUrl,
  type KubeconfigDeps,
} from "./kubeconfig";

const KUBECONFIG_YAML = "apiVersion: v1\nkind: Config\nclusters: []\n";
const CA_PEM = "-----BEGIN CERTIFICATE-----\nQ0E=\n-----END CERTIFICATE-----\n";
const CLIENT_PEM = "-----BEGIN CERTIFICATE-----\nQ0xJ\n-----END CERTIFICATE-----\n";
const KEY_PEM = "-----BEGIN PRIVATE KEY-----\nS0VZ\n-----END PRIVATE KEY-----\n";

function deps(over: Partial<KubeconfigDeps> = {}): KubeconfigDeps {
  return {
    getCertificate: vi.fn().mockResolvedValue({ pem: CA_PEM }),
    signCertificate: vi.fn().mockResolvedValue({ pem: CLIENT_PEM }),
    generateKeyAndCsr: vi
      .fn()
      .mockResolvedValue({ csrPem: "CSR", clientKeyPem: KEY_PEM }),
    ...over,
  };
}

describe("extractKubeconfigFromCertificate", () => {
  it("returns null for the capi-helm shape, which only carries a CA", () => {
    expect(
      extractKubeconfigFromCertificate({ cluster_uuid: "c1", links: [], pem: CA_PEM }),
    ).toBeNull();
  });

  it("reads a plain kubeconfig out of files", () => {
    expect(
      extractKubeconfigFromCertificate({ files: { kubeconfig: KUBECONFIG_YAML } }),
    ).toBe(KUBECONFIG_YAML.trim());
  });

  it("decodes a base64-wrapped kubeconfig", () => {
    expect(
      extractKubeconfigFromCertificate({ files: { kubeconfig: btoa(KUBECONFIG_YAML) } }),
    ).toBe(KUBECONFIG_YAML);
  });

  it("tolerates a differently-cased key", () => {
    expect(extractKubeconfigFromCertificate({ files: { Kubeconfig: KUBECONFIG_YAML } })).toBe(
      KUBECONFIG_YAML.trim(),
    );
  });

  it("falls back to any file whose content reads as a kubeconfig", () => {
    expect(
      extractKubeconfigFromCertificate({ files: { "config.yaml": KUBECONFIG_YAML } }),
    ).toBe(KUBECONFIG_YAML.trim());
  });

  it("reads a bare kubeconfig key", () => {
    expect(extractKubeconfigFromCertificate({ kubeconfig: KUBECONFIG_YAML })).toBe(
      KUBECONFIG_YAML.trim(),
    );
  });

  it("accepts a raw YAML string response, and rejects any other string", () => {
    expect(extractKubeconfigFromCertificate(`  ${KUBECONFIG_YAML}`)).toBe(
      KUBECONFIG_YAML.trim(),
    );
    expect(extractKubeconfigFromCertificate("Not Found")).toBeNull();
  });

  it("returns null for empty inputs and for files holding no kubeconfig", () => {
    expect(extractKubeconfigFromCertificate(null)).toBeNull();
    expect(extractKubeconfigFromCertificate(undefined)).toBeNull();
    expect(extractKubeconfigFromCertificate(42)).toBeNull();
    expect(extractKubeconfigFromCertificate({ files: { "ca.pem": CA_PEM } })).toBeNull();
  });
});

describe("decodeMaybeBase64Yaml", () => {
  it("hands back input that is neither YAML nor decodable base64", () => {
    expect(decodeMaybeBase64Yaml("nonsense!!")).toBe("nonsense!!");
  });

  it("hands back base64 that does not decode to a kubeconfig", () => {
    const encoded = btoa("just some text");
    expect(decodeMaybeBase64Yaml(encoded)).toBe(encoded);
  });
});

describe("extractCertificatePem", () => {
  it("reads pem, and returns empty for anything else", () => {
    expect(extractCertificatePem({ pem: CA_PEM })).toBe(CA_PEM);
    expect(extractCertificatePem({ cluster_uuid: "c1" })).toBe("");
    expect(extractCertificatePem(null)).toBe("");
    expect(extractCertificatePem("pem")).toBe("");
  });
});

describe("kubeconfigServerUrl", () => {
  it("keeps an address that already carries a scheme", () => {
    expect(kubeconfigServerUrl("https://203.0.113.188:6443")).toBe("https://203.0.113.188:6443");
    expect(kubeconfigServerUrl("http://10.0.0.5:6443")).toBe("http://10.0.0.5:6443");
  });

  it("prefixes https for a bare address", () => {
    expect(kubeconfigServerUrl("10.0.0.5:6443")).toBe("https://10.0.0.5:6443");
    expect(kubeconfigServerUrl("  api.example.test  ")).toBe("https://api.example.test");
  });

  it("returns empty for a cluster with no API address yet", () => {
    expect(kubeconfigServerUrl(null)).toBe("");
    expect(kubeconfigServerUrl(undefined)).toBe("");
    expect(kubeconfigServerUrl("   ")).toBe("");
  });
});

describe("kubeconfigFileName", () => {
  it("names the file after the cluster", () => {
    expect(kubeconfigFileName("prod-eu")).toBe("prod-eu-kubeconfig.yaml");
  });

  it("replaces characters a file name cannot carry and trims the separators", () => {
    expect(kubeconfigFileName("my cluster/../x")).toBe("my_cluster_x-kubeconfig.yaml");
  });

  it("falls back to 'cluster' for an empty or fully-stripped name", () => {
    expect(kubeconfigFileName("")).toBe("cluster-kubeconfig.yaml");
    expect(kubeconfigFileName("///")).toBe("cluster-kubeconfig.yaml");
  });

  it("caps a very long name", () => {
    expect(kubeconfigFileName("a".repeat(200))).toBe(`${"a".repeat(64)}-kubeconfig.yaml`);
  });
});

describe("buildKubeconfigYaml", () => {
  const yaml = buildKubeconfigYaml({
    contextName: "prod eu",
    serverUrl: "https://1.2.3.4:6443",
    caPem: CA_PEM,
    clientCertPem: CLIENT_PEM,
    clientKeyPem: KEY_PEM,
  });

  it("embeds base64 of the PEM TEXT, not of its decoded DER", () => {
    expect(yaml).toContain(`certificate-authority-data: ${btoa(CA_PEM)}`);
    expect(yaml).toContain(`client-certificate-data: ${btoa(CLIENT_PEM)}`);
    expect(yaml).toContain(`client-key-data: ${btoa(KEY_PEM)}`);
  });

  it("names cluster, context and user identically, with spaces hyphenated", () => {
    expect(yaml).toContain("  name: prod-eu\n");
    expect(yaml).toContain("current-context: prod-eu");
    expect(yaml).toContain("    cluster: prod-eu");
    expect(yaml).toContain("    user: prod-eu");
  });

  it("carries the server URL and a v1 Config header", () => {
    expect(yaml.startsWith("apiVersion: v1\nkind: Config\n")).toBe(true);
    expect(yaml).toContain("server: https://1.2.3.4:6443");
  });

  it("falls back to 'cluster' with no context name", () => {
    expect(
      buildKubeconfigYaml({
        contextName: "",
        serverUrl: "https://1.2.3.4:6443",
        caPem: CA_PEM,
        clientCertPem: CLIENT_PEM,
        clientKeyPem: KEY_PEM,
      }),
    ).toContain("current-context: cluster");
  });
});

describe("buildClusterKubeconfig", () => {
  const input = { clusterId: "c1", clusterName: "play", apiAddress: "https://1.2.3.4:6443" };

  it("signs a client certificate and assembles the YAML (the capi-helm path)", async () => {
    const d = deps();
    const yaml = await buildClusterKubeconfig(input, d);

    expect(d.getCertificate).toHaveBeenCalledWith("c1");
    expect(d.signCertificate).toHaveBeenCalledWith("c1", "CSR");
    expect(yaml).toContain(`certificate-authority-data: ${btoa(CA_PEM)}`);
    expect(yaml).toContain(`client-certificate-data: ${btoa(CLIENT_PEM)}`);
    expect(yaml).toContain("server: https://1.2.3.4:6443");
    expect(yaml).toContain("current-context: play");
  });

  it("short-circuits without generating a key when the driver already returns one", async () => {
    const d = deps({
      getCertificate: vi.fn().mockResolvedValue({ files: { kubeconfig: KUBECONFIG_YAML } }),
    });
    await expect(buildClusterKubeconfig(input, d)).resolves.toBe(KUBECONFIG_YAML.trim());
    expect(d.generateKeyAndCsr).not.toHaveBeenCalled();
    expect(d.signCertificate).not.toHaveBeenCalled();
  });

  it("prefixes a bare api_address and names the context after the cluster id when unnamed", async () => {
    const yaml = await buildClusterKubeconfig(
      { clusterId: "c1", clusterName: "", apiAddress: "1.2.3.4:6443" },
      deps(),
    );
    expect(yaml).toContain("server: https://1.2.3.4:6443");
    expect(yaml).toContain("current-context: c1");
  });

  it("refuses before any call when the cluster has no API endpoint", async () => {
    const d = deps();
    await expect(
      buildClusterKubeconfig({ ...input, apiAddress: null }, d),
    ).rejects.toThrow("The cluster has no API endpoint yet.");
    expect(d.getCertificate).not.toHaveBeenCalled();
  });

  it("propagates a refused certificate read verbatim", async () => {
    const d = deps({
      getCertificate: vi.fn().mockRejectedValue(new Error("Policy doesn't allow certificate:get")),
    });
    await expect(buildClusterKubeconfig(input, d)).rejects.toThrow(
      "Policy doesn't allow certificate:get",
    );
  });

  it("propagates a refused signing call verbatim", async () => {
    const d = deps({
      signCertificate: vi
        .fn()
        .mockRejectedValue(new Error("Policy doesn't allow certificate:create")),
    });
    await expect(buildClusterKubeconfig(input, d)).rejects.toThrow(
      "Policy doesn't allow certificate:create",
    );
  });

  it("fails rather than emitting a kubeconfig with an empty CA", async () => {
    const d = deps({ getCertificate: vi.fn().mockResolvedValue({ cluster_uuid: "c1" }) });
    await expect(buildClusterKubeconfig(input, d)).rejects.toThrow(
      "Magnum returned no CA certificate for this cluster.",
    );
  });

  it("fails rather than emitting a kubeconfig with an empty client certificate", async () => {
    const d = deps({ signCertificate: vi.fn().mockResolvedValue({ csr: "CSR" }) });
    await expect(buildClusterKubeconfig(input, d)).rejects.toThrow(
      "Magnum returned no signed client certificate for this cluster.",
    );
  });
});
