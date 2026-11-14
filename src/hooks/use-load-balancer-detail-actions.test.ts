/**
 * use-load-balancer-detail-actions.test.ts — the TLS half of the listener and
 * pool mutations.
 *
 * `listenerTlsPatch`/`poolTlsPatch` are pure mappers: CREATE and UPDATE read
 * the same `ListenerValues["tls"]`/`PoolValues["tls"]` shape but must treat a
 * blank field oppositely (omit vs. clear-to-null/[]). The pure-function tests
 * below prove the mapper itself; the mutation tests prove which one each of
 * `addListenerMut`/`editListenerMut`/`addPoolMut`/`editPoolMut` actually
 * applies — the mapper alone cannot show that wiring is right.
 */

import * as React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/openstack/octavia", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openstack/octavia")>();
  return {
    ...actual,
    createListener: vi.fn(() => Promise.resolve({ listener: { id: "l-9" } })),
    updateListener: vi.fn(() => Promise.resolve({ listener: { id: "l-1" } })),
    createPool: vi.fn(() => Promise.resolve({ pool: { id: "p-9" } })),
    updatePool: vi.fn(() => Promise.resolve({ pool: { id: "p-1" } })),
    createMember: vi.fn(() => Promise.resolve({ member: { id: "m-9" } })),
    updateMember: vi.fn(() => Promise.resolve({ member: { id: "m-1" } })),
    deleteMember: vi.fn(() => Promise.resolve()),
  };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

import * as octavia from "@/lib/openstack/octavia";
import { useOperationsStore } from "@/lib/notifications";
import { qk } from "@/lib/query-keys";
import {
  listenerTlsPatch,
  poolTlsPatch,
  useLoadBalancerDetailActions,
  type ListenerValues,
  type PoolValues,
} from "./use-load-balancer-detail-actions";
import type { LoadBalancerDetailView } from "@/app/[type]/[id]/_components/load-balancers-detail-view";

/* ===========================================================================
 * listenerTlsPatch / poolTlsPatch — pure mappers.
 * ========================================================================= */

describe("listenerTlsPatch", () => {
  it("sends every filled field", () => {
    expect(
      listenerTlsPatch({
        defaultCertificateRef: "https://b/v1/secrets/aaa",
        sniCertificateRefs: ["https://b/v1/secrets/bbb"],
        clientAuthentication: "OPTIONAL",
        clientCaRef: "https://b/v1/secrets/ccc",
        crlRef: "",
        tlsCiphers: "ECDHE-RSA-AES128-GCM-SHA256",
        tlsVersions: ["TLSv1.3"],
        alpnProtocols: ["h2"],
      }),
    ).toEqual({
      default_tls_container_ref: "https://b/v1/secrets/aaa",
      sni_container_refs: ["https://b/v1/secrets/bbb"],
      client_authentication: "OPTIONAL",
      client_ca_tls_container_ref: "https://b/v1/secrets/ccc",
      client_crl_container_ref: null,
      tls_ciphers: "ECDHE-RSA-AES128-GCM-SHA256",
      tls_versions: ["TLSv1.3"],
      alpn_protocols: ["h2"],
    });
  });

  it("clears an emptied ref rather than leaving the old one in place", () => {
    const patch = listenerTlsPatch({
      defaultCertificateRef: "",
      sniCertificateRefs: [],
      clientAuthentication: "NONE",
      clientCaRef: "",
      crlRef: "",
      tlsCiphers: "",
      tlsVersions: ["TLSv1.2"],
      alpnProtocols: [],
    });
    expect(patch.default_tls_container_ref).toBeNull();
    expect(patch.sni_container_refs).toEqual([]);
    expect(patch.client_ca_tls_container_ref).toBeNull();
    expect(patch.tls_ciphers).toBeNull();
  });

  it("is empty when the listener has no TLS at all", () => {
    expect(listenerTlsPatch(null)).toEqual({});
  });
});

describe("poolTlsPatch", () => {
  it("turns re-encryption off and clears its refs together", () => {
    expect(
      poolTlsPatch({
        enabled: false,
        certificateRef: "https://b/v1/secrets/aaa",
        caRef: "",
        crlRef: "",
        tlsCiphers: "",
        tlsVersions: [],
        alpnProtocols: [],
      }),
    ).toEqual({
      tls_enabled: false,
      tls_container_ref: null,
      ca_tls_container_ref: null,
      crl_container_ref: null,
    });
  });

  it("sends every field for a populated re-encryption config", () => {
    expect(
      poolTlsPatch({
        enabled: true,
        certificateRef: "https://b/v1/secrets/ddd",
        caRef: "https://b/v1/secrets/eee",
        crlRef: "https://b/v1/secrets/fff",
        tlsCiphers: "ECDHE-RSA-AES128-GCM-SHA256",
        tlsVersions: ["TLSv1.3"],
        alpnProtocols: ["h2"],
      }),
    ).toEqual({
      tls_enabled: true,
      tls_container_ref: "https://b/v1/secrets/ddd",
      ca_tls_container_ref: "https://b/v1/secrets/eee",
      crl_container_ref: "https://b/v1/secrets/fff",
      tls_ciphers: "ECDHE-RSA-AES128-GCM-SHA256",
      tls_versions: ["TLSv1.3"],
      alpn_protocols: ["h2"],
    });
  });

  it("is empty when the pool has no TLS at all", () => {
    expect(poolTlsPatch(null)).toEqual({});
  });
});

/* ===========================================================================
 * The create/update wiring — which patch each mutation actually sends.
 * ========================================================================= */

const view = { id: "lb-1", name: "web-lb" } as LoadBalancerDetailView;

function wrapper({ children }: { children: React.ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return React.createElement(QueryClientProvider, { client }, children);
}

/** The most recent operation in the store — used only to wait past pending. */
function liveOp() {
  const ops = useOperationsStore.getState().operations;
  return ops[ops.length - 1];
}

async function run(fire: (a: ReturnType<typeof useLoadBalancerDetailActions>) => void) {
  const { result } = renderHook(() => useLoadBalancerDetailActions(view), { wrapper });
  await act(async () => {
    fire(result.current);
  });
  await waitFor(() => expect(liveOp()?.status).not.toBe("pending"));
}

beforeEach(() => {
  vi.clearAllMocks();
  useOperationsStore.getState().clear();
});

/** A listener TLS form with every string field blank, but a non-empty
 *  tlsVersions list — distinguishes "blank scalar" from "blank list" handling
 *  on both sides of the create/update line. */
const blankListenerTls: NonNullable<ListenerValues["tls"]> = {
  defaultCertificateRef: "",
  sniCertificateRefs: [],
  clientAuthentication: "NONE",
  clientCaRef: "",
  crlRef: "",
  tlsCiphers: "",
  tlsVersions: ["TLSv1.2"],
  alpnProtocols: [],
};

const listenerValues: ListenerValues = {
  name: "https-listener",
  protocol: "TERMINATED_HTTPS",
  port: 443,
  connectionLimit: null,
  allowedCidrs: [],
  timeoutClientData: null,
  timeoutTcpInspect: null,
  timeoutMemberConnect: null,
  timeoutMemberData: null,
  adminStateUp: true,
  tls: blankListenerTls,
};

describe("addListenerMut — create omits blanks, never sends null/[]", () => {
  it("drops every blank TLS field from the create payload", async () => {
    await run((a) => a.addListener(listenerValues));
    const payload = vi.mocked(octavia.createListener).mock.calls[0][0];
    expect(payload).not.toHaveProperty("default_tls_container_ref");
    expect(payload).not.toHaveProperty("client_ca_tls_container_ref");
    expect(payload).not.toHaveProperty("client_crl_container_ref");
    expect(payload).not.toHaveProperty("tls_ciphers");
    // An empty sni_container_refs/alpn_protocols is also omitted — Octavia
    // 400s on an explicit empty tls_versions, and create has nothing to clear.
    expect(payload).not.toHaveProperty("sni_container_refs");
    expect(payload).not.toHaveProperty("alpn_protocols");
    // The one non-blank field is still carried through.
    expect(payload.tls_versions).toEqual(["TLSv1.2"]);
    expect(payload.client_authentication).toBe("NONE");
  });

  it("omits the whole TLS block when the listener form carries none", async () => {
    await run((a) => a.addListener({ ...listenerValues, tls: null }));
    const payload = vi.mocked(octavia.createListener).mock.calls[0][0];
    expect(payload).not.toHaveProperty("default_tls_container_ref");
    expect(payload).not.toHaveProperty("tls_versions");
  });
});

describe("editListenerMut — update clears blanks to null/[], never omits", () => {
  it("sends every blank TLS field as null or [] so it actually clears", async () => {
    await run((a) => a.editListener({ id: "l-1", name: "https-listener" }, listenerValues));
    const patch = vi.mocked(octavia.updateListener).mock.calls[0][1];
    expect(patch.default_tls_container_ref).toBeNull();
    expect(patch.client_ca_tls_container_ref).toBeNull();
    expect(patch.client_crl_container_ref).toBeNull();
    expect(patch.tls_ciphers).toBeNull();
    expect(patch.sni_container_refs).toEqual([]);
    expect(patch.alpn_protocols).toEqual([]);
    expect(patch.tls_versions).toEqual(["TLSv1.2"]);
  });
});

const poolValues: PoolValues = {
  name: "backend-pool",
  protocol: "HTTPS",
  algorithm: "ROUND_ROBIN",
  sessionPersistence: null,
  cookieName: "",
  adminStateUp: true,
  tls: {
    enabled: false,
    certificateRef: "https://b/v1/secrets/aaa",
    caRef: "",
    crlRef: "",
    tlsCiphers: "",
    tlsVersions: [],
    alpnProtocols: [],
  },
};

describe("addPoolMut — create omits the cleared refs, keeps the flag", () => {
  it("sends tls_enabled: false but drops the null refs it always pairs with", async () => {
    await run((a) => a.addPool({ id: "l-1", name: "https-listener" }, poolValues));
    const payload = vi.mocked(octavia.createPool).mock.calls[0][0];
    expect(payload.tls_enabled).toBe(false);
    expect(payload).not.toHaveProperty("tls_container_ref");
    expect(payload).not.toHaveProperty("ca_tls_container_ref");
    expect(payload).not.toHaveProperty("crl_container_ref");
  });
});

/* Octavia refuses a second default pool: `POST /pools` carrying `listener_id`
   for a listener that already has one answers 409 "This listener already has a
   default pool". Sending it unconditionally would let Add pool succeed only on
   a listener with no pool, and leave REDIRECT_TO_POOL with no target to
   redirect to. */
describe("addPoolMut — claims the listener's default slot only when it is free", () => {
  it("sends listener_id when the listener has no default pool", async () => {
    await run((a) => a.addPool({ id: "l-1", name: "https-listener", defaultPoolId: null }, poolValues));
    const payload = vi.mocked(octavia.createPool).mock.calls[0][0];
    expect(payload.listener_id).toBe("l-1");
    expect(payload.loadbalancer_id).toBe("lb-1");
  });

  it("omits listener_id when the slot is taken, creating a pool an L7 policy can target", async () => {
    await run((a) => a.addPool({ id: "l-1", name: "https-listener", defaultPoolId: "pool-existing" }, poolValues));
    const payload = vi.mocked(octavia.createPool).mock.calls[0][0];
    expect(payload).not.toHaveProperty("listener_id");
    expect(payload.loadbalancer_id).toBe("lb-1");
  });
});

describe("editPoolMut — update clears the refs in the same call that disables TLS", () => {
  it("sends tls_enabled: false AND the refs as null, not omitted", async () => {
    await run((a) => a.editPool({ id: "p-1", name: "backend-pool" }, poolValues));
    const patch = vi.mocked(octavia.updatePool).mock.calls[0][1];
    expect(patch.tls_enabled).toBe(false);
    expect(patch.tls_container_ref).toBeNull();
    expect(patch.ca_tls_container_ref).toBeNull();
    expect(patch.crl_container_ref).toBeNull();
  });
});

const enabledPoolValues: PoolValues = {
  ...poolValues,
  tls: {
    enabled: true,
    certificateRef: "https://b/v1/secrets/ddd",
    caRef: "https://b/v1/secrets/eee",
    crlRef: "https://b/v1/secrets/fff",
    tlsCiphers: "ECDHE-RSA-AES128-GCM-SHA256",
    tlsVersions: ["TLSv1.3"],
    alpnProtocols: ["h2"],
  },
};

describe("editPoolMut — update carries a populated re-encryption config through", () => {
  it("sends tls_enabled: true and every ref mapped to its Octavia field", async () => {
    await run((a) => a.editPool({ id: "p-1", name: "backend-pool" }, enabledPoolValues));
    const patch = vi.mocked(octavia.updatePool).mock.calls[0][1];
    expect(patch.tls_enabled).toBe(true);
    expect(patch.tls_container_ref).toBe("https://b/v1/secrets/ddd");
    expect(patch.ca_tls_container_ref).toBe("https://b/v1/secrets/eee");
    expect(patch.crl_container_ref).toBe("https://b/v1/secrets/fff");
    expect(patch.tls_ciphers).toBe("ECDHE-RSA-AES128-GCM-SHA256");
    expect(patch.tls_versions).toEqual(["TLSv1.3"]);
    expect(patch.alpn_protocols).toEqual(["h2"]);
  });
});

/* The Edit pool dialog leaves `Algorithm` editable — unlike `Protocol`, which
   it disables — because Octavia's PoolPUT schema accepts `lb_algorithm` and
   rejects `protocol`. (A PUT against a nonexistent id separates the two: the
   algorithm reaches the object lookup, "Pool … not found"; the protocol is
   refused earlier, "Unknown attribute for argument pool_.pool: protocol".)
   The update must send the field, or the operator's choice never leaves the
   browser and the screen reports success for a change it never requested. */
describe("editPoolMut — the algorithm the operator picked actually leaves the browser", () => {
  it("sends the newly chosen lb_algorithm", async () => {
    await run((a) =>
      a.editPool({ id: "p-1", name: "backend-pool" }, { ...poolValues, algorithm: "SOURCE_IP" }),
    );
    const patch = vi.mocked(octavia.updatePool).mock.calls[0][1];
    expect(patch.lb_algorithm).toBe("SOURCE_IP");
  });

  it("sends the unchanged algorithm too, so editing another field never rewrites it", async () => {
    await run((a) => a.editPool({ id: "p-1", name: "backend-pool" }, poolValues));
    const patch = vi.mocked(octavia.updatePool).mock.calls[0][1];
    expect(patch.lb_algorithm).toBe("ROUND_ROBIN");
  });
});

/* ===========================================================================
 * Invalidation — only the member mutations refresh the member sources.
 * ========================================================================= */

describe("member sources invalidation", () => {
  const memberValues = {
    name: "web-01",
    address: "10.0.0.5",
    port: 80,
    weight: 1,
    backup: false,
    adminStateUp: true,
  };

  /** Fire one mutation and return every key it invalidated. */
  async function invalidatedBy(
    fire: (a: ReturnType<typeof useLoadBalancerDetailActions>) => void,
  ): Promise<unknown[]> {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spy = vi.spyOn(client, "invalidateQueries");
    const ownWrapper = ({ children }: { children: React.ReactNode }) =>
      React.createElement(QueryClientProvider, { client }, children);
    const { result } = renderHook(() => useLoadBalancerDetailActions(view), {
      wrapper: ownWrapper,
    });
    await act(async () => {
      fire(result.current);
    });
    await waitFor(() => expect(liveOp()?.status).not.toBe("pending"));
    await waitFor(() => expect(spy).toHaveBeenCalled());
    return spy.mock.calls.map((c) => c[0]?.queryKey);
  }

  it.each([
    ["add", (a: ReturnType<typeof useLoadBalancerDetailActions>) =>
      void a.addMember({ id: "p-1", name: "pool" }, memberValues)],
    ["edit", (a: ReturnType<typeof useLoadBalancerDetailActions>) =>
      void a.editMember({ id: "p-1" }, { id: "m-1", name: "web-01" }, memberValues)],
    ["delete", (a: ReturnType<typeof useLoadBalancerDetailActions>) =>
      a.deleteMember({ id: "p-1" }, { id: "m-1", name: "web-01" })],
  ])("a member %s invalidates the member sources with the detail tree", async (_label, fire) => {
    const keys = await invalidatedBy(fire);
    expect(keys).toContainEqual(qk.lbMemberSources.all);
    expect(keys).toContainEqual(qk.loadBalancerDetail.all);
  });

  it("a listener mutation leaves the member sources alone", async () => {
    const keys = await invalidatedBy((a) => void a.addListener({ ...listenerValues, tls: null }));
    expect(keys).toContainEqual(qk.loadBalancerDetail.all);
    expect(keys).not.toContainEqual(qk.lbMemberSources.all);
  });
});
