"use client";

/**
 * LoadBalancersCreateClient.tsx — Load Balancer (Octavia) create screen.
 *
 * A COMPOSABLE full-page create on the shared `CreateShell` (accordion sections
 * + sticky vertical Stepper rail + sticky footer). Six sections — Load balancer ·
 * Listener · Pool · Members · Health monitor · Summary — assemble a SINGLE nested
 * `POST /v2/lbaas/loadbalancers` (see lb-create-body.ts).
 *
 * PROVIDER-SHAPED: the Amphora/OVN choice on the LB section is the
 * master switch reshaping every downstream node (OVN reduces each to its minimal
 * set). Listener/Pool/Health-monitor are each opt-in ("Add …" vs "Skip for
 * now"), with dependency gating: a pool needs a listener, members + a health
 * monitor need a pool. The three hard Octavia cross-node constraints
 * (listener→pool protocol, provider→algorithm, pool-protocol→monitor-type) live
 * in lb-create-options.ts; requiredness/format guards in lb-create-validate.ts,
 * which returns per-FIELD messages — each one goes through `FormField`'s
 * `error` prop (never a hand-rolled `aria-invalid`, which suppresses it) and is
 * the SAME string CreateShell shows as the CTA reason.
 * This file is the thin renderer.
 *
 * On submit: fire a detached tracked op and navigate to /load-balancers
 * (useLoadBalancerCreateLauncher). Octavia faults surface verbatim on the toast.
 */

import { useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { TagList } from "@/components/ui/tag";
import { TagField } from "@/components/ui/tag-field";
import { Select } from "@/components/ui/select";
import { SelectableCard } from "@/components/ui/selectable-card";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { LbGlyph, Glyph, PlusIcon, LoadBalancerIcon } from "@/components/icons";
import { CreateShell, type CreateSection } from "@/components/patterns/CreateShell";
import { CreateFootprint, countMetric } from "@/components/patterns/CreateFootprint";
import { FormField } from "@/components/patterns/FormField";
import { CertificatePicker, certificateOptionLabel } from "@/components/patterns/CertificatePicker";
import {
  SniCertificateList,
  TlsVersionField,
  AlpnField,
  useListenerCertificateImport,
  usePoolCertificateImport,
} from "@/components/patterns/TlsCertificateFields";
import { useCreateScrollSpy } from "@/hooks/use-create-scroll-spy";
import { useCertificates } from "@/hooks/use-certificates";
import { ImportCertificateDialog } from "@/app/[type]/_components/ImportCertificateDialog";

import styles from "./servers-create.module.css";
import lb from "./load-balancers-create.module.css";

import type {
  LbProvider,
  CreateListenerProtocol,
  CreatePoolProtocol,
  LbAlgorithm,
  CreateHealthMonitorType,
  ClientAuthentication,
  TlsVersion,
} from "@/lib/openstack/octavia";
import { TLS_VERSION_DEFAULT, ALPN_PROTOCOL_VALUES } from "@/lib/openstack/octavia";
import {
  listenerProtocolOptions,
  poolProtocolOptions,
  algorithmOptions,
  defaultAlgorithm,
  monitorTypeOptions,
  defaultMonitorType,
  isHttpFamilyMonitor,
  sessionPersistenceOptions,
  fieldVisibility,
  humanizeAlgorithm,
  humanizePersistence,
  humanizeListenerProtocol,
  defaultListenerPort,
} from "@/app/[type]/new/_lib/lb-create-options";
import { validateLbCreate, isValidIpAddress } from "@/app/[type]/new/_lib/lb-create-validate";
import { listenerTerminatesTls, tlsOffloadAvailable } from "@/app/[type]/new/_lib/lb-tls-rules";
import { providerLabel } from "@/app/[type]/[id]/_components/load-balancers-detail-cells";
import type { LbCreateInput } from "@/app/[type]/new/_lib/lb-create-body";
import {
  useLbVipNetworkPicker,
  useLbPortPicker,
  useLbProviderPicker,
  useLbFlavorPicker,
  useLbAvailabilityZonePicker,
} from "@/hooks/use-load-balancer-pickers";
import { useLoadBalancerCreateLauncher } from "@/hooks/use-create-load-balancer";
import {
  GROUP_ORDER,
  type GroupId,
  type IncludeState,
  PROVIDER_COPY,
  AZ_AUTO,
  FLAVOR_DEFAULT,
  PERSIST_NONE,
  type MemberRow,
  newMemberRow,
  hmTypeLabel,
  tlsModeLabel,
  clientAuthLabel,
} from "./_lib/lb-create-model";
import { InfoNote, SkipNote, IncludeToggle, ReviewRow } from "./lb-create-fields";

/**
 * Octavia refuses to leave a terminating listener with no certificate at all,
 * so this is the reason stated on whichever remove/clear control that refusal
 * holds closed. Mirrors `ListenerDialogBody`'s own copy of the same string.
 */
const LISTENER_LAST_CERTIFICATE_REASON =
  "A terminating listener keeps at least one certificate. Point this at another one, or add an SNI certificate first.";

export function LoadBalancersCreateClient() {
  const descId = useId();
  // Field ids — generated once per field-usage site with `useId()`, so each
  // label, hint and error is wired to its control at the call site.
  const vipAddressFieldId = useId();
  const nameFieldId = useId();
  const azFieldId = useId();
  const flavorFieldId = useId();
  const listenerNameFieldId = useId();
  const listenerPortFieldId = useId();
  const connLimitFieldId = useId();
  const tClientFieldId = useId();
  const tInspectFieldId = useId();
  const tConnectFieldId = useId();
  const tDataFieldId = useId();
  const allowedCidrsFieldId = useId();
  const tlsCertFieldId = useId();
  const tlsClientCaFieldId = useId();
  const tlsCrlFieldId = useId();
  const tlsCiphersFieldId = useId();
  const poolNameFieldId = useId();
  const cookieNameFieldId = useId();
  const poolTlsCertFieldId = useId();
  const poolTlsCaFieldId = useId();
  const poolTlsCrlFieldId = useId();
  const poolTlsCiphersFieldId = useId();
  const hmDelayFieldId = useId();
  const hmTimeoutFieldId = useId();
  const hmRetriesFieldId = useId();
  const hmRetriesDownFieldId = useId();
  const hmCodesFieldId = useId();
  const hmUrlFieldId = useId();
  const hmDomainFieldId = useId();
  const [open, setOpen] = useState<Record<string, boolean>>({
    lb: true,
    listener: true,
    pool: true,
    member: true,
    hm: true,
    summary: true,
  });
  const [advOpen, setAdvOpen] = useState(false);
  // TLS folds like Advanced, but OPENS BY DEFAULT — unlike Advanced, which
  // holds nothing an operator must supply, this section carries the
  // certificate a TERMINATED_HTTPS listener cannot be created without. A
  // required field that starts hidden is a form that fails on submit and
  // points at something the operator cannot see. It is also only ever
  // rendered for a listener that terminates TLS, so when it is present its
  // contents are always relevant.
  const [tlsOpen, setTlsOpen] = useState(true);
  // Global EMPTINESS reveal: "… is required" / "Select a …" waits for the first
  // blocked submit, so a pristine form shows nothing. Every other rule —
  // format, range, whole-number, character — marks its field the moment it is
  // typed, because a refused input must never leave a live CTA to swallow the
  // click (docs/UI-CONVENTIONS.md, "Field validation"). The split lives in
  // `validateLbCreate`, which takes this flag.
  const [touched, setTouched] = useState(false);

  // ── lookups ───────────────────────────────────────────────────────────────
  const vipNetworkPicker = useLbVipNetworkPicker();
  const portPicker = useLbPortPicker();
  const providerPicker = useLbProviderPicker();
  const flavorPicker = useLbFlavorPicker();
  const azPicker = useLbAvailabilityZonePicker();
  const launchCreate = useLoadBalancerCreateLauncher();
  // Resolves the chosen certificate's COMMON NAME for the summary — a
  // `secret_ref` is an opaque Barbican URL and must never be the thing an
  // operator reads back before submitting.
  const serverCertificates = useCertificates("server");

  const providerNames: LbProvider[] = useMemo(
    () => (providerPicker.names.length > 0 ? providerPicker.names : ["amphora"]),
    [providerPicker.names],
  );

  // ── LB state ──────────────────────────────────────────────────────────────
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [adminUp, setAdminUp] = useState(true);
  const [provider, setProvider] = useState<LbProvider>("amphora");
  const [vipType, setVipType] = useState<"network" | "port">("network");
  const [networkId, setNetworkId] = useState("");
  const [subnetId, setSubnetId] = useState("");
  const [portId, setPortId] = useState("");
  const [vipAddress, setVipAddress] = useState("");
  const [flavorName, setFlavorName] = useState(FLAVOR_DEFAULT);
  const [az, setAz] = useState(AZ_AUTO);

  // ── listener state ────────────────────────────────────────────────────────
  const [listenerOn, setListenerOn] = useState<IncludeState>("add");
  const [listenerName, setListenerName] = useState("");
  const [protocol, setProtocol] = useState<CreateListenerProtocol>("HTTP");
  const [port, setPort] = useState("80");
  const [connLimit, setConnLimit] = useState("");
  const [tClient, setTClient] = useState("50000");
  const [tConnect, setTConnect] = useState("5000");
  const [tData, setTData] = useState("50000");
  const [tInspect, setTInspect] = useState("0");
  const [allowedCidrs, setAllowedCidrs] = useState("");
  const [xff, setXff] = useState(false);
  const [xfPort, setXfPort] = useState(false);
  const [xfProto, setXfProto] = useState(false);

  // ── listener TLS state (mirrors ListenerDialogBody) ──────────────────────
  const [certRef, setCertRef] = useState("");
  const [sniRefs, setSniRefs] = useState<string[]>([]);
  const [clientAuth, setClientAuth] = useState<ClientAuthentication>("NONE");
  const [clientCaRef, setClientCaRef] = useState("");
  const [crlRef, setCrlRef] = useState("");
  const [tlsCiphers, setTlsCiphers] = useState("");
  const [tlsVersions, setTlsVersions] = useState<TlsVersion[]>([...TLS_VERSION_DEFAULT]);
  const [alpn, setAlpn] = useState<string[]>([...ALPN_PROTOCOL_VALUES]);
  // Target state, dialog role and ref routing live in the shared hook — see
  // `useListenerCertificateImport`.
  const {
    open: openListenerImport,
    close: closeListenerImport,
    dialogProps: listenerImportDialogProps,
  } = useListenerCertificateImport({
    onDefault: setCertRef,
    onSni: (secretRef) => setSniRefs((refs) => [...refs, secretRef]),
    onClientCa: setClientCaRef,
    onCrl: setCrlRef,
  });

  // ── pool state ────────────────────────────────────────────────────────────
  const [poolOn, setPoolOn] = useState<IncludeState>("add");
  const [poolName, setPoolName] = useState("");
  const [poolProtocol, setPoolProtocol] = useState<CreatePoolProtocol>("HTTP");
  const [algorithm, setAlgorithm] = useState<LbAlgorithm>("ROUND_ROBIN");
  const [persistence, setPersistence] = useState(PERSIST_NONE);
  const [cookieName, setCookieName] = useState("");

  // ── pool TLS state (mirrors PoolDialogBody) ──────────────────────────────
  const [poolTlsEnabled, setPoolTlsEnabled] = useState(false);
  const [poolTlsCertRef, setPoolTlsCertRef] = useState("");
  const [poolTlsCaRef, setPoolTlsCaRef] = useState("");
  const [poolTlsCrlRef, setPoolTlsCrlRef] = useState("");
  const [poolTlsCiphers, setPoolTlsCiphers] = useState("");
  const [poolTlsVersions, setPoolTlsVersions] = useState<TlsVersion[]>([...TLS_VERSION_DEFAULT]);
  const [poolTlsAlpn, setPoolTlsAlpn] = useState<string[]>([...ALPN_PROTOCOL_VALUES]);
  const {
    open: openPoolImport,
    close: closePoolImport,
    dialogProps: poolImportDialogProps,
  } = usePoolCertificateImport({
    onCertificate: setPoolTlsCertRef,
    onCa: setPoolTlsCaRef,
    onCrl: setPoolTlsCrlRef,
  });

  // ── members state ─────────────────────────────────────────────────────────
  const [members, setMembers] = useState<MemberRow[]>([]);

  // ── health-monitor state ──────────────────────────────────────────────────
  const [hmOn, setHmOn] = useState<IncludeState>("add");
  const [hmType, setHmType] = useState<CreateHealthMonitorType>("HTTP");
  const [hmDelay, setHmDelay] = useState("5");
  const [hmTimeout, setHmTimeout] = useState("3");
  const [hmRetries, setHmRetries] = useState("3");
  const [hmRetriesDown, setHmRetriesDown] = useState("3");
  const [hmMethod, setHmMethod] = useState("GET");
  const [hmCodes, setHmCodes] = useState("200");
  const [hmUrl, setHmUrl] = useState("/");
  const [hmHttpVersion, setHmHttpVersion] = useState("1.1");
  const [hmDomain, setHmDomain] = useState("");

  // ── derived option sets ───────────────────────────────────────────────────
  const ovn = provider === "ovn";
  const vis = fieldVisibility(provider);
  const protocolOpts = listenerProtocolOptions(provider);
  const poolProtoOpts = poolProtocolOptions(protocol, provider);
  const algoOpts = algorithmOptions(provider);
  const monitorOpts = monitorTypeOptions(poolProtocol, provider);
  const persistenceOpts = sessionPersistenceOptions(provider, poolProtocol);
  const isHttpHm = isHttpFamilyMonitor(hmType);
  // Deliberately NOT extended to TERMINATED_HTTPS: insert_headers' behaviour
  // on a terminating listener is not established in `src/lib/openstack/octavia.ts`,
  // so this stays scoped to the two protocols known to accept it rather than
  // guessing.
  const httpFamilyListener = protocol === "HTTP" || protocol === "HTTPS";
  const terminatesTls = listenerTerminatesTls(protocol);
  // Amphora-only for both listener termination and pool re-encryption — OVN's
  // driver accepts TCP/UDP/SCTP only and cannot do TLS at all.
  const tlsAvailable = tlsOffloadAvailable(provider);

  // Flavor + Availability zone always show: Flavor is amphora-only (OVN has no
  // LB flavors), AZ shows for both providers. Octavia's lists append their
  // options when present; the "Default" / "Automatic" sentinel is the else.
  const showFlavor = !ovn;
  const showAz = true;

  const poolAvailable = listenerOn === "add";
  const hmAvailable = poolAvailable && poolOn === "add";

  // ── keep dependent selects valid as the provider / protocols flip ──────────
  //
  // These effects are INTENTIONAL, not the no-effect-chain/no-derived-state
  // false positives a linter reads them as. Each value below (provider,
  // protocol, poolProtocol, algorithm, hmType, persistence) is the OPERATOR's
  // own choice, not a value computed from other state: the effect only steps in
  // to correct it once the option set no longer contains it. A key-remount
  // would wipe the choice on every render instead of narrowing it; derived
  // state would remove the operator's ability to override the default. Keep the
  // effect, keep the per-line hooks-lint suppression below each one — that
  // comment names which upstream value narrows it.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sync to the live provider set
    if (!providerNames.includes(provider)) setProvider(providerNames[0]);
  }, [providerNames, provider]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- listener protocol set narrows by provider
    if (!protocolOpts.includes(protocol)) setProtocol(protocolOpts[0]);
  }, [protocolOpts, protocol]);
  // The port follows the protocol: 443 for the two that carry TLS, 80 for the
  // rest. An EFFECT rather than the Select's `onChange`, so it also fires for
  // the protocol change the effect above makes on its own when the provider
  // narrows the set (picking OVN forces TCP, and the port must not stay 443).
  //
  // It only moves a port the operator has NOT chosen: a port still sitting on
  // the previous protocol's default is one nobody has decided, and a port
  // typed by hand is a decision this form has no business overwriting. That is
  // what `prevProtocolRef` is for — without it there is no way to tell 443
  // "because the protocol said so" from 443 "because I typed it".
  const prevProtocolRef = useRef(protocol);
  useEffect(() => {
    const prev = prevProtocolRef.current;
    if (prev === protocol) return;
    prevProtocolRef.current = protocol;
    if (port === "" || port === defaultListenerPort(prev)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- listener port follows the protocol
      setPort(defaultListenerPort(protocol));
    }
  }, [protocol, port]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- pool protocol depends on listener + provider
    if (!poolProtoOpts.includes(poolProtocol)) setPoolProtocol(poolProtoOpts[0]);
  }, [poolProtoOpts, poolProtocol]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- algorithm set is provider-disjoint
    if (!algoOpts.includes(algorithm)) setAlgorithm(defaultAlgorithm(provider));
  }, [algoOpts, algorithm, provider]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- monitor type derives from pool protocol
    if (!monitorOpts.includes(hmType)) setHmType(defaultMonitorType(poolProtocol, provider));
  }, [monitorOpts, hmType, poolProtocol, provider]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- persistence set narrows with provider/protocol
    if (persistence !== PERSIST_NONE && !persistenceOpts.includes(persistence)) setPersistence(PERSIST_NONE);
  }, [persistenceOpts, persistence]);
  // A switch to OVN must CLEAR the listener + pool TLS state, not merely hide
  // it: `buildLoadBalancerCreateBody` already strips TLS for OVN, but a
  // certificate that silently reappears on switching BACK to amphora is a
  // surprise, and a stale ref left in the closed-over state could be
  // submitted from a form the operator believes is clean.
  useEffect(() => {
    if (!ovn) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- provider switch clears TLS entirely
    setCertRef("");
    setSniRefs([]);
    setClientAuth("NONE");
    setClientCaRef("");
    setCrlRef("");
    setTlsCiphers("");
    setTlsVersions([...TLS_VERSION_DEFAULT]);
    setAlpn([...ALPN_PROTOCOL_VALUES]);
    closeListenerImport();
    setPoolTlsEnabled(false);
    setPoolTlsCertRef("");
    setPoolTlsCaRef("");
    setPoolTlsCrlRef("");
    setPoolTlsCiphers("");
    setPoolTlsVersions([...TLS_VERSION_DEFAULT]);
    setPoolTlsAlpn([...ALPN_PROTOCOL_VALUES]);
    closePoolImport();
  }, [ovn, closeListenerImport, closePoolImport]);

  // ── seed VIP selections from the pickers once they arrive ──────────────────
  const networks = vipNetworkPicker.networks;
  // Memoized so the sync effect below depends on a STABLE list — see the same
  // note in `VolumesCreateClient`.
  const subnetOpts = useMemo(
    () => (networkId ? (vipNetworkPicker.subnetsByNetwork[networkId] ?? []) : []),
    [vipNetworkPicker.subnetsByNetwork, networkId],
  );
  const ports = portPicker.options;
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- default to the first live network
    if (networks.length > 0 && !networks.some((n) => n.id === networkId)) setNetworkId(networks[0].id);
  }, [networks, networkId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- keep the subnet valid within its network
    if (subnetOpts.length > 0 && !subnetOpts.some((s) => s.id === subnetId)) setSubnetId(subnetOpts[0].id);
  }, [subnetOpts, subnetId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- default to the first live port
    if (ports.length > 0 && !ports.some((p) => p.id === portId)) setPortId(ports[0].id);
  }, [ports, portId]);

  // ── resolve ids ───────────────────────────────────────────────────────────
  const vipSubnetId = vipType === "network" ? subnetId || undefined : undefined;
  // The chosen subnet's CIDR, for the VIP containment check.
  const vipSubnetCidr =
    vipType === "network" ? subnetOpts.find((s) => s.id === subnetId)?.cidr : undefined;
  const vipPortId = vipType === "port" ? portId || undefined : undefined;
  const vipNetworkId = vipType === "network" ? networkId || undefined : undefined;
  const flavorId =
    flavorName !== FLAVOR_DEFAULT ? flavorPicker.options.find((f) => f.name === flavorName)?.id : undefined;

  const realMembers = members.filter((m) => m.address.trim());

  // ── validation ────────────────────────────────────────────────────────────
  const validation = useMemo(
    () =>
      // The RAW field text goes to the validator — `Number(x)` here would read
      // a blank field as 0 and hide a fraction from the whole-number rule.
      validateLbCreate({
        provider,
        name,
        vipType,
        vipSubnetId,
        vipNetworkId,
        vipSubnetCidr,
        vipPortId,
        vipAddress,
        listenerIncluded: listenerOn === "add",
        listener: { name: listenerName, protocol, protocolPort: port },
        listenerTls: terminatesTls
          ? {
              protocol,
              provider,
              defaultCertificateRef: certRef,
              sniCertificateRefs: sniRefs,
              clientAuthentication: clientAuth,
              clientCaRef,
              crlRef,
              tlsCiphers,
              tlsVersions,
              alpnProtocols: alpn,
            }
          : undefined,
        listenerAdvanced: vis.listenerAdvanced
          ? {
              connectionLimit: connLimit,
              timeoutClientData: tClient,
              timeoutTcpInspect: tInspect,
              timeoutMemberConnect: tConnect,
              timeoutMemberData: tData,
            }
          : undefined,
        poolIncluded: poolOn === "add",
        pool: { name: poolName, algorithm, sessionPersistence: persistence, cookieName },
        poolTls: {
          enabled: poolTlsEnabled,
          caRef: poolTlsCaRef,
          crlRef: poolTlsCrlRef,
          tlsCiphers: poolTlsCiphers,
          tlsVersions: poolTlsVersions,
          alpnProtocols: poolTlsAlpn,
        },
        members: realMembers.map((m) => ({
          address: m.address,
          protocolPort: m.port,
          weight: !ovn ? m.weight : undefined,
        })),
        hmIncluded: hmOn === "add",
        healthMonitor:
          hmOn === "add"
            ? {
                type: hmType,
                delay: hmDelay,
                timeout: hmTimeout,
                maxRetries: hmRetries,
                maxRetriesDown: hmRetriesDown || undefined,
                httpFamily: isHttpHm,
                expectedCodes: hmCodes,
                urlPath: hmUrl,
              }
            : undefined,
        touched,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- realMembers is derived from members
    [
      provider,
      name,
      vipType,
      vipSubnetId,
      vipNetworkId,
      vipSubnetCidr,
      vipPortId,
      vipAddress,
      listenerOn,
      listenerName,
      protocol,
      port,
      terminatesTls,
      certRef,
      sniRefs,
      clientAuth,
      clientCaRef,
      crlRef,
      tlsCiphers,
      tlsVersions,
      alpn,
      vis.listenerAdvanced,
      connLimit,
      tClient,
      tInspect,
      tConnect,
      tData,
      poolOn,
      poolName,
      algorithm,
      persistence,
      cookieName,
      poolTlsEnabled,
      poolTlsCaRef,
      poolTlsCrlRef,
      poolTlsCiphers,
      poolTlsVersions,
      poolTlsAlpn,
      members,
      ovn,
      hmOn,
      hmType,
      hmDelay,
      hmTimeout,
      hmRetries,
      hmRetriesDown,
      isHttpHm,
      hmCodes,
      hmUrl,
      touched,
    ],
  );

  const { goTo: scrollGoTo } = useCreateScrollSpy([...GROUP_ORDER]);
  const goTo = (id: GroupId) => {
    setOpen((o) => (o[id] ? o : { ...o, [id]: true }));
    scrollGoTo(id);
  };

  const buildInput = (): LbCreateInput => {
    const cidrs = allowedCidrs
      .split(/[\s,]+/)
      .map((c) => c.trim())
      .filter(Boolean);
    const insertHeaders: Record<string, string> = {};
    if (xff) insertHeaders["X-Forwarded-For"] = "true";
    if (xfPort) insertHeaders["X-Forwarded-Port"] = "true";
    if (xfProto) insertHeaders["X-Forwarded-Proto"] = "true";

    return {
      provider,
      name,
      description: desc,
      tags,
      adminStateUp: adminUp,
      vipSubnetId,
      vipPortId,
      vipAddress,
      flavorId,
      availabilityZone: az !== AZ_AUTO ? az : undefined,
      listener:
        listenerOn === "add"
          ? {
              name: listenerName,
              protocol,
              protocolPort: Number(port),
              connectionLimit: vis.listenerAdvanced && connLimit ? Number(connLimit) : undefined,
              timeoutClientData: vis.listenerAdvanced && tClient ? Number(tClient) : undefined,
              timeoutMemberConnect: vis.listenerAdvanced && tConnect ? Number(tConnect) : undefined,
              timeoutMemberData: vis.listenerAdvanced && tData ? Number(tData) : undefined,
              timeoutTcpInspect: vis.listenerAdvanced && tInspect ? Number(tInspect) : undefined,
              allowedCidrs: vis.listenerAdvanced ? cidrs : undefined,
              insertHeaders:
                vis.listenerAdvanced && httpFamilyListener && Object.keys(insertHeaders).length
                  ? insertHeaders
                  : undefined,
              tls: terminatesTls
                ? {
                    defaultCertificateRef: certRef,
                    sniCertificateRefs: sniRefs,
                    clientAuthentication: clientAuth,
                    clientCaRef,
                    crlRef,
                    tlsCiphers,
                    tlsVersions,
                    alpnProtocols: alpn,
                  }
                : null,
              pool:
                poolOn === "add"
                  ? {
                      name: poolName,
                      protocol: poolProtocol,
                      algorithm,
                      sessionPersistence:
                        vis.sessionPersistence && persistence !== PERSIST_NONE ? persistence : null,
                      cookieName: cookieName || undefined,
                      members: realMembers.map((m) => ({
                        address: m.address,
                        protocolPort: Number(m.port),
                        name: m.name.trim() || undefined,
                        weight: vis.memberWeight && m.weight !== "" ? Number(m.weight) : undefined,
                      })),
                      healthMonitor:
                        hmOn === "add"
                          ? {
                              type: hmType,
                              delay: Number(hmDelay),
                              timeout: Number(hmTimeout),
                              maxRetries: Number(hmRetries),
                              maxRetriesDown: hmRetriesDown ? Number(hmRetriesDown) : undefined,
                              httpMethod: isHttpHm ? hmMethod : undefined,
                              urlPath: isHttpHm ? hmUrl : undefined,
                              expectedCodes: isHttpHm ? hmCodes : undefined,
                              httpVersion: isHttpHm && hmHttpVersion ? Number(hmHttpVersion) : undefined,
                              domainName: isHttpHm ? hmDomain : undefined,
                            }
                          : null,
                      // `enabled` is the master switch the assembler reads;
                      // always an object (never omitted) here, mirroring the
                      // pool detail dialog's own submit — a `null` would skip
                      // its OWN clearing when re-encryption is off.
                      tls: {
                        enabled: poolTlsEnabled,
                        certificateRef: poolTlsCertRef,
                        caRef: poolTlsCaRef,
                        crlRef: poolTlsCrlRef,
                        tlsCiphers: poolTlsCiphers,
                        tlsVersions: poolTlsVersions,
                        alpnProtocols: poolTlsAlpn,
                      },
                    }
                  : null,
            }
          : null,
    };
  };

  const launch = () => {
    if (!validation.ok) {
      setTouched(true);
      return;
    }
    launchCreate(buildInput());
  };

  const setMemberAt = (id: string, patch: Partial<MemberRow>) =>
    setMembers((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)));

  // The reveal gate lives INSIDE the validator (it takes `touched`), so a
  // section error is already the gated string — and it is the same string,
  // verbatim, as the inline message on the field it came from.
  const err = (id: GroupId) =>
    ({
      lb: validation.loadBalancer,
      listener: validation.listener,
      pool: validation.pool,
      member: validation.members,
      hm: validation.healthMonitor,
      summary: undefined,
    })[id];

  /** Inline message for one field — already reveal-gated by the validator. */
  const fieldErr = (key: keyof typeof validation.shown) => validation.shown[key];

  /* ------------------------------ VIP source ------------------------------- */
  const vipSourceField = (
    <FormField legacyCreateSpacing label="Virtual IP" required>
      {/* No marginTop here — FormField's own flex-gap already separates the
          label from this wrapper; an extra inline margin-top doesn't collapse
          against a flex-gap the way it would in block layout, so it would
          double-count. */}
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ display: "inline-flex", alignSelf: "flex-start" }}>
          <SegmentedControl
            value={vipType}
            onChange={(v) => setVipType(v as "network" | "port")}
            options={[
              { value: "network", label: "Network" },
              { value: "port", label: "Port" },
            ]}
          />
        </div>
        {vipType === "network" ? (
          networks.length === 0 ? (
            <div className={styles.pickerState}>
              <p className={styles.pickerStateText}>
                No networks with a subnet are available for a virtual IP. Create a network and subnet
                first.
              </p>
              <Link href="/networks">
                <Button variant="secondary" size="sm">
                  Go to Networks
                </Button>
              </Link>
            </div>
          ) : (
            <div className={styles.grid12}>
              <div className={styles.col6}>
                {/* No htmlFor/id pairing — matches the decoupled FormField +
                    Select[aria-label] pattern used by every other Select-based
                    field in this file (e.g. Protocol below); a <label for> link
                    here would behave differently from them. */}
                <FormField legacyCreateSpacing label="Network">
                  <Select aria-label="Network" value={networkId} onChange={(e) => setNetworkId(e.target.value)}>
                    {networks.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.name}
                      </option>
                    ))}
                  </Select>
                </FormField>
              </div>
              <div className={styles.col6}>
                <FormField legacyCreateSpacing label="Subnet">
                  <Select aria-label="Subnet" value={subnetId} onChange={(e) => setSubnetId(e.target.value)}>
                    {subnetOpts.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </Select>
                </FormField>
              </div>
            </div>
          )
        ) : ports.length === 0 ? (
          <InfoNote tone="muted">No ports are available for a virtual IP.</InfoNote>
        ) : (
          <div className={styles.grid12}>
            <div className={styles.col6}>
              <FormField legacyCreateSpacing label="Port">
                <Select aria-label="Port" value={portId} onChange={(e) => setPortId(e.target.value)}>
                  {ports.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>
          </div>
        )}
        <div className={styles.grid12}>
          <div className={styles.col6}>
            <FormField
              legacyCreateSpacing
              label="VIP address"
              htmlFor={vipAddressFieldId}
              error={fieldErr("vipAddress")}
            >
              <Input
                id={vipAddressFieldId}
                value={vipAddress}
                placeholder="Auto-allocated"
                onChange={(e) => setVipAddress(e.target.value)}
              />
            </FormField>
          </div>
        </div>
      </div>
    </FormField>
  );

  /* ------------------------------- LB section ------------------------------ */
  const lbBody = (
    <div className={styles.stack20}>
      <div className={styles.grid12}>
        <div className={showAz ? styles.col6 : styles.col12}>
          {/* The message belongs ON the field, not only in the footer: with one
              open field the footer aggregate IS this sentence, printed where
              the operator is not looking. `aria-invalid` is deliberately NOT
              passed here — FormField derives it from `error`, and an explicit
              one (even `false`) suppresses that wiring, which would leave the
              listener and pool names below marked with nothing described. */}
          <FormField
            legacyCreateSpacing
            label="Name"
            htmlFor={nameFieldId}
            required
            error={fieldErr("name")}
          >
            <Input id={nameFieldId} value={name} placeholder="lb-prod-web" aria-required onChange={(e) => setName(e.target.value)} />
          </FormField>
        </div>
        {showAz ? (
          <div className={styles.col6}>
            <FormField legacyCreateSpacing label="Availability zone" htmlFor={azFieldId}>
              <Select id={azFieldId} value={az} onChange={(e) => setAz(e.target.value)}>
                {[AZ_AUTO, ...azPicker.names].map((o) => (<option key={o} value={o}>{o}</option>))}
              </Select>
            </FormField>
          </div>
        ) : null}
      </div>
      <div className={styles.grid12}>
        <div className={`${styles.col6} ${lb.fieldColumn}`}>
          <FormField legacyCreateSpacing label="Description" htmlFor={descId}>
            <Textarea
              id={descId}
              rows={2}
              className={lb.descTextarea}
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
            />
          </FormField>
        </div>
        <div className={`${styles.col6} ${lb.fieldColumn}`}>
          <FormField legacyCreateSpacing label="Tags" htmlFor="lb-tags">
            <TagField
              id="lb-tags"
              tags={tags}
              rules="tag"
              placeholder="Add a tag…"
              onAdd={(t) => setTags(tags.concat(t))}
              onRemove={(t) => setTags(tags.filter((x) => x !== t))}
            />
          </FormField>
        </div>
      </div>

      <FormField legacyCreateSpacing label="Provider" required>
        {/* A single plain wrapper carries the hint + card grid + conditional
            flavor select together as FormField's one `children` node, so their
            OWN margins keep collapsing against each other — only the
            label→wrapper boundary runs on FormField's flex-gap. */}
        <div>
          <div
            className={styles.hint}
            // The gap above (label→wrapper) is FormField's flex-gap; zero this
            // hint's own margin-top so it isn't ALSO added on top of the gap
            // (flex items don't collapse margins the way block layout does —
            // see FormField.tsx's spacing-mechanism note).
            style={{ marginTop: 0 }}
          >
            This choice reshapes the options below and can’t be changed after the load balancer is
            created.
          </div>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: `repeat(${Math.min(providerNames.length, 2)}, minmax(0,1fr))`,
              gap: 12,
              marginTop: 10,
            }}
          >
            {providerNames.map((p) => (
              <SelectableCard
                key={p}
                multi={false}
                name="provider"
                value={p}
                selected={provider === p}
                onToggle={() => setProvider(p)}
                icon={<LbGlyph name={p === "ovn" ? "zap" : "pool"} size={20} strokeWidth={1.6} />}
                title={PROVIDER_COPY[p].title}
                description={
                  <span style={{ fontFamily: "var(--font-body)" }}>{PROVIDER_COPY[p].description}</span>
                }
                aria-label={PROVIDER_COPY[p].title}
              />
            ))}
          </div>
          {showFlavor ? (
            <div className={styles.grid12} style={{ marginTop: 14 }}>
              <div className={styles.col6}>
                <FormField legacyCreateSpacing label="Flavor" htmlFor={flavorFieldId}>
                  <Select id={flavorFieldId} value={flavorName} onChange={(e) => setFlavorName(e.target.value)}>
                    {[FLAVOR_DEFAULT, ...flavorPicker.options.map((f) => f.name)].map((o) => (
                      <option key={o} value={o}>{o}</option>
                    ))}
                  </Select>
                </FormField>
              </div>
            </div>
          ) : null}
        </div>
      </FormField>

      {vipSourceField}

      <FormField legacyCreateSpacing label="Admin state">
        <Switch checked={adminUp} label={adminUp ? "Enabled" : "Disabled"} onChange={() => setAdminUp((v) => !v)} />
      </FormField>
    </div>
  );

  /* ---------------------------- listener section --------------------------- */
  // Advanced folds, but never over an error — the same rule as TLS below.
  const advHasError = Boolean(
    fieldErr("listenerConnLimit") ||
      fieldErr("listenerTimeoutClient") ||
      fieldErr("listenerTimeoutInspect") ||
      fieldErr("listenerTimeoutConnect") ||
      fieldErr("listenerTimeoutData"),
  );
  const advShown = advOpen || advHasError;
  const listenerAdvanced = (
    <div className={styles.divTop}>
      <button
        type="button"
        onClick={() => setAdvOpen((v) => !v)}
        // A disclosure must say whether it is open — the chevron alone is a
        // visual-only cue. The TLS disclosure below is built from this same
        // markup.
        aria-expanded={advShown}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 7,
          background: "none",
          border: "none",
          padding: 0,
          cursor: "pointer",
          color: "var(--text-heading)",
          fontFamily: "var(--font-heading)",
          fontWeight: 600,
          fontSize: 13,
        }}
      >
        <span
          style={{
            display: "inline-flex",
            color: "var(--text-muted)",
            transform: advShown ? "none" : "rotate(-90deg)",
            transition: "transform var(--dur-base) var(--ease-standard)",
          }}
        >
          <Glyph name="chevronDown" size={14} strokeWidth={2} />
        </span>
        Advanced
      </button>
      {advShown ? (
        <div className={styles.stack16} style={{ marginTop: 16 }}>
          {/* Every numeric field in this form is `numeric` (text + inputMode),
              never `type="number"`: the native number input drops `abc` before
              React sees it, so an optional field would read as blank and the
              key would be omitted with nothing marked. */}
          <FormField
            legacyCreateSpacing
            label="Connection limit"
            htmlFor={connLimitFieldId}
            error={fieldErr("listenerConnLimit")}
          >
            <Input
              id={connLimitFieldId}
              value={connLimit}
              numeric
              placeholder="Unlimited (-1)"
              onChange={(e) => setConnLimit(e.target.value)}
            />
          </FormField>
          <div className={styles.grid12}>
            <div className={styles.col6}>
              <FormField legacyCreateSpacing label="Client data timeout (ms)" htmlFor={tClientFieldId} error={fieldErr("listenerTimeoutClient")}>
                <Input id={tClientFieldId} value={tClient} numeric onChange={(e) => setTClient(e.target.value)} />
              </FormField>
            </div>
            <div className={styles.col6}>
              <FormField legacyCreateSpacing label="TCP inspect timeout (ms)" htmlFor={tInspectFieldId} error={fieldErr("listenerTimeoutInspect")}>
                <Input id={tInspectFieldId} value={tInspect} numeric onChange={(e) => setTInspect(e.target.value)} />
              </FormField>
            </div>
            <div className={styles.col6}>
              <FormField legacyCreateSpacing label="Member connect timeout (ms)" htmlFor={tConnectFieldId} error={fieldErr("listenerTimeoutConnect")}>
                <Input id={tConnectFieldId} value={tConnect} numeric onChange={(e) => setTConnect(e.target.value)} />
              </FormField>
            </div>
            <div className={styles.col6}>
              <FormField legacyCreateSpacing label="Member data timeout (ms)" htmlFor={tDataFieldId} error={fieldErr("listenerTimeoutData")}>
                <Input id={tDataFieldId} value={tData} numeric onChange={(e) => setTData(e.target.value)} />
              </FormField>
            </div>
          </div>
          <FormField legacyCreateSpacing label="Allowed source CIDRs" htmlFor={allowedCidrsFieldId}>
            <Textarea
              id={allowedCidrsFieldId}
              rows={2}
              value={allowedCidrs}
              placeholder="Blank allows all · e.g. 10.0.0.0/8, 192.168.1.0/24"
              onChange={(e) => setAllowedCidrs(e.target.value)}
            />
          </FormField>
          {httpFamilyListener ? (
            <FormField legacyCreateSpacing label="Insert headers">
              {/* No marginTop — same flex-gap-vs-block-margin reasoning as the
                  Virtual IP field above. */}
              <div style={{ display: "flex", flexDirection: "column", gap: 11 }}>
                <label className={styles.checkRow} style={{ margin: 0 }}>
                  <Checkbox checked={xff} onCheckedChange={() => setXff((v) => !v)} aria-label="X-Forwarded-For" />
                  <span className={styles.checkRowLabel}>X-Forwarded-For</span>
                </label>
                <label className={styles.checkRow} style={{ margin: 0 }}>
                  <Checkbox checked={xfPort} onCheckedChange={() => setXfPort((v) => !v)} aria-label="X-Forwarded-Port" />
                  <span className={styles.checkRowLabel}>X-Forwarded-Port</span>
                </label>
                <label className={styles.checkRow} style={{ margin: 0 }}>
                  <Checkbox checked={xfProto} onCheckedChange={() => setXfProto((v) => !v)} aria-label="X-Forwarded-Proto" />
                  <span className={styles.checkRowLabel}>X-Forwarded-Proto</span>
                </label>
              </div>
            </FormField>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  // Octavia allows removing the default certificate while an SNI certificate
  // remains, and the reverse — so the hold is computed from the OTHER field,
  // never fixed per field (mirrors ListenerDialogBody's own
  // `holdDefaultRemove`/`holdSniRemove`).
  const listenerTotalCertificates = (certRef ? 1 : 0) + sniRefs.length;
  const listenerHoldDefaultRemove =
    certRef && listenerTotalCertificates <= 1 ? LISTENER_LAST_CERTIFICATE_REASON : undefined;
  const listenerHoldSniRemove =
    !certRef && sniRefs.length <= 1 ? LISTENER_LAST_CERTIFICATE_REASON : undefined;

  // A COLLAPSED SECTION NEVER HIDES AN ERROR. Folding is the operator's choice
  // about clutter, not about whether they get to see why the form refused: any
  // TLS field error that is CURRENTLY SHOWN forces the section open regardless
  // of the toggle, so the CTA can never refuse while every visible field looks
  // fine.
  //
  // Reading `fieldErr` (the `shown` set) rather than the raw errors is what
  // makes this safe to key off directly: `tlsCertificate` is emptiness-gated
  // in `lb-create-validate`, so an untouched terminating listener carries no
  // error here and the fold genuinely folds.
  const tlsHasError = Boolean(
    fieldErr("tlsCertificate") ||
      fieldErr("tlsVersions") ||
      fieldErr("tlsAlpn") ||
      fieldErr("tlsCiphers") ||
      fieldErr("tlsClientCa") ||
      fieldErr("tlsCrl"),
  );
  const tlsShown = tlsOpen || tlsHasError;

  // Absent (not merely collapsed) unless the listener actually terminates
  // TLS — a HTTP/TCP listener has nothing here to configure at all. Mirrors
  // ListenerDialogBody's own tlsFields gate.
  const listenerTlsBody = (
    <div className={styles.divTop} role="group" aria-label="TLS">
      <button
        type="button"
        onClick={() => setTlsOpen((v) => !v)}
        aria-expanded={tlsShown}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 7,
          background: "none",
          border: "none",
          padding: 0,
          cursor: "pointer",
          color: "var(--text-heading)",
          fontFamily: "var(--font-heading)",
          fontWeight: 600,
          // `--fs-xs` (12) — `FormDialog`'s own `.groupHeading`, which is what
          // renders the IDENTICAL "TLS" group in `ListenerDialogBody`
          // (`groups: [{ title: "TLS", … }]`), so the same heading reads the
          // same whether the operator reaches it from the create page or the
          // edit dialog.
          fontSize: "var(--fs-xs)",
        }}
      >
        <span
          style={{
            display: "inline-flex",
            color: "var(--text-muted)",
            transform: tlsShown ? "none" : "rotate(-90deg)",
            transition: "transform var(--dur-base) var(--ease-standard)",
          }}
        >
          <Glyph name="chevronDown" size={14} strokeWidth={2} />
        </span>
        TLS
      </button>
      {tlsShown ? (
      <div className={styles.stack20} style={{ marginTop: 16 }}>
        <FormField
          legacyCreateSpacing
          label="Certificate"
          htmlFor={tlsCertFieldId}
          required
          error={fieldErr("tlsCertificate")}
          // No hold's reason repeated when there IS no hold — matches
          // `ListenerDialogBody`'s own `cf-lsn-cert` field.
          hint={listenerHoldDefaultRemove}
        >
          <CertificatePicker
            id={tlsCertFieldId}
            role="server"
            value={certRef}
            onChange={setCertRef}
            onImport={() => openListenerImport({ field: "default" })}
            removeDisabledReason={listenerHoldDefaultRemove}
          />
        </FormField>
        {/* No hint: "Served by the hostname the client asks for" would restate
            what SNI already means to anyone configuring one, and this field is
            only ever reached by an operator who has chosen to terminate TLS. */}
        <FormField legacyCreateSpacing label="SNI certificates" htmlFor="cf-wiz-lsn-sni">
          <SniCertificateList
            id="cf-wiz-lsn-sni"
            refs={sniRefs}
            onChange={setSniRefs}
            onImport={() => openListenerImport({ field: "sni" })}
            removeDisabledReason={listenerHoldSniRemove}
          />
        </FormField>
        <FormField legacyCreateSpacing label="TLS versions" error={fieldErr("tlsVersions")}>
          <TlsVersionField value={tlsVersions} onChange={setTlsVersions} />
        </FormField>
        <FormField legacyCreateSpacing label="ALPN protocols" error={fieldErr("tlsAlpn")}>
          <AlpnField value={alpn} onChange={setAlpn} />
        </FormField>
        <FormField
          legacyCreateSpacing
          label="Cipher list"
          htmlFor={tlsCiphersFieldId}
          hint="Blank uses the deployment’s default suite."
          error={fieldErr("tlsCiphers")}
        >
          <Textarea
            id={tlsCiphersFieldId}
            rows={2}
            value={tlsCiphers}
            placeholder="Default suite"
            onChange={(e) => setTlsCiphers(e.target.value)}
          />
        </FormField>
        <FormField legacyCreateSpacing label="Client authentication">
          <Select
            aria-label="Client authentication"
            value={clientAuth}
            onChange={(e) => setClientAuth(e.target.value as ClientAuthentication)}
          >
            <option value="NONE">Not required</option>
            <option value="OPTIONAL">Optional</option>
            <option value="MANDATORY">Required</option>
          </Select>
        </FormField>
        <FormField
          legacyCreateSpacing
          label="Client certificate authority"
          htmlFor={tlsClientCaFieldId}
          // The same field as the detail dialog's, same hint.
          hint="Clients must present a certificate this authority signed."
          error={fieldErr("tlsClientCa")}
        >
          <CertificatePicker
            id={tlsClientCaFieldId}
            role="ca"
            value={clientCaRef}
            onChange={setClientCaRef}
            onImport={() => openListenerImport({ field: "clientCa" })}
            placeholder="None"
          />
        </FormField>
        <FormField
          legacyCreateSpacing
          label="Revocation list"
          htmlFor={tlsCrlFieldId}
          error={fieldErr("tlsCrl")}
        >
          {/* Import is offered: the dialog's `"ca"` mode identifies a
              certificate OR a revocation list by parsing.
              Mirrors ListenerDialogBody's own `cf-lsn-crl` field, which
              carries the full reasoning. */}
          <CertificatePicker
            id={tlsCrlFieldId}
            role="ca"
            value={crlRef}
            onChange={setCrlRef}
            onImport={() => openListenerImport({ field: "crl" })}
            placeholder="None"
          />
        </FormField>
      </div>
      ) : null}
    </div>
  );

  const listenerBody = (
    <div>
      <IncludeToggle label="a listener" value={listenerOn} onChange={setListenerOn} />
      {listenerOn === "add" ? (
        <div className={styles.stack20}>
          <FormField legacyCreateSpacing label="Name" htmlFor={listenerNameFieldId} required error={fieldErr("listenerName")}>
            <Input id={listenerNameFieldId} value={listenerName} placeholder="web-listener" aria-required onChange={(e) => setListenerName(e.target.value)} />
          </FormField>
          <div className={styles.grid12}>
            <div className={styles.col7}>
              <FormField legacyCreateSpacing label="Protocol">
                <Select
                  aria-label="Listener protocol"
                  value={protocol}
                  onChange={(e) => setProtocol(e.target.value as CreateListenerProtocol)}
                >
                  {protocolOpts.map((p) => (
                    <option key={p} value={p}>
                      {humanizeListenerProtocol(p)}
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>
            <div className={styles.col5}>
              <FormField legacyCreateSpacing label="Port" htmlFor={listenerPortFieldId} required error={fieldErr("listenerPort")}>
                <Input id={listenerPortFieldId} value={port} numeric onChange={(e) => setPort(e.target.value)} />
              </FormField>
            </div>
          </div>
          {tlsAvailable && terminatesTls ? listenerTlsBody : null}
          {vis.listenerAdvanced ? listenerAdvanced : null}
        </div>
      ) : (
        <SkipNote what="this load balancer will have no listener and won’t accept traffic yet." />
      )}
    </div>
  );

  /* ------------------------------ pool section ----------------------------- */
  // The switch is always present (when the pool's protocol can re-encrypt at
  // all); every row below it renders only while re-encryption is on. Octavia's
  // pool controller needs neither a client certificate nor a pinned CA to
  // re-encrypt — only the CRL has a prerequisite, reported below rather than
  // demanded as a required field. Mirrors PoolDialogBody.
  const poolTlsBody = (
    <div className={styles.divTop} role="group" aria-label="Encryption to members">
      <div
        style={{
          fontFamily: "var(--font-heading)",
          fontWeight: 600,
          // Same group heading, same token as the listener's above — the two
          // TLS sections on this page are one construct and must not drift
          // apart.
          fontSize: "var(--fs-xs)",
          color: "var(--text-heading)",
          marginBottom: 16,
        }}
      >
        Encryption to members
      </div>
      <div className={styles.stack20}>
        <FormField legacyCreateSpacing label="Encrypt traffic to members">
          <Switch
            aria-label="Encrypt traffic to members"
            checked={poolTlsEnabled}
            onChange={() => setPoolTlsEnabled((s) => !s)}
            label={poolTlsEnabled ? "Enabled" : "Disabled"}
          />
        </FormField>
        {poolTlsEnabled ? (
          <>
            <FormField legacyCreateSpacing label="Client certificate" htmlFor={poolTlsCertFieldId}>
              <CertificatePicker
                id={poolTlsCertFieldId}
                role="server"
                value={poolTlsCertRef}
                onChange={setPoolTlsCertRef}
                onImport={() => openPoolImport("certificate")}
                placeholder="None"
              />
            </FormField>
            <FormField legacyCreateSpacing label="Member certificate authority" htmlFor={poolTlsCaFieldId}>
              <CertificatePicker
                id={poolTlsCaFieldId}
                role="ca"
                value={poolTlsCaRef}
                onChange={setPoolTlsCaRef}
                onImport={() => openPoolImport("ca")}
                placeholder="None"
              />
            </FormField>
            <FormField
              legacyCreateSpacing
              label="Revocation list"
              htmlFor={poolTlsCrlFieldId}
              error={fieldErr("poolTlsCrl")}
            >
              {/* Import offered — same reason as the listener's own Revocation
                  list field above. */}
              <CertificatePicker
                id={poolTlsCrlFieldId}
                role="ca"
                value={poolTlsCrlRef}
                onChange={setPoolTlsCrlRef}
                onImport={() => openPoolImport("crl")}
                placeholder="None"
              />
            </FormField>
            <FormField legacyCreateSpacing label="TLS versions" error={fieldErr("poolTlsVersions")}>
              <TlsVersionField value={poolTlsVersions} onChange={setPoolTlsVersions} />
            </FormField>
            <FormField legacyCreateSpacing label="ALPN protocols" error={fieldErr("poolTlsAlpn")}>
              <AlpnField value={poolTlsAlpn} onChange={setPoolTlsAlpn} />
            </FormField>
            <FormField
              legacyCreateSpacing
              label="Cipher list"
              htmlFor={poolTlsCiphersFieldId}
              hint="Blank uses the deployment’s default suite."
              error={fieldErr("poolTlsCiphers")}
            >
              <Textarea
                id={poolTlsCiphersFieldId}
                rows={2}
                value={poolTlsCiphers}
                placeholder="Default suite"
                onChange={(e) => setPoolTlsCiphers(e.target.value)}
              />
            </FormField>
          </>
        ) : null}
      </div>
    </div>
  );

  const poolBody = !poolAvailable ? (
    <InfoNote tone="muted">Add a listener first. A pool attaches to a listener.</InfoNote>
  ) : (
    <div>
      <IncludeToggle label="a pool" value={poolOn} onChange={setPoolOn} />
      {poolOn === "add" ? (
        <div className={styles.stack20}>
          <FormField legacyCreateSpacing label="Name" htmlFor={poolNameFieldId} required error={fieldErr("poolName")}>
            <Input id={poolNameFieldId} value={poolName} placeholder="web-pool" aria-required onChange={(e) => setPoolName(e.target.value)} />
          </FormField>
          <div className={styles.grid12}>
            <div className={styles.col6}>
              <FormField legacyCreateSpacing label="Protocol">
                <Select aria-label="Pool protocol" value={poolProtocol} onChange={(e) => setPoolProtocol(e.target.value as CreatePoolProtocol)}>
                  {poolProtoOpts.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>
            <div className={styles.col6}>
              <FormField legacyCreateSpacing label="Algorithm">
                <Select aria-label="Algorithm" value={algorithm} onChange={(e) => setAlgorithm(e.target.value as LbAlgorithm)}>
                  {algoOpts.map((a) => (
                    <option key={a} value={a}>
                      {humanizeAlgorithm(a)}
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>
          </div>
          {vis.sessionPersistence ? (
            <FormField legacyCreateSpacing label="Session persistence">
              <Select aria-label="Session persistence" value={persistence} onChange={(e) => setPersistence(e.target.value)}>
                <option value={PERSIST_NONE}>None</option>
                {persistenceOpts.map((p) => (
                  <option key={p} value={p}>
                    {humanizePersistence(p)}
                  </option>
                ))}
              </Select>
            </FormField>
          ) : null}
          {vis.sessionPersistence && persistence === "APP_COOKIE" ? (
            <FormField legacyCreateSpacing label="App cookie name" htmlFor={cookieNameFieldId} required error={fieldErr("cookieName")}>
              <Input id={cookieNameFieldId} value={cookieName} placeholder="SESSIONID" onChange={(e) => setCookieName(e.target.value)} />
            </FormField>
          ) : null}
          {tlsAvailable ? poolTlsBody : null}
        </div>
      ) : (
        <SkipNote what="the listener will have no backend pool." />
      )}
    </div>
  );

  /* ----------------------------- members section --------------------------- */
  const memGridClass = `${lb.memGrid} ${ovn ? lb.memGridOvn : lb.memGridAmphora}`;
  const memHeadCell = (t: string) => <span className={lb.memHeadCell}>{t}</span>;
  const memberBody =
    !poolAvailable || poolOn !== "add" ? (
      <InfoNote tone="muted">Add a pool first. Members belong to a pool.</InfoNote>
    ) : (
      <div>
        {members.length ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div className={`${memGridClass} ${lb.memHead}`}>
              {memHeadCell("Name")}
              {memHeadCell("IP address")}
              {memHeadCell("Port")}
              {ovn ? null : memHeadCell("Weight")}
              <span />
            </div>
            {members.map((m, i) => (
              <div key={m.id} className={memGridClass}>
                <Input
                  value={m.name}
                  placeholder="web-01"
                  aria-label={`Member ${i + 1} name`}
                  onChange={(e) => setMemberAt(m.id, { name: e.target.value })}
                />
                <Input
                  value={m.address}
                  placeholder="10.0.4.11"
                  aria-label={`Member ${i + 1} address`}
                  aria-invalid={!!m.address.trim() && !isValidIpAddress(m.address.trim())}
                  mono
                  onChange={(e) => setMemberAt(m.id, { address: e.target.value })}
                />
                <Input
                  value={m.port}
                  numeric
                  aria-label={`Member ${i + 1} port`}
                  onChange={(e) => setMemberAt(m.id, { port: e.target.value })}
                />
                {ovn ? null : (
                  <Input
                    value={m.weight}
                    numeric
                    aria-label={`Member ${i + 1} weight`}
                    onChange={(e) => setMemberAt(m.id, { weight: e.target.value })}
                  />
                )}
                <span style={{ display: "inline-flex", justifyContent: "center" }}>
                  <IconButton
                    size="sm"
                    variant="ghost"
                    title="Remove"
                    label={`Remove member ${i + 1}`}
                    onClick={() => setMembers((prev) => prev.filter((row) => row.id !== m.id))}
                  >
                    <Glyph name="trash" size={15} strokeWidth={1.7} />
                  </IconButton>
                </span>
              </div>
            ))}
          </div>
        ) : (
          <InfoNote tone="muted">No members yet. The pool will accept traffic once you add backends.</InfoNote>
        )}
        <div style={{ marginTop: 12 }}>
          <button
            type="button"
            className={lb.textAdd}
            onClick={() => setMembers((prev) => [...prev, newMemberRow()])}
          >
            <PlusIcon size={15} strokeWidth={1.9} />
            Add member
          </button>
        </div>
      </div>
    );

  /* -------------------------- health-monitor section ----------------------- */
  const hmBody = !hmAvailable ? (
    <InfoNote tone="muted">Add a pool first. A health monitor checks a pool’s members.</InfoNote>
  ) : (
    <div>
      <IncludeToggle label="a health monitor" value={hmOn} onChange={setHmOn} />
      {hmOn === "add" ? (
        <div className={styles.stack20}>
          <FormField legacyCreateSpacing label="Type">
            <Select aria-label="Health monitor type" value={hmType} onChange={(e) => setHmType(e.target.value as CreateHealthMonitorType)}>
              {monitorOpts.map((t) => (
                <option key={t} value={t}>
                  {hmTypeLabel(t)}
                </option>
              ))}
            </Select>
          </FormField>
          <div className={styles.grid12}>
            <div className={styles.col6}>
              <FormField legacyCreateSpacing label="Delay (s)" htmlFor={hmDelayFieldId} error={fieldErr("hmDelay")}>
                <Input id={hmDelayFieldId} value={hmDelay} numeric onChange={(e) => setHmDelay(e.target.value)} />
              </FormField>
            </div>
            <div className={styles.col6}>
              <FormField legacyCreateSpacing label="Timeout (s)" htmlFor={hmTimeoutFieldId} error={fieldErr("hmTimeout")}>
                <Input id={hmTimeoutFieldId} value={hmTimeout} numeric onChange={(e) => setHmTimeout(e.target.value)} />
              </FormField>
            </div>
          </div>
          <div className={styles.grid12}>
            <div className={styles.col6}>
              <FormField legacyCreateSpacing label="Max retries" htmlFor={hmRetriesFieldId} error={fieldErr("hmRetries")}>
                <Input id={hmRetriesFieldId} value={hmRetries} numeric onChange={(e) => setHmRetries(e.target.value)} />
              </FormField>
            </div>
            <div className={styles.col6}>
              <FormField legacyCreateSpacing label="Max retries down" htmlFor={hmRetriesDownFieldId} error={fieldErr("hmRetriesDown")}>
                <Input id={hmRetriesDownFieldId} value={hmRetriesDown} numeric onChange={(e) => setHmRetriesDown(e.target.value)} />
              </FormField>
            </div>
          </div>
          {isHttpHm ? (
            <>
              <div className={styles.grid12}>
                <div className={styles.col6}>
                  <FormField legacyCreateSpacing label="HTTP method">
                    <Select aria-label="HTTP method" value={hmMethod} onChange={(e) => setHmMethod(e.target.value)}>
                      <option value="GET">GET</option>
                      <option value="HEAD">HEAD</option>
                      <option value="POST">POST</option>
                    </Select>
                  </FormField>
                </div>
                <div className={styles.col6}>
                  <FormField legacyCreateSpacing label="Expected codes" htmlFor={hmCodesFieldId} error={fieldErr("hmCodes")}>
                    <Input id={hmCodesFieldId} value={hmCodes} placeholder="200 or 200-299" onChange={(e) => setHmCodes(e.target.value)} />
                  </FormField>
                </div>
              </div>
              <FormField legacyCreateSpacing label="URL path" htmlFor={hmUrlFieldId} error={fieldErr("hmUrl")}>
                <Input id={hmUrlFieldId} value={hmUrl} placeholder="/healthz" onChange={(e) => setHmUrl(e.target.value)} />
              </FormField>
              <div className={styles.grid12}>
                <div className={styles.col6}>
                  <FormField legacyCreateSpacing label="HTTP version">
                    <Select aria-label="HTTP version" value={hmHttpVersion} onChange={(e) => setHmHttpVersion(e.target.value)}>
                      <option value="1.0">1.0</option>
                      <option value="1.1">1.1</option>
                    </Select>
                  </FormField>
                </div>
                <div className={styles.col6}>
                  <FormField legacyCreateSpacing label="Host / domain name" htmlFor={hmDomainFieldId}>
                    <Input id={hmDomainFieldId} value={hmDomain} placeholder="app.example.com" onChange={(e) => setHmDomain(e.target.value)} />
                  </FormField>
                </div>
              </div>
            </>
          ) : null}
        </div>
      ) : (
        <SkipNote what="members in the pool won’t be health-checked." />
      )}
    </div>
  );

  /* ------------------------------ summary section -------------------------- */
  // The review lines NAME the chosen resource; they do not repeat the picker's
  // enriched option text (which carries a CIDR / fixed IP so the operator can
  // choose by range or address), e.g. `net-a / subnet-a` or `port port-a`.
  const vipLabel =
    vipType === "network"
      ? `${networks.find((n) => n.id === networkId)?.name ?? "—"} / ${
          subnetOpts.find((s) => s.id === subnetId)?.name ?? "—"
        }`
      : `port ${ports.find((p) => p.id === portId)?.name ?? "—"}`;
  const listenerVal = listenerOn === "add" ? `${protocol}:${port}` : "Skipped";
  const poolVal = !poolAvailable ? "—" : poolOn === "add" ? `${poolProtocol} · ${humanizeAlgorithm(algorithm)}` : "Skipped";
  // TLS summary — names the certificate, NEVER the secret_ref (an opaque
  // Barbican URL). Falls back to something human when the ref can't be
  // resolved (still loading, or the option list came back empty) rather than
  // printing it.
  const tlsMode = listenerOn === "add" ? tlsModeLabel(protocol) : null;
  const selectedCert = certRef
    ? serverCertificates.options.find((o) => o.secretRef === certRef)
    : undefined;
  const sniCount = sniRefs.filter((r) => r.trim()).length;
  // A blank default certificate is NOT a gap when SNI certificates alone
  // satisfy TERMINATED_HTTPS's requirement (`listenerTlsErrors` accepts
  // either) — saying "None selected" there would tell the operator something
  // false about a form that is actually valid.
  const certLabel = !certRef
    ? sniCount > 0
      ? "None (SNI only)"
      : "None selected"
    : selectedCert
      ? certificateOptionLabel(selectedCert)
      : "Selected certificate";
  const poolTlsOn = poolAvailable && poolOn === "add" && tlsAvailable && poolTlsEnabled;
  const memberVal = hmAvailable ? (realMembers.length ? `${realMembers.length} member${realMembers.length === 1 ? "" : "s"}` : "None") : "—";
  const hmVal = hmAvailable
    ? hmOn === "add"
      ? `${hmTypeLabel(hmType)} · ${hmDelay}s / ${hmTimeout}s / ×${hmRetries}`
      : "Skipped"
    : "—";

  // Topology tree — the nested LB → listener → pool → member → HM view.
  const treeRows: React.ReactNode[] = [];
  const pushTreeRow = (
    key: string,
    depth: number,
    icon: React.ReactNode,
    nodeName: string,
    meta: string,
    grp: GroupId,
    first?: boolean,
  ) =>
    treeRows.push(
      <div
        key={key}
        className={`${lb.treeRow} ${first ? lb.treeRowFirst : ""}`}
        style={{ paddingLeft: 14 + depth * 26 }}
      >
        <span className={lb.treeIcon}>{icon}</span>
        <span className={lb.treeName}>{nodeName}</span>
        {meta ? <span className={lb.treeMeta}>{meta}</span> : null}
        <span className={lb.treeSpacer} />
        <button type="button" className={lb.treeEdit} onClick={() => goTo(grp)}>
          Edit
        </button>
      </div>,
    );
  pushTreeRow("lb", 0, <LoadBalancerIcon size={17} strokeWidth={1.6} />, name || "unnamed", `VIP: ${vipLabel}`, "lb", true);
  if (listenerOn === "add") {
    pushTreeRow("listener", 1, <LbGlyph name="listener" size={17} strokeWidth={1.6} />, listenerName || "listener", `${protocol}:${port}`, "listener");
    if (poolOn === "add") {
      pushTreeRow("pool", 2, <LbGlyph name="pool" size={17} strokeWidth={1.6} />, poolName || "pool", `${poolProtocol} · ${humanizeAlgorithm(algorithm)}`, "pool");
      realMembers.forEach((m, i) =>
        pushTreeRow(
          `m${i}`,
          3,
          <LbGlyph name="member" size={17} strokeWidth={1.6} />,
          m.name || m.address,
          `${m.address}:${m.port}${ovn ? "" : ` · w${m.weight}`}`,
          "member",
        ),
      );
      if (!realMembers.length)
        treeRows.push(
          <div key="nomem" className={lb.treeEmpty} style={{ paddingLeft: 92 }}>
            No members
          </div>,
        );
      if (hmOn === "add")
        pushTreeRow(
          "hm",
          3,
          <LbGlyph name="healthMonitor" size={17} strokeWidth={1.6} />,
          "Health monitor",
          `${hmTypeLabel(hmType)} · ${hmDelay}s / ${hmTimeout}s / ×${hmRetries}`,
          "hm",
        );
    }
  }

  const summaryBody = (
    <div>
      <ReviewRow label="Name" value={name || "— (unnamed)"} danger={!!validation.loadBalancer} grp="lb" goTo={goTo} noTop />
      <ReviewRow label="Provider" value={providerLabel(provider)} grp="lb" goTo={goTo} />
      {showFlavor ? <ReviewRow label="Flavor" value={flavorName} grp="lb" goTo={goTo} /> : null}
      {showAz ? <ReviewRow label="Availability zone" value={az} grp="lb" goTo={goTo} /> : null}
      {/* Danger when the VIP is unset, the same treatment the Name row gives an
          unset required value. It is required and it has no
          value — with no network able to host one, `vipLabel` is already
          "— / —"; the flag says that is a gap rather than a formatting choice. */}
      <ReviewRow
        label="Virtual IP"
        value={vipLabel + (vipAddress ? ` · ${vipAddress}` : "")}
        danger={vipType === "network" ? !networkId || !subnetId : !portId}
        grp="lb"
        goTo={goTo}
      />
      <ReviewRow label="Listener" value={listenerVal} grp="listener" goTo={goTo} />
      {tlsMode ? <ReviewRow label="TLS" value={tlsMode} grp="listener" goTo={goTo} /> : null}
      {listenerOn === "add" && terminatesTls ? (
        <ReviewRow
          label="Certificate"
          value={certLabel}
          danger={!certRef.trim() && sniCount === 0}
          grp="listener"
          goTo={goTo}
        />
      ) : null}
      {listenerOn === "add" && terminatesTls && sniCount > 0 ? (
        <ReviewRow label="SNI certificates" value={String(sniCount)} grp="listener" goTo={goTo} />
      ) : null}
      {listenerOn === "add" && terminatesTls && clientAuth !== "NONE" ? (
        <ReviewRow label="Client authentication" value={clientAuthLabel(clientAuth)} grp="listener" goTo={goTo} />
      ) : null}
      <ReviewRow label="Pool" value={poolVal} grp="pool" goTo={goTo} />
      {poolTlsOn ? <ReviewRow label="Encryption to members" value="On" grp="pool" goTo={goTo} /> : null}
      <ReviewRow label="Members" value={memberVal} grp="member" goTo={goTo} />
      <ReviewRow label="Health monitor" value={hmVal} grp="hm" goTo={goTo} />
      <ReviewRow label="Admin state" value={adminUp ? "Enabled" : "Disabled"} grp="lb" goTo={goTo} />
      {/* CHIPS, not a joined string: joining re-encodes a set the editor just
          decoded, and a tag may contain a space. */}
      {tags.length ? <ReviewRow label="Tags" value={<TagList tags={tags} />} grp="lb" goTo={goTo} /> : null}
      {desc ? <ReviewRow label="Description" value={desc} grp="lb" goTo={goTo} /> : null}
      <div className={lb.treeLabel}>Topology</div>
      <div className={lb.tree}>{treeRows}</div>
    </div>
  );

  /* -------------------------------- assemble ------------------------------- */
  const providerNote = ovn ? (
    <div style={{ marginBottom: 18 }}>
      <InfoNote tone="info">
        <strong style={{ fontWeight: 600 }}>OVN provider: Layer 4 only.</strong> Listeners support
        TCP and UDP, pools use source-IP-port balancing, and health monitors support TCP and
        UDP-CONNECT. Listener tuning, session persistence, member weights, and application-layer
        health checks aren’t available.
      </InfoNote>
    </div>
  ) : null;

  const sections: CreateSection[] = [
    {
      id: "lb",
      label: "Load balancer",
      subtitle: `${name || "unnamed"} · ${providerLabel(provider)}`,
      icon: <LoadBalancerIcon size={19} strokeWidth={1.6} />,
      railDescription: providerLabel(provider),
      collapsible: true,
      error: err("lb"),
      body: lbBody,
    },
    {
      id: "listener",
      label: "Listener",
      subtitle: listenerOn === "add" ? `${protocol}:${port}` : "Skipped",
      // One listener glyph for every protocol: the L4 radio glyph, HTTP
      // included — no globe+lock split.
      icon: <LbGlyph name="listener" size={19} strokeWidth={1.6} />,
      railDescription: listenerOn === "add" ? `${protocol}:${port}` : "Skipped",
      collapsible: true,
      error: err("listener"),
      body: listenerBody,
    },
    {
      id: "pool",
      label: "Pool",
      subtitle: !poolAvailable ? "—" : poolOn === "add" ? `${poolProtocol} · ${humanizeAlgorithm(algorithm)}` : "Skipped",
      icon: <LbGlyph name="pool" size={19} strokeWidth={1.6} />,
      railDescription: !poolAvailable ? "—" : poolOn === "add" ? humanizeAlgorithm(algorithm) : "Skipped",
      collapsible: true,
      error: err("pool"),
      body: poolBody,
    },
    {
      id: "member",
      label: "Members",
      subtitle: hmAvailable ? `${realMembers.length} member${realMembers.length === 1 ? "" : "s"}` : "—",
      icon: <LbGlyph name="member" size={19} strokeWidth={1.6} />,
      railDescription: hmAvailable ? `${realMembers.length} member${realMembers.length === 1 ? "" : "s"}` : "—",
      collapsible: true,
      error: err("member"),
      body: memberBody,
    },
    {
      id: "hm",
      label: "Health monitor",
      subtitle: hmAvailable ? (hmOn === "add" ? hmTypeLabel(hmType) : "Skipped") : "—",
      icon: <LbGlyph name="healthMonitor" size={19} strokeWidth={1.6} />,
      railDescription: hmAvailable ? (hmOn === "add" ? hmTypeLabel(hmType) : "Skipped") : "—",
      collapsible: true,
      error: err("hm"),
      body: hmBody,
    },
    {
      id: "summary",
      label: "Summary",
      subtitle: "the tree created in one request",
      icon: <LbGlyph name="summary" size={19} strokeWidth={1.6} />,
      collapsible: true,
      body: summaryBody,
    },
  ];

  // Footer footprint — the Octavia tree this one request will create. Provider
  // is not here: it is already stated in the page banner above the sections,
  // and it is a choice, not a quantity. The health monitor is not here either —
  // "0 health monitors" is a worse sentence than the Summary's own row.
  const listenerN = listenerOn === "add" ? 1 : 0;
  const poolN = poolAvailable && poolOn === "add" ? 1 : 0;
  const memberN = hmAvailable ? realMembers.length : 0;
  const footprint = (
    <CreateFootprint
      metrics={[
        countMetric(listenerN, "listener"),
        countMetric(poolN, "pool"),
        countMetric(memberN, "member"),
      ]}
    />
  );

  return (
    <>
      <CreateShell
        backHref="/load-balancers"
        backLabel="Load Balancers"
        title="Create Load Balancer"
        sections={sections}
        open={open}
        onOpenChange={(id, isOpen) => setOpen((o) => ({ ...o, [id]: isOpen }))}
        footprint={footprint}
        banner={providerNote}
        ctaLabel="Create load balancer"
        onSubmit={launch}
      />
      {/* Always mounted, driven by `open` — see the import hooks. */}
      <ImportCertificateDialog {...listenerImportDialogProps} />
      <ImportCertificateDialog {...poolImportDialogProps} />
    </>
  );
}
