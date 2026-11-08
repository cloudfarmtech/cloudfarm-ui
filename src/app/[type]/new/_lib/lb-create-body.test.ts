/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import { buildLoadBalancerCreateBody, type LbCreateInput } from "./lb-create-body";

const root: LbCreateInput = {
  name: "lb-web",
  vipSubnetId: "subnet-1",
  provider: "amphora",
};

describe("buildLoadBalancerCreateBody — partial trees", () => {
  it("LB-only: no listeners key when no listener supplied", () => {
    const { loadbalancer } = buildLoadBalancerCreateBody(root);
    expect(loadbalancer).toEqual({
      name: "lb-web",
      vip_subnet_id: "subnet-1",
      provider: "amphora",
    });
    expect("listeners" in loadbalancer).toBe(false);
  });

  it("LB + listener: listener present, no default_pool", () => {
    const { loadbalancer } = buildLoadBalancerCreateBody({
      ...root,
      listener: { protocol: "HTTP", protocolPort: 80 },
    });
    expect(loadbalancer.listeners).toHaveLength(1);
    const l = loadbalancer.listeners![0];
    expect(l.protocol).toBe("HTTP");
    expect(l.protocol_port).toBe(80);
    expect("default_pool" in l).toBe(false);
  });

  it("LB + listener + pool: default_pool present with derived protocol, no members", () => {
    const { loadbalancer } = buildLoadBalancerCreateBody({
      ...root,
      listener: { protocol: "TCP", protocolPort: 443, pool: { algorithm: "ROUND_ROBIN" } },
    });
    const pool = loadbalancer.listeners![0].default_pool!;
    expect(pool.protocol).toBe("TCP"); // identity-derived from the listener
    expect(pool.lb_algorithm).toBe("ROUND_ROBIN");
    expect("members" in pool).toBe(false);
    expect("healthmonitor" in pool).toBe(false);
  });

  it("honors an explicit pool protocol (e.g. PROXY-wrapping a TCP listener)", () => {
    const { loadbalancer } = buildLoadBalancerCreateBody({
      ...root,
      listener: {
        protocol: "TCP",
        protocolPort: 443,
        pool: { protocol: "PROXY", algorithm: "ROUND_ROBIN" },
      },
    });
    expect(loadbalancer.listeners![0].default_pool!.protocol).toBe("PROXY");
  });

  it("+ members: only non-empty rows are emitted", () => {
    const { loadbalancer } = buildLoadBalancerCreateBody({
      ...root,
      listener: {
        protocol: "HTTP",
        protocolPort: 80,
        pool: {
          algorithm: "ROUND_ROBIN",
          members: [
            { address: "10.0.0.4", protocolPort: 8080 },
            { address: "", protocolPort: 8080 }, // blank → omitted
          ],
        },
      },
    });
    const members = loadbalancer.listeners![0].default_pool!.members!;
    expect(members).toHaveLength(1);
    expect(members[0]).toEqual({ address: "10.0.0.4", protocol_port: 8080 });
  });

  it("+ health monitor: nested under default_pool", () => {
    const { loadbalancer } = buildLoadBalancerCreateBody({
      ...root,
      listener: {
        protocol: "HTTP",
        protocolPort: 80,
        pool: {
          algorithm: "ROUND_ROBIN",
          members: [{ address: "10.0.0.4", protocolPort: 8080 }],
          healthMonitor: { type: "HTTP", delay: 10, timeout: 5, maxRetries: 3 },
        },
      },
    });
    const hm = loadbalancer.listeners![0].default_pool!.healthmonitor!;
    expect(hm).toMatchObject({ type: "HTTP", delay: 10, timeout: 5, max_retries: 3 });
  });
});

describe("buildLoadBalancerCreateBody — auto-derived listener/pool names", () => {
  // Octavia rejects a fully-populated nested create whose pool is unnamed
  // (400 "Pools must be named when creating a fully populated loadbalancer").
  // Both the listener and pool are auto-named (the detail-page tree
  // renders node names, so unnamed nodes would show blank there too).
  it("derives names from the LB name", () => {
    const { loadbalancer } = buildLoadBalancerCreateBody({
      ...root,
      name: "lb-web",
      listener: { protocol: "HTTP", protocolPort: 80, pool: { algorithm: "ROUND_ROBIN" } },
    });
    expect(loadbalancer.listeners![0].name).toBe("lb-web-listener");
    expect(loadbalancer.listeners![0].default_pool!.name).toBe("lb-web-pool");
  });

  it("falls back to stable non-empty names when the LB has no name", () => {
    const { loadbalancer } = buildLoadBalancerCreateBody({
      provider: "amphora",
      vipSubnetId: "subnet-1",
      name: "   ",
      listener: { protocol: "TCP", protocolPort: 80, pool: { algorithm: "ROUND_ROBIN" } },
    });
    expect(loadbalancer.listeners![0].name).toBe("listener");
    expect(loadbalancer.listeners![0].default_pool!.name).toBe("default-pool");
  });

  it("a listener with no pool is still named", () => {
    const { loadbalancer } = buildLoadBalancerCreateBody({
      ...root,
      name: "lb-api",
      listener: { protocol: "TCP", protocolPort: 443 },
    });
    expect(loadbalancer.listeners![0].name).toBe("lb-api-listener");
  });
});

describe("buildLoadBalancerCreateBody — provider-invalid field omission", () => {
  it("amphora emits weight/backup/monitor + connection_limit + session_persistence", () => {
    const { loadbalancer } = buildLoadBalancerCreateBody({
      ...root,
      provider: "amphora",
      listener: {
        protocol: "HTTP",
        protocolPort: 80,
        connectionLimit: 2000,
        pool: {
          algorithm: "ROUND_ROBIN",
          sessionPersistence: "SOURCE_IP",
          members: [
            { address: "10.0.0.4", protocolPort: 8080, weight: 5, backup: true, monitorPort: 9000 },
          ],
        },
      },
    });
    const l = loadbalancer.listeners![0];
    expect(l.connection_limit).toBe(2000);
    const pool = l.default_pool!;
    expect(pool.session_persistence).toEqual({ type: "SOURCE_IP" });
    expect(pool.members![0]).toMatchObject({ weight: 5, backup: true, monitor_port: 9000 });
  });

  it("OVN strips connection_limit, session_persistence, weight/backup/monitor", () => {
    const { loadbalancer } = buildLoadBalancerCreateBody({
      ...root,
      provider: "ovn",
      listener: {
        protocol: "TCP",
        protocolPort: 80,
        connectionLimit: 2000,
        pool: {
          algorithm: "SOURCE_IP_PORT",
          sessionPersistence: "SOURCE_IP",
          members: [
            { address: "10.0.0.4", protocolPort: 8080, weight: 5, backup: true, monitorPort: 9000 },
          ],
        },
      },
    });
    const l = loadbalancer.listeners![0];
    expect("connection_limit" in l).toBe(false);
    const pool = l.default_pool!;
    expect("session_persistence" in pool).toBe(false);
    const m = pool.members![0];
    expect(m).toEqual({ address: "10.0.0.4", protocol_port: 8080 });
    expect("weight" in m).toBe(false);
    expect("backup" in m).toBe(false);
    expect("monitor_port" in m).toBe(false);
  });

  it("emits detail-parity member fields (name/weight/backup) with exact Octavia keys on amphora", () => {
    const { loadbalancer } = buildLoadBalancerCreateBody({
      ...root,
      provider: "amphora",
      listener: {
        protocol: "TCP",
        protocolPort: 80,
        pool: {
          algorithm: "ROUND_ROBIN",
          members: [{ address: "10.0.0.4", protocolPort: 8080, name: "web-1", weight: 0, backup: true }],
        },
      },
    });
    // weight 0 (drain) is a real value and must survive; backup true; name trimmed.
    expect(loadbalancer.listeners![0].default_pool!.members![0]).toEqual({
      address: "10.0.0.4",
      protocol_port: 8080,
      name: "web-1",
      weight: 0,
      backup: true,
    });
  });

  it("member subnet_id survives on BOTH providers (not amphora-gated)", () => {
    const ovn = buildLoadBalancerCreateBody({
      ...root,
      provider: "ovn",
      listener: {
        protocol: "TCP",
        protocolPort: 80,
        pool: {
          algorithm: "SOURCE_IP_PORT",
          members: [{ address: "10.0.0.4", protocolPort: 8080, subnetId: "subnet-9" }],
        },
      },
    });
    expect(ovn.loadbalancer.listeners![0].default_pool!.members![0].subnet_id).toBe("subnet-9");
  });

  it("HTTP monitor sub-fields only on amphora HTTP-family type", () => {
    const amphora = buildLoadBalancerCreateBody({
      ...root,
      provider: "amphora",
      listener: {
        protocol: "HTTP",
        protocolPort: 80,
        pool: {
          algorithm: "ROUND_ROBIN",
          healthMonitor: {
            type: "HTTP",
            delay: 10,
            timeout: 5,
            maxRetries: 3,
            urlPath: "/healthz",
            expectedCodes: "200",
          },
        },
      },
    });
    expect(amphora.loadbalancer.listeners![0].default_pool!.healthmonitor).toMatchObject({
      url_path: "/healthz",
      expected_codes: "200",
    });

    const tcp = buildLoadBalancerCreateBody({
      ...root,
      provider: "amphora",
      listener: {
        protocol: "TCP",
        protocolPort: 80,
        pool: {
          algorithm: "ROUND_ROBIN",
          healthMonitor: {
            type: "TCP",
            delay: 10,
            timeout: 5,
            maxRetries: 3,
            urlPath: "/healthz", // must be dropped for a non-HTTP monitor
          },
        },
      },
    });
    expect("url_path" in tcp.loadbalancer.listeners![0].default_pool!.healthmonitor!).toBe(false);
  });
});

describe("buildLoadBalancerCreateBody — VIP source one-of", () => {
  it("prefers subnet, then network, then port", () => {
    expect(
      buildLoadBalancerCreateBody({ provider: "amphora", vipNetworkId: "net-1" }).loadbalancer,
    ).toMatchObject({ vip_network_id: "net-1" });
    expect(
      buildLoadBalancerCreateBody({ provider: "amphora", vipPortId: "port-1" }).loadbalancer,
    ).toMatchObject({ vip_port_id: "port-1" });
    const both = buildLoadBalancerCreateBody({
      provider: "amphora",
      vipSubnetId: "subnet-1",
      vipNetworkId: "net-1",
    }).loadbalancer;
    expect(both.vip_subnet_id).toBe("subnet-1");
    expect("vip_network_id" in both).toBe(false);
  });

  it("omits an empty name rather than sending a blank string", () => {
    const { loadbalancer } = buildLoadBalancerCreateBody({
      provider: "amphora",
      vipSubnetId: "subnet-1",
      name: "   ",
    });
    expect("name" in loadbalancer).toBe(false);
  });
});

describe("buildLoadBalancerCreateBody — tags, admin state, explicit names", () => {
  it("emits trimmed non-empty tags, dropping blanks", () => {
    const { loadbalancer } = buildLoadBalancerCreateBody({
      ...root,
      tags: [" production ", "", "eu-web", "   "],
    });
    expect(loadbalancer.tags).toEqual(["production", "eu-web"]);
  });

  it("omits tags entirely when none are present", () => {
    const { loadbalancer } = buildLoadBalancerCreateBody({ ...root, tags: ["", "  "] });
    expect("tags" in loadbalancer).toBe(false);
  });

  it("sends admin_state_up ONLY when turned OFF (default up is omitted)", () => {
    expect("admin_state_up" in buildLoadBalancerCreateBody(root).loadbalancer).toBe(false);
    expect(
      "admin_state_up" in buildLoadBalancerCreateBody({ ...root, adminStateUp: true }).loadbalancer,
    ).toBe(false);
    expect(
      buildLoadBalancerCreateBody({ ...root, adminStateUp: false }).loadbalancer.admin_state_up,
    ).toBe(false);
  });

  it("prefers user-supplied listener/pool names over the derived fallback", () => {
    const { loadbalancer } = buildLoadBalancerCreateBody({
      ...root,
      name: "lb-web",
      listener: {
        name: "public-https",
        protocol: "HTTP",
        protocolPort: 80,
        pool: { name: "backend-pool", algorithm: "ROUND_ROBIN" },
      },
    });
    expect(loadbalancer.listeners![0].name).toBe("public-https");
    expect(loadbalancer.listeners![0].default_pool!.name).toBe("backend-pool");
  });

  it("falls back to the derived name when an explicit name is blank", () => {
    const { loadbalancer } = buildLoadBalancerCreateBody({
      ...root,
      name: "lb-web",
      listener: {
        name: "   ",
        protocol: "HTTP",
        protocolPort: 80,
        pool: { name: "", algorithm: "ROUND_ROBIN" },
      },
    });
    expect(loadbalancer.listeners![0].name).toBe("lb-web-listener");
    expect(loadbalancer.listeners![0].default_pool!.name).toBe("lb-web-pool");
  });
});

describe("TLS on the nested create body", () => {
  const base = {
    provider: "amphora" as const,
    name: "web",
    vipSubnetId: "sub-1",
    listener: {
      protocol: "TERMINATED_HTTPS" as const,
      protocolPort: 443,
    },
  };

  it("carries the default certificate and the TLS policy", () => {
    const { loadbalancer } = buildLoadBalancerCreateBody({
      ...base,
      listener: {
        ...base.listener,
        tls: {
          defaultCertificateRef: "https://barbican/v1/secrets/aaa",
          tlsVersions: ["TLSv1.2", "TLSv1.3"],
          alpnProtocols: ["h2", "http/1.1"],
        },
      },
    });
    const l = loadbalancer.listeners![0];
    expect(l.default_tls_container_ref).toBe("https://barbican/v1/secrets/aaa");
    expect(l.tls_versions).toEqual(["TLSv1.2", "TLSv1.3"]);
    expect(l.alpn_protocols).toEqual(["h2", "http/1.1"]);
  });

  it("omits every TLS field the operator left blank", () => {
    const { loadbalancer } = buildLoadBalancerCreateBody({
      ...base,
      listener: {
        ...base.listener,
        tls: { defaultCertificateRef: "https://barbican/v1/secrets/aaa" },
      },
    });
    const l = loadbalancer.listeners![0];
    expect(l).not.toHaveProperty("sni_container_refs");
    expect(l).not.toHaveProperty("client_ca_tls_container_ref");
    expect(l).not.toHaveProperty("client_crl_container_ref");
    // NONE is Octavia's own default — sending it would be noise.
    expect(l).not.toHaveProperty("client_authentication");
    expect(l).not.toHaveProperty("tls_ciphers");
    expect(l).not.toHaveProperty("tls_versions");
    expect(l).not.toHaveProperty("alpn_protocols");
  });

  it("strips every TLS field on an OVN listener", () => {
    // Every one of the seven optional fields is filled, plus the
    // certificate, so this can only pass by the amphora gate actually
    // stripping all eight wire fields — not by omission in a sparse input.
    const { loadbalancer } = buildLoadBalancerCreateBody({
      ...base,
      provider: "ovn",
      listener: {
        protocol: "TCP",
        protocolPort: 443,
        tls: {
          defaultCertificateRef: "https://barbican/v1/secrets/aaa",
          sniCertificateRefs: ["https://barbican/v1/secrets/sni-1"],
          clientAuthentication: "MANDATORY",
          clientCaRef: "https://barbican/v1/secrets/ca",
          crlRef: "https://barbican/v1/secrets/crl",
          tlsCiphers: "TLS_AES_128_GCM_SHA256",
          tlsVersions: ["TLSv1.2", "TLSv1.3"],
          alpnProtocols: ["h2", "http/1.1"],
        },
      },
    });
    const l = loadbalancer.listeners![0];
    expect(l).not.toHaveProperty("default_tls_container_ref");
    expect(l).not.toHaveProperty("sni_container_refs");
    expect(l).not.toHaveProperty("client_ca_tls_container_ref");
    expect(l).not.toHaveProperty("client_crl_container_ref");
    expect(l).not.toHaveProperty("client_authentication");
    expect(l).not.toHaveProperty("tls_ciphers");
    expect(l).not.toHaveProperty("tls_versions");
    expect(l).not.toHaveProperty("alpn_protocols");
  });

  it("strips every TLS field on an OVN pool", () => {
    // Same standard: every pool TLS field is filled so the omission below
    // can only be the amphora gate at work, not an accident of a sparse input.
    const { loadbalancer } = buildLoadBalancerCreateBody({
      ...base,
      provider: "ovn",
      listener: {
        protocol: "TCP",
        protocolPort: 443,
        pool: {
          algorithm: "ROUND_ROBIN",
          tls: {
            enabled: true,
            certificateRef: "https://barbican/v1/secrets/pool-cert",
            caRef: "https://barbican/v1/secrets/pool-ca",
            crlRef: "https://barbican/v1/secrets/pool-crl",
            tlsCiphers: "TLS_AES_128_GCM_SHA256",
            tlsVersions: ["TLSv1.2", "TLSv1.3"],
            alpnProtocols: ["h2", "http/1.1"],
          },
        },
      },
    });
    const pool = loadbalancer.listeners![0].default_pool!;
    expect(pool).not.toHaveProperty("tls_enabled");
    expect(pool).not.toHaveProperty("tls_container_ref");
    expect(pool).not.toHaveProperty("ca_tls_container_ref");
    expect(pool).not.toHaveProperty("crl_container_ref");
    expect(pool).not.toHaveProperty("tls_ciphers");
    expect(pool).not.toHaveProperty("tls_versions");
    expect(pool).not.toHaveProperty("alpn_protocols");
  });

  it("emits tls_enabled on the pool only when re-encryption is on", () => {
    const on = buildLoadBalancerCreateBody({
      ...base,
      listener: {
        ...base.listener,
        tls: { defaultCertificateRef: "https://barbican/v1/secrets/aaa" },
        pool: {
          algorithm: "ROUND_ROBIN",
          tls: { enabled: true, caRef: "https://barbican/v1/secrets/ccc" },
        },
      },
    });
    expect(on.loadbalancer.listeners![0].default_pool!.tls_enabled).toBe(true);
    expect(on.loadbalancer.listeners![0].default_pool!.ca_tls_container_ref).toBe(
      "https://barbican/v1/secrets/ccc",
    );

    const off = buildLoadBalancerCreateBody({
      ...base,
      listener: {
        ...base.listener,
        tls: { defaultCertificateRef: "https://barbican/v1/secrets/aaa" },
        pool: { algorithm: "ROUND_ROBIN", tls: { enabled: false, caRef: "x" } },
      },
    });
    expect(off.loadbalancer.listeners![0].default_pool).not.toHaveProperty("tls_enabled");
    expect(off.loadbalancer.listeners![0].default_pool).not.toHaveProperty("ca_tls_container_ref");
  });
});
