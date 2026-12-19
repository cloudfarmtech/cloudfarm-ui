"use client";

/**
 * load-balancers-detail-dialogs.tsx — dialog components for the Load
 * Balancer detail screen (Edit load balancer, Add/Edit listener, pool,
 * member, health monitor, L7 policy).
 *
 * All six are `FormDialog` field schemas: the dialog owns the chrome, the column grid, the
 * required marks and the per-field errors; this file only says which fields exist, when
 * they are revealed, and what the submit sends.
 */

import * as React from "react";

import {
  type ListenerValues,
  type PoolValues,
  type MemberValues,
  type HealthMonitorValues,
  type L7PolicyValues,
  type L7RuleValues,
} from "@/hooks/use-load-balancer-detail-actions";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Select } from "@/components/ui/select";
import {
  FormDialog,
  type FormDialogField,
  type FormDialogGroup,
} from "@/components/patterns/FormDialog";
import { CertificatePicker } from "@/components/patterns/CertificatePicker";
import { ImportCertificateDialog } from "@/app/[type]/_components/ImportCertificateDialog";
import {
  SniCertificateList,
  TlsVersionField,
  AlpnField,
  useListenerCertificateImport,
  usePoolCertificateImport,
} from "@/components/patterns/TlsCertificateFields";
import {
  isValidExpectedCodes,
  isValidMaxRetries,
  isValidPort,
  isValidUrlPath,
  isValidWeight,
} from "@/app/[type]/[id]/_lib/lb-field-bounds";
import { useFormDialogSubmit } from "@/app/[type]/[id]/_lib/use-form-dialog-submit";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { VERBS } from "@/lib/notifications";
import { integerError } from "@/lib/validation/field-rules";
import {
  listenerTerminatesTls,
  listenerTlsErrors,
  poolTlsErrors,
  tlsOffloadAvailable,
} from "@/app/[type]/new/_lib/lb-tls-rules";
import {
  TLS_VERSION_DEFAULT,
  ALPN_PROTOCOL_VALUES,
  type ClientAuthentication,
  type TlsVersion,
} from "@/lib/openstack/octavia";
import {
  type LoadBalancerDetailView,
  type LbListener,
  type LbPool,
  type LbMember,
  type LbHealthMonitor,
  type LbL7Policy,
  type LbL7Rule,
  type SubnetOption,
} from "./load-balancers-detail-view";
import { IP_RE, ruleCompareOptions, ruleNeedsKey, ruleTypeLabel, compareTypeLabel } from "./load-balancers-detail-cells";
import { fieldVisibility } from "@/app/[type]/new/_lib/lb-create-options";
import {
  deriveMemberSubnetId,
  memberFamilyError,
  memberSubnetPicker,
  type SubnetIdsByAddress,
} from "@/app/[type]/[id]/_lib/lb-member-subnet";

/** A numeric field's value for the bound predicates: `NaN` for blank or for anything
 *  `integerError` refuses, so `abc`, `1.5` and `1e2` never reach a predicate as 0, 1
 *  or 100. Every numeric field here is `numeric` (text + inputMode), never
 *  `type="number"`: the native number input drops `abc` before React sees it, and
 *  `Number("")` is 0 — a legal member weight that drains the member. */
function wholeValue(raw: string): number {
  return raw.trim() && !integerError(raw, "Value") ? Number(raw) : Number.NaN;
}

/** Admin state is the same field everywhere — one slot, one label, one aria name. */
function adminStateField(checked: boolean, onToggle: () => void): FormDialogField {
  return {
    label: "Admin state",
    span: 2,
    control: (
      <Switch
        aria-label="Admin state"
        checked={checked}
        onChange={onToggle}
        label={checked ? "Enabled" : "Disabled"}
      />
    ),
  };
}

export function EditLoadBalancerDialog(props: {
  view: LoadBalancerDetailView;
  open: boolean;
  onClose: () => void;
  onSubmit: (v: { name: string; description: string; adminStateUp: boolean }) => void;
}) {
  const resetKey = useDialogResetKey(props.open);
  return <EditLoadBalancerDialogBody key={resetKey} {...props} />;
}

function EditLoadBalancerDialogBody({
  view, open, onClose, onSubmit,
}: {
  view: LoadBalancerDetailView;
  open: boolean;
  onClose: () => void;
  onSubmit: (v: { name: string; description: string; adminStateUp: boolean }) => void;
}) {
  const [name, setName] = React.useState(view.name);
  const [desc, setDesc] = React.useState(view.description);
  const [adminUp, setAdminUp] = React.useState(view.adminStateUp);
  const canSubmit = name.trim().length > 0;
  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.edit}
      resourceType="load-balancers"
      size="narrow"
      submit={{ disabled: !canSubmit }}
      onSubmit={() => onSubmit({ name: name.trim(), description: desc, adminStateUp: adminUp })}
      groups={[
        {
          columns: 1,
          fields: [
            {
              id: "cf-lb-name",
              label: "Name",
              required: true,
              control: <Input id="cf-lb-name" value={name} onChange={(e) => setName(e.target.value)} />,
            },
            {
              id: "cf-lb-desc",
              label: "Description",
              control: <Textarea id="cf-lb-desc" rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} />,
            },
            {
              label: "Admin state",
              control: (
                <Switch
                  aria-label="Admin state"
                  checked={adminUp}
                  onChange={() => setAdminUp((s) => !s)}
                  label={adminUp ? "Enabled" : "Disabled"}
                />
              ),
            },
          ],
        },
      ]}
    />
  );
}

/**
 * Octavia refuses to leave a terminating listener with no certificate at all, so this is the
 * reason stated on whichever remove/clear control that refusal holds closed.
 */
const LISTENER_LAST_CERTIFICATE_REASON =
  "A terminating listener keeps at least one certificate. Point this at another one, or add an SNI certificate first.";

/**
 * A listener's protocol is fixed at creation; nothing here can turn TLS termination back off.
 */
const TERMINATED_HTTPS_LOCKED_VALUE = "HTTPS with TLS termination";
const TERMINATED_HTTPS_LOCKED_HINT =
  "A listener keeps the protocol it was created with. To stop terminating TLS, delete this listener and create another.";

/**
 * Footer note — the one fact none of the TLS group's controls can carry themselves: replacing
 * or removing a certificate does not delete it. Says only that: not what a certificate is
 * (that is `ViewCertificateDialog`'s `REPLACE_NOTE`, a different fact on a different surface),
 * and never "container".
 */
const CERTIFICATE_REPLACED_NOTE =
  "Replacing or removing a certificate here doesn’t delete it. It stays under Secrets.";

export function ListenerDialog(props: {
  isOvn: boolean;
  editing: LbListener | null;
  open: boolean;
  onClose: () => void;
  onSubmit: (v: ListenerValues) => unknown;
}) {
  // Reused per row without necessarily closing (a different row's Edit) — the
  // key folds in the target's id, not just the open edge.
  const resetKey = useDialogResetKey(props.open, props.editing?.id);
  return <ListenerDialogBody key={resetKey} {...props} />;
}

function ListenerDialogBody({
  isOvn, editing, open, onClose, onSubmit,
}: {
  isOvn: boolean;
  editing: LbListener | null;
  open: boolean;
  onClose: () => void;
  onSubmit: (v: ListenerValues) => unknown;
}) {
  // TERMINATED_HTTPS terminates TLS at the balancer and needs a certificate;
  // HTTPS passes encrypted traffic through and does not. OVN can do neither —
  // its driver accepts TCP, UDP and SCTP only.
  const protocols = isOvn
    ? (["TCP", "UDP", "SCTP"] as const)
    // SCTP is offered here as in the create form, so a protocol choosable at creation can
    // also be added to an existing load balancer.
    : (["HTTP", "HTTPS", "TERMINATED_HTTPS", "TCP", "UDP", "SCTP"] as const);
  const [name, setName] = React.useState(editing?.name ?? "");
  const [protocol, setProtocol] = React.useState<string>(editing?.protocol ?? (isOvn ? "TCP" : "HTTPS"));
  const [port, setPort] = React.useState(String(editing?.port ?? 443));
  const [connLimit, setConnLimit] = React.useState(
    editing?.connectionLimit != null ? String(editing.connectionLimit) : "",
  );
  const [allowedCidrs, setAllowedCidrs] = React.useState(() => (editing?.allowedCidrs ?? []).join(", "));
  // Kept as strings so "empty" stays distinguishable from 0: an empty timeout
  // means "the deployment's default", which is not the same request as 0 ms.
  const [tClient, setTClient] = React.useState(
    editing?.timeoutClientData != null ? String(editing.timeoutClientData) : "",
  );
  const [tInspect, setTInspect] = React.useState(
    editing?.timeoutTcpInspect != null ? String(editing.timeoutTcpInspect) : "",
  );
  const [tConnect, setTConnect] = React.useState(
    editing?.timeoutMemberConnect != null ? String(editing.timeoutMemberConnect) : "",
  );
  const [tData, setTData] = React.useState(
    editing?.timeoutMemberData != null ? String(editing.timeoutMemberData) : "",
  );
  const [adminUp, setAdminUp] = React.useState(editing?.adminStateUp ?? true);
  const vis = fieldVisibility(isOvn ? "ovn" : "amphora");

  const [certRef, setCertRef] = React.useState(editing?.defaultCertificateRef ?? "");
  const [sniRefs, setSniRefs] = React.useState<string[]>(editing?.sniCertificateRefs ?? []);
  const [clientAuth, setClientAuth] = React.useState<ClientAuthentication>(
    editing?.clientAuthentication ?? "NONE",
  );
  const [clientCaRef, setClientCaRef] = React.useState(editing?.clientCaRef ?? "");
  const [crlRef, setCrlRef] = React.useState(editing?.crlRef ?? "");
  const [ciphers, setCiphers] = React.useState(editing?.tlsCiphers ?? "");
  const [versions, setVersions] = React.useState<TlsVersion[]>(
    editing?.tlsVersions?.length ? editing.tlsVersions : [...TLS_VERSION_DEFAULT],
  );
  const [alpn, setAlpn] = React.useState<string[]>(
    editing?.alpnProtocols?.length ? editing.alpnProtocols : [...ALPN_PROTOCOL_VALUES],
  );
  // Target state, dialog role and ref routing all live in the shared hook —
  // see `useListenerCertificateImport`.
  const certificateImport = useListenerCertificateImport({
    onDefault: setCertRef,
    onSni: (secretRef) => setSniRefs((refs) => [...refs, secretRef]),
    onClientCa: setClientCaRef,
    onCrl: setCrlRef,
  });

  const terminatesTls = listenerTerminatesTls(protocol);
  const tlsInput = {
    protocol,
    provider: isOvn ? ("ovn" as const) : ("amphora" as const),
    defaultCertificateRef: certRef,
    sniCertificateRefs: sniRefs,
    clientAuthentication: clientAuth,
    clientCaRef,
    crlRef,
    tlsCiphers: ciphers,
    tlsVersions: versions,
    alpnProtocols: alpn,
  };
  const tlsErrors = listenerTlsErrors(tlsInput);

  // Octavia allows removing the default certificate while an SNI certificate
  // remains, and the reverse — so the hold is computed from the OTHER field,
  // never fixed per field, and refuses only the pick that would leave a
  // terminating listener with none at all.
  const totalCertificates = (certRef ? 1 : 0) + sniRefs.length;
  const holdDefaultRemove =
    certRef && totalCertificates <= 1 ? LISTENER_LAST_CERTIFICATE_REASON : undefined;
  const holdSniRemove =
    !certRef && sniRefs.length <= 1 ? LISTENER_LAST_CERTIFICATE_REASON : undefined;

  /* A rejected submit stays open and shows the verbatim fault, so correcting one digit
     does not mean retyping the form; the dialog closes only on success. */
  const dlg = useFormDialogSubmit(onClose, open);
  const submitValues = (v: ListenerValues) => dlg.submit(() => onSubmit(v));

  // Blank is valid for all five — it means the deployment's default — so only a
  // value that is not a whole number is refused. The bounds are Octavia's to state.
  const tuningErrors = vis.listenerAdvanced
    ? {
        connLimit: integerError(connLimit, "Connection limit"),
        tClient: integerError(tClient, "Client data timeout"),
        tInspect: integerError(tInspect, "TCP inspect timeout"),
        tConnect: integerError(tConnect, "Member connect timeout"),
        tData: integerError(tData, "Member data timeout"),
      }
    : {};
  const portError = integerError(port, "Port");
  const canSubmit =
    name.trim().length > 0 &&
    isValidPort(wholeValue(port)) &&
    Object.values(tuningErrors).every((e) => !e) &&
    (!terminatesTls || Object.keys(tlsErrors).length === 0);

  const fields: FormDialogField[] = [
    {
      id: "cf-lsn-name",
      label: "Name",
      required: true,
      span: 2,
      control: <Input id="cf-lsn-name" value={name} onChange={(e) => setName(e.target.value)} />,
    },
    editing && terminatesTls
      ? {
          id: "cf-lsn-proto",
          label: "Protocol",
          locked: true,
          value: TERMINATED_HTTPS_LOCKED_VALUE,
          hint: TERMINATED_HTTPS_LOCKED_HINT,
        }
      : {
          id: "cf-lsn-proto",
          label: "Protocol",
          control: (
            <Select id="cf-lsn-proto" value={protocol} disabled={!!editing} onChange={(e) => setProtocol(e.target.value)}>
              {/* The create form spells this one out; showing the raw enum here would make the
                  same option read as two different things. */}
              {protocols.map((p) => (
                <option key={p} value={p}>
                  {p === "TERMINATED_HTTPS" ? "HTTPS (with TLS termination)" : p}
                </option>
              ))}
            </Select>
          ),
        },
    {
      id: "cf-lsn-port",
      label: "Port",
      error: portError,
      control: <Input id="cf-lsn-port" numeric disabled={!!editing} value={port} onChange={(e) => setPort(e.target.value)} />,
    },
  ];
  if (editing) fields.push(adminStateField(adminUp, () => setAdminUp((s) => !s)));

  // Listener tuning is amphora-only, and OVN refuses it in two different ways:
  // `allowed_cidrs` raises UnsupportedOptionError (a 501 that fails the whole
  // submit), while `connection_limit` and the four timeouts are accepted by the
  // API and then discarded — the driver's listener request carries only
  // protocol, port, default pool and admin state. So an OVN listener never
  // carries the group at all, matching the create wizard.
  const advFields: FormDialogField[] = vis.listenerAdvanced
    ? [
        {
          id: "cf-lsn-limit",
          label: "Connection limit",
          span: 2,
          error: tuningErrors.connLimit,
          control: <Input id="cf-lsn-limit" numeric placeholder="Unlimited" value={connLimit} onChange={(e) => setConnLimit(e.target.value)} />,
        },
        {
          id: "cf-lsn-t-client",
          label: "Client data timeout (ms)",
          error: tuningErrors.tClient,
          control: <Input id="cf-lsn-t-client" numeric value={tClient} onChange={(e) => setTClient(e.target.value)} />,
        },
        {
          id: "cf-lsn-t-inspect",
          label: "TCP inspect timeout (ms)",
          error: tuningErrors.tInspect,
          control: <Input id="cf-lsn-t-inspect" numeric value={tInspect} onChange={(e) => setTInspect(e.target.value)} />,
        },
        {
          id: "cf-lsn-t-connect",
          label: "Member connect timeout (ms)",
          error: tuningErrors.tConnect,
          control: <Input id="cf-lsn-t-connect" numeric value={tConnect} onChange={(e) => setTConnect(e.target.value)} />,
        },
        {
          id: "cf-lsn-t-data",
          label: "Member data timeout (ms)",
          error: tuningErrors.tData,
          control: <Input id="cf-lsn-t-data" numeric value={tData} onChange={(e) => setTData(e.target.value)} />,
        },
        {
          id: "cf-lsn-cidrs",
          label: "Allowed source CIDRs",
          span: 2,
          control: (
            <Textarea
              id="cf-lsn-cidrs"
              rows={2}
              value={allowedCidrs}
              placeholder="Blank allows all · e.g. 10.0.0.0/8, 192.168.1.0/24"
              onChange={(e) => setAllowedCidrs(e.target.value)}
            />
          ),
        },
      ]
    : [];

  // Absent (not merely collapsed) unless the listener actually terminates
  // TLS — a HTTP/TCP listener has nothing here to configure at all.
  // The certificate fields, titled "Certificates".
  const certificateFields: FormDialogField[] = terminatesTls
    ? [
        {
          id: "cf-lsn-cert",
          label: "Certificate",
          required: true,
          span: 2,
          error: tlsErrors.tlsCertificate,
          // No hold's reason repeated when there is no hold — `hint` only
          // carries the refusal, never the field's ordinary guidance.
          hint: holdDefaultRemove,
          control: (
            <CertificatePicker
              id="cf-lsn-cert"
              role="server"
              value={certRef}
              onChange={setCertRef}
              onImport={() => certificateImport.open({ field: "default" })}
              removeDisabledReason={holdDefaultRemove}
            />
          ),
        },
        {
          id: "cf-lsn-sni",
          label: "SNI certificates",
          span: 2,
          // No hint, as on the create page's copy of the same field, so the two keep saying
          // the same thing.
          control: (
            <SniCertificateList
              id="cf-lsn-sni"
              refs={sniRefs}
              onChange={setSniRefs}
              onImport={() => certificateImport.open({ field: "sni" })}
              removeDisabledReason={holdSniRemove}
            />
          ),
        },
      ]
    : [];

  // TLS negotiation settings, separate from the certificate fields.
  const tlsFields: FormDialogField[] = terminatesTls
    ? [
        {
          id: "cf-lsn-tls-versions",
          label: "TLS versions",
          span: 2,
          error: tlsErrors.tlsVersions,
          control: (
            <TlsVersionField value={versions} onChange={setVersions} />
          ),
        },
        {
          id: "cf-lsn-alpn",
          label: "ALPN protocols",
          span: 2,
          error: tlsErrors.tlsAlpn,
          control: <AlpnField value={alpn} onChange={setAlpn} />,
        },
        {
          id: "cf-lsn-ciphers",
          label: "Cipher list",
          span: 2,
          hint: "Blank uses the deployment’s default suite.",
          error: tlsErrors.tlsCiphers,
          control: (
            <Textarea
              id="cf-lsn-ciphers"
              rows={2}
              value={ciphers}
              placeholder="Default suite"
              onChange={(e) => setCiphers(e.target.value)}
            />
          ),
        },
      ]
    : [];

  // Client authentication — a collapsible group: open on mount whenever the listener already
  // asks for a client certificate, collapsed otherwise.
  const clientAuthFields: FormDialogField[] = terminatesTls
    ? [
        {
          id: "cf-lsn-client-auth",
          label: "Client authentication",
          control: (
            <Select
              id="cf-lsn-client-auth"
              value={clientAuth}
              onChange={(e) => setClientAuth(e.target.value as ClientAuthentication)}
            >
              <option value="NONE">Not required</option>
              <option value="OPTIONAL">Optional</option>
              <option value="MANDATORY">Required</option>
            </Select>
          ),
        },
        {
          id: "cf-lsn-client-ca",
          label: "Client certificate authority",
          hint: "Clients must present a certificate this authority signed.",
          error: tlsErrors.tlsClientCa,
          control: (
            <CertificatePicker
              id="cf-lsn-client-ca"
              role="ca"
              value={clientCaRef}
              onChange={setClientCaRef}
              onImport={() => certificateImport.open({ field: "clientCa" })}
              placeholder="None"
            />
          ),
        },
        {
          id: "cf-lsn-crl",
          label: "Revocation list",
          span: 2,
          // The import dialog's `"ca"` mode identifies a certificate or a revocation list by
          // parsing (`use-import-certificate.ts`), so a `-----BEGIN X509 CRL-----` block can
          // be imported here.
          error: tlsErrors.tlsCrl,
          control: (
            <CertificatePicker
              id="cf-lsn-crl"
              role="ca"
              value={crlRef}
              onChange={setCrlRef}
              onImport={() => certificateImport.open({ field: "crl" })}
              placeholder="None"
            />
          ),
        },
      ]
    : [];

  const groups: FormDialogGroup[] = [
    { columns: 2, fields },
    ...(certificateFields.length
      ? [{ title: "Certificates", ariaGroup: true, columns: 2 as const, fields: certificateFields }]
      : []),
    ...(tlsFields.length
      ? [{ title: "TLS", ariaGroup: true, columns: 2 as const, fields: tlsFields }]
      : []),
    ...(clientAuthFields.length
      ? [
          {
            title: "Client authentication",
            collapsible: true as const,
            // Open whenever there is a set value to show — `clientAuth` alone would miss a
            // listener on `NONE` with a stored client CA or revocation list, so a set value
            // never hides behind a collapsed disclosure.
            defaultOpen: clientAuth !== "NONE" || !!clientCaRef || !!crlRef,
            columns: 2 as const,
            fields: clientAuthFields,
          },
        ]
      : []),
    ...(advFields.length
      ? [
          // The tuning set is a disclosure, collapsed by default, so the dialog opens on the
          // fields a listener actually needs.
          {
            title: "Advanced",
            collapsible: true,
            defaultOpen: false,
            columns: 2 as const,
            fields: advFields,
          },
        ]
      : []),
  ];

  return (
    <>
      <FormDialog
        open={open}
        onOpenChange={(o) => { if (!o) onClose(); }}
        verb={editing ? VERBS.edit : VERBS.add}
        resourceType="Listener"
        size="standard"
        // Edit only — a brand-new listener has no prior certificate to imply is gone.
        note={editing && terminatesTls ? CERTIFICATE_REPLACED_NOTE : undefined}
        noteTone="info"
        submit={{ disabled: !canSubmit }}
        keepOpenOnSubmit
        pending={dlg.pending}
        error={dlg.error}
        onSubmit={() => {
          const cidrs = allowedCidrs.split(/[\s,]+/).map((c) => c.trim()).filter(Boolean);
          const ms = (s: string) => (s.trim() ? Number(s) : null);
          submitValues({
            name: name.trim(),
            protocol: protocol as ListenerValues["protocol"],
            port: Number(port),
            connectionLimit: connLimit.trim() ? Number(connLimit) : null,
            allowedCidrs: cidrs,
            timeoutClientData: ms(tClient),
            timeoutTcpInspect: ms(tInspect),
            timeoutMemberConnect: ms(tConnect),
            timeoutMemberData: ms(tData),
            adminStateUp: adminUp,
            tls: terminatesTls
              ? {
                  defaultCertificateRef: certRef,
                  sniCertificateRefs: sniRefs,
                  clientAuthentication: clientAuth,
                  clientCaRef,
                  crlRef,
                  tlsCiphers: ciphers,
                  tlsVersions: versions,
                  alpnProtocols: alpn,
                }
              : null,
          });
        }}
        groups={groups}
      />
      {/* Always mounted, driven by `open` — see `useListenerCertificateImport`. */}
      <ImportCertificateDialog {...certificateImport.dialogProps} />
    </>
  );
}

export function PoolDialog(props: {
  isOvn: boolean;
  editing: LbPool | null;
  open: boolean;
  onClose: () => void;
  onSubmit: (v: PoolValues) => unknown;
}) {
  const resetKey = useDialogResetKey(props.open, props.editing?.id);
  return <PoolDialogBody key={resetKey} {...props} />;
}

function PoolDialogBody({
  isOvn, editing, open, onClose, onSubmit,
}: {
  isOvn: boolean;
  editing: LbPool | null;
  open: boolean;
  onClose: () => void;
  onSubmit: (v: PoolValues) => unknown;
}) {
  const protocols = isOvn ? (["TCP", "UDP", "SCTP"] as const) : (["HTTP", "HTTPS", "TCP", "PROXY", "UDP"] as const);
  const algorithms = isOvn
    ? ([["SOURCE_IP_PORT", "Source IP + port"]] as const)
    : ([["ROUND_ROBIN", "Round robin"], ["LEAST_CONNECTIONS", "Least connections"], ["SOURCE_IP", "Source IP"]] as const);
  const [name, setName] = React.useState(editing?.name ?? "");
  const [protocol, setProtocol] = React.useState<string>(editing?.protocol || (isOvn ? "TCP" : "HTTP"));
  const [algorithm, setAlgorithm] = React.useState<string>(
    editing?.algorithm || (isOvn ? "SOURCE_IP_PORT" : "ROUND_ROBIN"),
  );
  const [persistence, setPersistence] = React.useState(editing?.sessionPersistence ?? "NONE");
  const [cookieName, setCookieName] = React.useState(editing?.sessionPersistenceCookieName ?? "");
  const [adminUp, setAdminUp] = React.useState(editing?.adminStateUp ?? true);
  const vis = fieldVisibility(isOvn ? "ovn" : "amphora");

  // OVN's driver accepts TCP, UDP and SCTP only and cannot re-encrypt to a
  // member — the whole group is absent there, not merely emptied.
  const poolTlsAvailable = tlsOffloadAvailable(isOvn ? "ovn" : "amphora");
  const [tlsEnabled, setTlsEnabled] = React.useState(editing?.tlsEnabled ?? false);
  const [tlsCertRef, setTlsCertRef] = React.useState(editing?.tlsCertificateRef ?? "");
  const [tlsCaRef, setTlsCaRef] = React.useState(editing?.caRef ?? "");
  const [tlsCrlRef, setTlsCrlRef] = React.useState(editing?.crlRef ?? "");
  const [tlsCiphers, setTlsCiphers] = React.useState(editing?.tlsCiphers ?? "");
  const [tlsVersions, setTlsVersions] = React.useState<TlsVersion[]>(
    editing?.tlsVersions?.length ? editing.tlsVersions : [...TLS_VERSION_DEFAULT],
  );
  const [tlsAlpn, setTlsAlpn] = React.useState<string[]>(
    editing?.alpnProtocols?.length ? editing.alpnProtocols : [...ALPN_PROTOCOL_VALUES],
  );
  // Target state, dialog role and ref routing live in the shared hook — see
  // `usePoolCertificateImport`.
  const certificateImport = usePoolCertificateImport({
    onCertificate: setTlsCertRef,
    onCa: setTlsCaRef,
    onCrl: setTlsCrlRef,
  });

  const tlsErrors = poolTlsErrors({
    enabled: tlsEnabled,
    caRef: tlsCaRef,
    crlRef: tlsCrlRef,
    tlsCiphers,
    tlsVersions,
    alpnProtocols: tlsAlpn,
  });

  /* A rejected submit stays open and shows the verbatim fault, so correcting one digit
     does not mean retyping the form; the dialog closes only on success. */
  const dlg = useFormDialogSubmit(onClose, open);
  const submitValues = (v: PoolValues) => dlg.submit(() => onSubmit(v));

  const canSubmit =
    name.trim().length > 0 &&
    (persistence !== "APP_COOKIE" || cookieName.trim().length > 0) &&
    (!tlsEnabled || Object.keys(tlsErrors).length === 0);

  const fields: FormDialogField[] = [
    {
      id: "cf-pool-name",
      label: "Name",
      required: true,
      span: 2,
      control: <Input id="cf-pool-name" value={name} onChange={(e) => setName(e.target.value)} />,
    },
    {
      id: "cf-pool-proto",
      label: "Protocol",
      control: (
        <Select id="cf-pool-proto" value={protocol} disabled={!!editing} onChange={(e) => setProtocol(e.target.value)}>
          {protocols.map((p) => <option key={p} value={p}>{p}</option>)}
        </Select>
      ),
    },
    {
      id: "cf-pool-algo",
      label: "Algorithm",
      control: (
        <Select id="cf-pool-algo" value={algorithm} onChange={(e) => setAlgorithm(e.target.value)}>
          {algorithms.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </Select>
      ),
    },
  ];
  // Session persistence is an amphora-only capability; OVN pools never show it.
  if (vis.sessionPersistence) {
    fields.push({
      id: "cf-pool-persist",
      label: "Session persistence",
      span: 2,
      control: (
        <Select id="cf-pool-persist" value={persistence} onChange={(e) => setPersistence(e.target.value)}>
          <option value="NONE">None</option>
          <option value="SOURCE_IP">Source IP</option>
          <option value="HTTP_COOKIE">HTTP cookie</option>
          <option value="APP_COOKIE">App cookie</option>
        </Select>
      ),
    });
    if (persistence === "APP_COOKIE") {
      fields.push({
        id: "cf-pool-cookie",
        label: "App cookie name",
        required: true,
        span: 2,
        control: <Input id="cf-pool-cookie" value={cookieName} placeholder="SESSIONID" onChange={(e) => setCookieName(e.target.value)} />,
      });
    }
  }
  if (editing) fields.push(adminStateField(adminUp, () => setAdminUp((s) => !s)));

  // The switch is always present (when the pool's protocol can re-encrypt at
  // all); every row below it renders only while re-encryption is on. Octavia's
  // pool controller needs neither a client certificate nor a pinned CA to
  // re-encrypt — only the CRL has a prerequisite, and that is reported below,
  // not demanded here as a required field (a client rule stricter than the
  // backend would refuse what Octavia accepts).
  const tlsFields: FormDialogField[] = poolTlsAvailable
    ? [
        {
          id: "cf-pool-tls",
          label: "Encrypt traffic to members",
          span: 2,
          control: (
            <Switch
              id="cf-pool-tls"
              aria-label="Encrypt traffic to members"
              checked={tlsEnabled}
              onChange={() => setTlsEnabled((s) => !s)}
              label={tlsEnabled ? "Enabled" : "Disabled"}
            />
          ),
        },
        ...(tlsEnabled
          ? ([
              {
                id: "cf-pool-tls-cert",
                label: "Client certificate",
                span: 2,
                control: (
                  <CertificatePicker
                    id="cf-pool-tls-cert"
                    role="server"
                    value={tlsCertRef}
                    onChange={setTlsCertRef}
                    onImport={() => certificateImport.open("certificate")}
                    placeholder="None"
                  />
                ),
              },
              {
                id: "cf-pool-tls-ca",
                label: "Member certificate authority",
                span: 2,
                control: (
                  <CertificatePicker
                    id="cf-pool-tls-ca"
                    role="ca"
                    value={tlsCaRef}
                    onChange={setTlsCaRef}
                    onImport={() => certificateImport.open("ca")}
                    placeholder="None"
                  />
                ),
              },
              {
                id: "cf-pool-tls-crl",
                label: "Revocation list",
                span: 2,
                // Import is offered for the same reason as the listener's own Revocation list
                // field (see `cf-lsn-crl`).
                error: tlsErrors.poolTlsCrl,
                control: (
                  <CertificatePicker
                    id="cf-pool-tls-crl"
                    role="ca"
                    value={tlsCrlRef}
                    onChange={setTlsCrlRef}
                    onImport={() => certificateImport.open("crl")}
                    placeholder="None"
                  />
                ),
              },
              {
                id: "cf-pool-tls-versions",
                label: "TLS versions",
                span: 2,
                error: tlsErrors.poolTlsVersions,
                control: (
                  <TlsVersionField value={tlsVersions} onChange={setTlsVersions} />
                ),
              },
              {
                id: "cf-pool-alpn",
                label: "ALPN protocols",
                span: 2,
                error: tlsErrors.poolTlsAlpn,
                control: <AlpnField value={tlsAlpn} onChange={setTlsAlpn} />,
              },
              {
                id: "cf-pool-ciphers",
                label: "Cipher list",
                span: 2,
                hint: "Blank uses the deployment’s default suite.",
                error: tlsErrors.poolTlsCiphers,
                control: (
                  <Textarea
                    id="cf-pool-ciphers"
                    rows={2}
                    value={tlsCiphers}
                    placeholder="Default suite"
                    onChange={(e) => setTlsCiphers(e.target.value)}
                  />
                ),
              },
            ] satisfies FormDialogField[])
          : []),
      ]
    : [];

  // For Add, nothing is "currently on" yet, so the disclosure opens so the
  // switch itself is reachable. For Edit, it follows the pool's existing
  // setting: already-on stays visible, already-off stays collapsed (its
  // header is still there to expand).
  const tlsGroupOpen = editing ? Boolean(editing.tlsEnabled) : true;

  const groups: FormDialogGroup[] = [
    { columns: 2, fields },
    ...(poolTlsAvailable
      ? [
          {
            title: "Encryption to members",
            ariaGroup: true,
            collapsible: true as const,
            defaultOpen: tlsGroupOpen,
            columns: 2 as const,
            fields: tlsFields,
          },
        ]
      : []),
  ];

  return (
    <>
      <FormDialog
        open={open}
        onOpenChange={(o) => { if (!o) onClose(); }}
        verb={editing ? VERBS.edit : VERBS.add}
        resourceType="Pool"
        size="standard"
        submit={{ disabled: !canSubmit }}
        keepOpenOnSubmit
        pending={dlg.pending}
        error={dlg.error}
        onSubmit={() =>
          submitValues({
            name: name.trim(),
            protocol: protocol as PoolValues["protocol"],
            algorithm: algorithm as PoolValues["algorithm"],
            sessionPersistence: persistence === "NONE" ? null : persistence,
            cookieName: persistence === "APP_COOKIE" ? cookieName.trim() : "",
            adminStateUp: adminUp,
            // `null` only when the pool's protocol cannot re-encrypt at all
            // (OVN); otherwise always an object, even with re-encryption off —
            // `poolTlsPatch` reads `tls.enabled` to decide whether to clear the
            // three refs, and a `null` here would skip that clearing entirely.
            tls: poolTlsAvailable
              ? {
                  enabled: tlsEnabled,
                  certificateRef: tlsCertRef,
                  caRef: tlsCaRef,
                  crlRef: tlsCrlRef,
                  tlsCiphers,
                  tlsVersions,
                  alpnProtocols: tlsAlpn,
                }
              : null,
          })
        }
        groups={groups}
      />
      {/* Always mounted, driven by `open` — see `usePoolCertificateImport`. */}
      <ImportCertificateDialog {...certificateImport.dialogProps} />
    </>
  );
}

export function MemberDialog(props: {
  isOvn: boolean;
  /** The LB's VIP — its IP family gates which family a member may use. */
  vipAddress: string;
  /** Project-port address → subnet ids, for the create-only `subnet_id`. */
  subnetIdsByAddress: SubnetIdsByAddress;
  /** Project-visible subnets — options for the create-only fallback picker. */
  subnetOptions: SubnetOption[];
  editing: LbMember | null;
  open: boolean;
  onClose: () => void;
  onSubmit: (v: MemberValues) => unknown;
}) {
  const resetKey = useDialogResetKey(props.open, props.editing?.id);
  return <MemberDialogBody key={resetKey} {...props} />;
}

function MemberDialogBody({
  isOvn, vipAddress, subnetIdsByAddress, subnetOptions, editing, open, onClose, onSubmit,
}: {
  isOvn: boolean;
  vipAddress: string;
  subnetIdsByAddress: SubnetIdsByAddress;
  subnetOptions: SubnetOption[];
  editing: LbMember | null;
  open: boolean;
  onClose: () => void;
  onSubmit: (v: MemberValues) => unknown;
}) {
  const [name, setName] = React.useState(editing?.name ?? "");
  const [address, setAddress] = React.useState(editing?.address ?? "");
  const [port, setPort] = React.useState(String(editing?.port ?? 80));
  const [weight, setWeight] = React.useState(String(editing?.weight ?? 1));
  // An emptied Weight is 0, which Octavia accepts (it drains the member); `abc` is not.
  const weightNum = weight.trim() ? wholeValue(weight) : 0;
  const [backup, setBackup] = React.useState(editing?.backup ?? false);
  const [adminUp, setAdminUp] = React.useState(editing?.adminStateUp ?? true);
  // The fallback picker's own value, independent of the address-derived
  // default: the operator may override a prefilled ambiguous guess. Always
  // starts blank/untouched — create-only, so a mounted Edit never computes it.
  const [subnetId, setSubnetId] = React.useState("");
  const [subnetTouched, setSubnetTouched] = React.useState(false);
  const addrBad = address.trim() !== "" && !IP_RE.test(address.trim());
  // OVN rejects a member whose address family differs from the VIP's
  // (`_ip_version_differs`) — catch it before the request fires. Only asked once
  // the address is otherwise well-formed, and never on an edit, where the
  // address is immutable and already accepted.
  const familyError = editing || addrBad ? undefined : memberFamilyError(address, vipAddress);

  // Add Member Subnet fallback. Create only: subnet_id is immutable after creation (Octavia's
  // MemberPUT), so Edit never computes any of this. Placed below the address row because here
  // the address derives the subnet — the opposite of sibling dialogs where the subnet drives
  // the address.
  const picker = editing ? { revealed: false, candidateIds: [] as string[] } : memberSubnetPicker(address, subnetIdsByAddress);
  const subnetRevealed = picker.revealed;
  const subnetAmbiguous = subnetRevealed && picker.candidateIds.length > 1;
  // "Holds submit" and "reports a mistake" are separate: an unanswered required field blocks
  // submit the instant it's revealed, but only accuses the operator (the error line) once
  // they've touched it and left it empty.
  const subnetBlocked = subnetRevealed && subnetId.trim() === "";
  const subnetHint =
    subnetRevealed && !(subnetTouched && subnetBlocked)
      ? subnetAmbiguous
        ? `${address.trim()} belongs to more than one subnet in this project. Select the subnet for this member.`
        : `No port in this project uses ${address.trim()}, so its subnet can’t be determined.`
      : undefined;
  const subnetError =
    subnetRevealed && subnetTouched && subnetBlocked
      ? "Choose the subnet this member is on."
      : undefined;

  /* A rejected submit stays open and shows the verbatim fault, so correcting one digit
     does not mean retyping the form; the dialog closes only on success. */
  const dlg = useFormDialogSubmit(onClose, open);
  const submitValues = (v: MemberValues) => dlg.submit(() => onSubmit(v));

  const canSubmit =
    name.trim().length > 0 &&
    address.trim().length > 0 &&
    !addrBad &&
    !familyError &&
    isValidPort(wholeValue(port)) &&
    isValidWeight(weightNum) &&
    !subnetBlocked;
  // Unique match → resolved silently. Otherwise (unmatched
  // or ambiguous) the fallback field above owns the value — `null` when it's
  // still unanswered, which `canSubmit` already blocks on.
  const derivedSubnetId = subnetRevealed
    ? subnetId.trim() || null
    : deriveMemberSubnetId(address, subnetIdsByAddress);

  // Typing a new address re-derives the fallback and resets its touched flag
  // — an ambiguous match arrives prefilled with its best (first) candidate.
  const handleAddressChange = (next: string) => {
    setAddress(next);
    const p = editing ? { revealed: false, candidateIds: [] as string[] } : memberSubnetPicker(next, subnetIdsByAddress);
    setSubnetId(p.candidateIds.length > 1 ? p.candidateIds[0] : "");
    setSubnetTouched(false);
  };

  // Which per-member fields the provider can actually honour. The rule has one
  // owner — `fieldVisibility` — shared with the create wizard, so a capability
  // this dialog hides can never drift from the one that dialog hides. Weight
  // and Backup are both amphora-only: OVN reduces a pool to one flat backend
  // list picked by a 5-tuple hash, with nowhere to record a weight or a
  // standby rank, so it accepts either flag and ignores it (upstream source; not
  // observed). Showing Backup's label under OVN would promise a failover guarantee
  // the data plane does not implement.
  const vis = fieldVisibility(isOvn ? "ovn" : "amphora");

  const fields: FormDialogField[] = [
    {
      id: "cf-mem-name",
      label: "Name",
      required: true,
      span: 2,
      control: <Input id="cf-mem-name" value={name} onChange={(e) => setName(e.target.value)} />,
    },
    {
      id: "cf-mem-addr",
      label: "IP address",
      required: true,
      // The address check is a validation failure, not guidance — it belongs on
      // the field, not in a hint line.
      error: addrBad ? "Enter a valid IPv4 or IPv6 address." : familyError,
      control: <Input id="cf-mem-addr" mono disabled={!!editing} value={address} aria-invalid={addrBad || !!familyError || undefined} onChange={(e) => handleAddressChange(e.target.value)} />,
    },
    {
      id: "cf-mem-port",
      label: "Port",
      error: integerError(port, "Port"),
      control: <Input id="cf-mem-port" numeric disabled={!!editing} value={port} onChange={(e) => setPort(e.target.value)} />,
    },
  ];
  if (vis.memberWeight) {
    fields.push({
      id: "cf-mem-weight",
      label: "Weight",
      span: 2,
      error: integerError(weight, "Weight"),
      control: <Input id="cf-mem-weight" numeric value={weight} onChange={(e) => setWeight(e.target.value)} />,
    });
  }
  if (subnetRevealed) {
    fields.push({
      id: "cf-mem-subnet",
      label: "Subnet",
      required: true,
      span: 2,
      hint: subnetHint,
      error: subnetError,
      control: (
        <Select
          id="cf-mem-subnet"
          value={subnetId}
          aria-invalid={!!subnetError || undefined}
          onChange={(e) => {
            setSubnetId(e.target.value);
            setSubnetTouched(true);
          }}
        >
          <option value="">Select a subnet…</option>
          {subnetOptions.map((s) => (
            <option key={s.id} value={s.id}>{s.label}</option>
          ))}
        </Select>
      ),
    });
  }
  if (vis.memberBackup) {
    fields.push({
      // The explanatory sentence is the check's label, beside the box — not split into a
      // label plus a hint.
      span: 2,
      check: {
        label: "Backup member — only receives traffic when all primary members are down",
        checked: backup,
        onChange: setBackup,
      },
    });
  }
  if (editing) fields.push(adminStateField(adminUp, () => setAdminUp((s) => !s)));

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={editing ? VERBS.edit : VERBS.add}
      resourceType="Member"
      size="standard"
      submit={{ disabled: !canSubmit }}
      keepOpenOnSubmit
      pending={dlg.pending}
      error={dlg.error}
      onSubmit={() =>
        submitValues({
          name: name.trim(),
          address: address.trim(),
          port: Number(port),
          weight: weightNum,
          backup,
          adminStateUp: adminUp,
          ...(derivedSubnetId ? { subnetId: derivedSubnetId } : {}),
        })
      }
      groups={[{ columns: 2, fields }]}
    />
  );
}

const HTTP_TYPES = new Set(["HTTP", "HTTPS"]);

export function HealthMonitorDialog(props: {
  isOvn: boolean;
  editing: LbHealthMonitor | null;
  open: boolean;
  onClose: () => void;
  onSubmit: (v: HealthMonitorValues) => unknown;
}) {
  const resetKey = useDialogResetKey(props.open, props.editing?.id);
  return <HealthMonitorDialogBody key={resetKey} {...props} />;
}

function HealthMonitorDialogBody({
  isOvn, editing, open, onClose, onSubmit,
}: {
  isOvn: boolean;
  editing: LbHealthMonitor | null;
  open: boolean;
  onClose: () => void;
  onSubmit: (v: HealthMonitorValues) => unknown;
}) {
  const types = isOvn
    ? ([["TCP", "TCP"], ["UDP-CONNECT", "UDP connect"]] as const)
    : ([["HTTP", "HTTP"], ["HTTPS", "HTTPS"], ["TCP", "TCP"], ["PING", "Ping"], ["TLS-HELLO", "TLS hello"], ["UDP-CONNECT", "UDP connect"]] as const);
  const [type, setType] = React.useState(editing?.type || (isOvn ? "TCP" : "HTTP"));
  /* Octavia accepts a name on a health monitor; without one the tree would render the
     UUID where a name belongs, in the row title and in "Edit health monitor <uuid>". */
  const [name, setName] = React.useState(editing?.name ?? "");
  const [delay, setDelay] = React.useState(String(editing?.delay ?? 5));
  const [timeout, setTimeoutV] = React.useState(String(editing?.timeout ?? 3));
  const [retries, setRetries] = React.useState(String(editing?.maxRetries ?? 3));
  /* How many consecutive failures take a member out of rotation — the single number that
     decides how fast traffic stops going to a sick backend. The create form offers it too. */
  const [retriesDown, setRetriesDown] = React.useState(String(editing?.maxRetriesDown ?? 3));
  const [method, setMethod] = React.useState(editing?.httpMethod || "GET");
  const [url, setUrl] = React.useState(editing?.urlPath || "/healthz");
  const [codes, setCodes] = React.useState(editing?.expectedCodes || "200");
  const isHttp = HTTP_TYPES.has(type);
  /* `timeout >= delay` is deliberately not blocked: Octavia accepts it, and a client rule
     stricter than the backend would refuse valid requests. */
  /* A rejected submit stays open and shows the verbatim fault, so correcting one digit
     does not mean retyping the form; the dialog closes only on success. */
  const dlg = useFormDialogSubmit(onClose, open);
  const submitValues = (v: HealthMonitorValues) => dlg.submit(() => onSubmit(v));

  const canSubmit =
    wholeValue(delay) > 0 &&
    wholeValue(timeout) > 0 &&
    isValidMaxRetries(wholeValue(retries)) &&
    isValidMaxRetries(wholeValue(retriesDown)) &&
    (!isHttp || (isValidUrlPath(url) && isValidExpectedCodes(codes)));

  const fields: FormDialogField[] = [
    {
      id: "cf-hm-name",
      label: "Name",
      span: 3,
      control: <Input id="cf-hm-name" value={name} placeholder="web-health" onChange={(e) => setName(e.target.value)} />,
    },
    {
      id: "cf-hm-type",
      label: "Type",
      span: 3,
      control: (
        <Select id="cf-hm-type" value={type} disabled={!!editing} onChange={(e) => setType(e.target.value)}>
          {types.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </Select>
      ),
    },
    {
      id: "cf-hm-delay",
      label: "Delay (s)",
      error: integerError(delay, "Delay"),
      control: <Input id="cf-hm-delay" numeric value={delay} onChange={(e) => setDelay(e.target.value)} />,
    },
    {
      id: "cf-hm-timeout",
      label: "Timeout (s)",
      error: integerError(timeout, "Timeout"),
      control: <Input id="cf-hm-timeout" numeric value={timeout} onChange={(e) => setTimeoutV(e.target.value)} />,
    },
    {
      id: "cf-hm-retries",
      label: "Max retries",
      error: integerError(retries, "Max retries"),
      control: <Input id="cf-hm-retries" numeric value={retries} onChange={(e) => setRetries(e.target.value)} />,
    },
    {
      id: "cf-hm-retries-down",
      label: "Max retries down",
      error: integerError(retriesDown, "Max retries down"),
      control: <Input id="cf-hm-retries-down" numeric value={retriesDown} onChange={(e) => setRetriesDown(e.target.value)} />,
    },
  ];
  if (isHttp) {
    fields.push(
      {
        id: "cf-hm-method",
        label: "HTTP method",
        span: 3,
        control: (
          <Select id="cf-hm-method" value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="GET">GET</option>
            <option value="HEAD">HEAD</option>
            <option value="POST">POST</option>
          </Select>
        ),
      },
      {
        id: "cf-hm-url",
        label: "URL path",
        span: 3,
        control: <Input id="cf-hm-url" mono value={url} onChange={(e) => setUrl(e.target.value)} />,
      },
      {
        id: "cf-hm-codes",
        label: "Expected codes",
        span: 3,
        control: <Input id="cf-hm-codes" mono placeholder="200 or 200-299" value={codes} onChange={(e) => setCodes(e.target.value)} />,
      },
    );
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={editing ? VERBS.edit : VERBS.add}
      resourceType="Health Monitor"
      size="standard"
      submit={{ disabled: !canSubmit }}
      keepOpenOnSubmit
      pending={dlg.pending}
      error={dlg.error}
      onSubmit={() =>
        submitValues({
          name: name.trim(),
          type: type as HealthMonitorValues["type"],
          delay: Number(delay),
          timeout: Number(timeout),
          maxRetries: Number(retries),
          maxRetriesDown: Number(retriesDown),
          httpMethod: isHttp ? method : undefined,
          urlPath: isHttp ? url : undefined,
          expectedCodes: isHttp ? codes : undefined,
        })
      }
      groups={[{ columns: 3, fields }]}
    />
  );
}

export function L7PolicyDialog(props: {
  editing: LbL7Policy | null;
  poolOptions: Array<{ id: string; name: string }>;
  open: boolean;
  onClose: () => void;
  onSubmit: (v: L7PolicyValues) => unknown;
}) {
  const resetKey = useDialogResetKey(props.open, props.editing?.id);
  return <L7PolicyDialogBody key={resetKey} {...props} />;
}

function L7PolicyDialogBody({
  editing, poolOptions, open, onClose, onSubmit,
}: {
  editing: LbL7Policy | null;
  poolOptions: Array<{ id: string; name: string }>;
  open: boolean;
  onClose: () => void;
  onSubmit: (v: L7PolicyValues) => unknown;
}) {
  const [name, setName] = React.useState(editing?.name ?? "");
  const [action, setAction] = React.useState(editing?.action || "REDIRECT_TO_POOL");
  const [position, setPosition] = React.useState(String(editing?.position ?? 1));
  const [redirectPoolId, setRedirectPoolId] = React.useState(editing?.redirectPoolId ?? poolOptions[0]?.id ?? "");
  const [redirectUrl, setRedirectUrl] = React.useState(editing?.redirectUrl ?? "");
  // Octavia default when the field is omitted (API ref, redirect_http_code).
  const [redirectHttpCode, setRedirectHttpCode] = React.useState(editing?.redirectHttpCode ?? 302);
  /* A rejected submit stays open and shows the verbatim fault, so correcting one digit
     does not mean retyping the form; the dialog closes only on success. */
  const dlg = useFormDialogSubmit(onClose, open);
  const submitValues = (v: L7PolicyValues) => dlg.submit(() => onSubmit(v));

  const canSubmit = name.trim().length > 0 && wholeValue(position) > 0;
  // redirect_http_code is valid only alongside a redirect URL (REDIRECT_TO_URL / REDIRECT_PREFIX).
  const isUrlAction = action === "REDIRECT_TO_URL" || action === "REDIRECT_PREFIX";

  const fields: FormDialogField[] = [
    {
      id: "cf-l7-name",
      label: "Name",
      required: true,
      span: 2,
      control: <Input id="cf-l7-name" value={name} onChange={(e) => setName(e.target.value)} />,
    },
    {
      id: "cf-l7-action",
      label: "Action",
      control: (
        <Select id="cf-l7-action" value={action} onChange={(e) => setAction(e.target.value)}>
          <option value="REDIRECT_TO_POOL">Redirect to pool</option>
          <option value="REDIRECT_TO_URL">Redirect to URL</option>
          <option value="REDIRECT_PREFIX">Redirect prefix</option>
          <option value="REJECT">Reject</option>
        </Select>
      ),
    },
    {
      id: "cf-l7-pos",
      label: "Position",
      error: integerError(position, "Position"),
      control: <Input id="cf-l7-pos" numeric value={position} onChange={(e) => setPosition(e.target.value)} />,
    },
  ];
  if (action === "REDIRECT_TO_POOL") {
    fields.push({
      id: "cf-l7-pool",
      label: "Redirect to pool",
      span: 2,
      control: (
        <Select id="cf-l7-pool" value={redirectPoolId} onChange={(e) => setRedirectPoolId(e.target.value)}>
          {poolOptions.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
      ),
    });
  }
  if (isUrlAction) {
    fields.push(
      {
        // Octavia's two redirect actions take different things: REDIRECT_TO_URL takes a
        // complete URL, REDIRECT_PREFIX takes a scheme/host prefix and appends the request's
        // own path. One shared "Redirect URL" label would invite a full path here, which
        // silently changes where traffic lands.
        id: "cf-l7-url",
        label: action === "REDIRECT_PREFIX" ? "Redirect prefix" : "Redirect URL",
        span: 2,
        control: (
          <Input
            id="cf-l7-url"
            mono
            placeholder={action === "REDIRECT_PREFIX" ? "https://host[:port]" : "https://…"}
            value={redirectUrl}
            onChange={(e) => setRedirectUrl(e.target.value)}
          />
        ),
      },
      {
        id: "cf-l7-code",
        label: "Redirect code",
        span: 2,
        control: (
          <Select id="cf-l7-code" value={String(redirectHttpCode)} onChange={(e) => setRedirectHttpCode(Number(e.target.value))}>
            <option value="301">301 — Moved Permanently</option>
            <option value="302">302 — Found</option>
            <option value="303">303 — See Other</option>
            <option value="307">307 — Temporary Redirect</option>
            <option value="308">308 — Permanent Redirect</option>
          </Select>
        ),
      },
    );
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={editing ? VERBS.edit : VERBS.add}
      resourceType="L7 Policy"
      size="standard"
      submit={{ disabled: !canSubmit }}
      keepOpenOnSubmit
      pending={dlg.pending}
      error={dlg.error}
      onSubmit={() =>
        submitValues({
          name: name.trim(),
          action: action as L7PolicyValues["action"],
          position: Number(position),
          redirectPoolId: action === "REDIRECT_TO_POOL" ? redirectPoolId : undefined,
          redirectUrl: isUrlAction ? redirectUrl.trim() : undefined,
          redirectHttpCode: isUrlAction ? redirectHttpCode : undefined,
        })
      }
      groups={[{ columns: 2, fields }]}
    />
  );
}

const RULE_TYPES: L7RuleValues["type"][] = [
  "HOST_NAME",
  "PATH",
  "FILE_TYPE",
  "HEADER",
  "COOKIE",
  "SSL_CONN_HAS_CERT",
  "SSL_VERIFY_RESULT",
  "SSL_DN_FIELD",
];

/** Per-type Key field label/placeholder. Unused types fall through to
 *  `ruleNeedsKey` gating the field's `hidden`. */
function ruleKeyLabel(type: string): string {
  if (type === "HEADER") return "Header name";
  if (type === "COOKIE") return "Cookie name";
  return "DN field";
}
function ruleKeyPlaceholder(type: string): string {
  if (type === "HEADER") return "X-Env";
  if (type === "COOKIE") return "session";
  return "CN";
}
const RULE_VALUE_PLACEHOLDER: Record<string, string> = {
  HOST_NAME: "api.example.com",
  PATH: "/api",
  FILE_TYPE: "png",
  HEADER: "prod",
  COOKIE: "abc123",
  SSL_VERIFY_RESULT: "0",
  SSL_DN_FIELD: "example.com",
};

/**
 * Add / Edit rule. The rule `type` decides three things: whether
 * Key exists at all (hidden when Octavia forbids it), which comparisons are
 * offered (narrowed or locked to the one legal value), and the Value field's
 * placeholder (locked entirely for SSL_CONN_HAS_CERT, whose value is always
 * "true"). Admin state is deliberately not a field here — it is a row action
 * (see LoadBalancersDetailClient).
 */
export function L7RuleDialog(props: {
  editing: LbL7Rule | null;
  open: boolean;
  onClose: () => void;
  onSubmit: (v: L7RuleValues) => unknown;
}) {
  const resetKey = useDialogResetKey(props.open, props.editing?.id);
  return <L7RuleDialogBody key={resetKey} {...props} />;
}

function L7RuleDialogBody({
  editing, open, onClose, onSubmit,
}: {
  editing: LbL7Rule | null;
  open: boolean;
  onClose: () => void;
  onSubmit: (v: L7RuleValues) => unknown;
}) {
  const [type, setType] = React.useState<L7RuleValues["type"]>((editing?.type as L7RuleValues["type"]) ?? "PATH");
  const [compareType, setCompareType] = React.useState(editing?.compareType ?? "STARTS_WITH");
  const [key, setKey] = React.useState(editing?.key ?? "");
  const [value, setValue] = React.useState(editing?.value ?? "");
  const [invert, setInvert] = React.useState(!!editing?.invert);

  const needsKey = ruleNeedsKey(type);
  const compareOptions = ruleCompareOptions(type);
  const compareLocked = compareOptions.length === 1;
  const valueLocked = type === "SSL_CONN_HAS_CERT";
  /* A rejected submit stays open and shows the verbatim fault, so correcting one digit
     does not mean retyping the form; the dialog closes only on success. */
  const dlg = useFormDialogSubmit(onClose, open);
  const submitValues = (v: L7RuleValues) => dlg.submit(() => onSubmit(v));

  const canSubmit = value.trim().length > 0 && (!needsKey || key.trim().length > 0);

  const handleTypeChange = (next: L7RuleValues["type"]) => {
    setType(next);
    const nextCompareOptions = ruleCompareOptions(next);
    if (!nextCompareOptions.includes(compareType)) setCompareType(nextCompareOptions[0]);
    if (!ruleNeedsKey(next)) setKey("");
    if (next === "SSL_CONN_HAS_CERT") setValue("true");
    else if (value === "true" && type === "SSL_CONN_HAS_CERT") setValue("");
  };

  const compareHint = compareLocked
    ? "A certificate rule can only be compared for equality."
    : type === "FILE_TYPE"
      ? "A file type compares as an exact value or a regular expression."
      : undefined;
  const valueHint = valueLocked
    ? "A client-certificate rule always compares against true. Invert it to match requests that arrive without one."
    : undefined;

  const fields: FormDialogField[] = [
    {
      id: "cf-rule-type",
      label: "Rule type",
      control: (
        <Select
          id="cf-rule-type"
          value={type}
          onChange={(e) => handleTypeChange(e.target.value as L7RuleValues["type"])}
        >
          {RULE_TYPES.map((t) => (
            <option key={t} value={t}>{ruleTypeLabel(t)}</option>
          ))}
        </Select>
      ),
    },
    {
      id: "cf-rule-key",
      label: ruleKeyLabel(type),
      hidden: !needsKey,
      required: true,
      control: (
        <Input
          id="cf-rule-key"
          mono
          placeholder={ruleKeyPlaceholder(type)}
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
      ),
    },
    {
      id: "cf-rule-compare",
      label: "Comparison",
      hint: compareHint,
      locked: compareLocked,
      value: compareTypeLabel(compareOptions[0]),
      control: (
        <Select id="cf-rule-compare" value={compareType} onChange={(e) => setCompareType(e.target.value)}>
          {compareOptions.map((c) => (
            <option key={c} value={c}>{compareTypeLabel(c)}</option>
          ))}
        </Select>
      ),
    },
    {
      id: "cf-rule-value",
      label: "Value",
      hint: valueHint,
      required: true,
      locked: valueLocked,
      mono: true,
      value: "true",
      control: (
        <Input
          id="cf-rule-value"
          mono
          placeholder={RULE_VALUE_PLACEHOLDER[type] ?? ""}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      ),
    },
    {
      // The explanatory sentence is the check's label, beside the box — not split into a
      // label plus a hint.
      check: {
        label: "Match when this condition is not met",
        checked: invert,
        onChange: setInvert,
      },
    },
  ];

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={editing ? VERBS.edit : VERBS.add}
      resourceType="Rule"
      size="standard"
      submit={{ disabled: !canSubmit }}
      keepOpenOnSubmit
      pending={dlg.pending}
      error={dlg.error}
      onSubmit={() =>
        submitValues({
          type,
          compareType: (compareLocked ? compareOptions[0] : compareType) as L7RuleValues["compareType"],
          value: valueLocked ? "true" : value.trim(),
          key: needsKey ? key.trim() : undefined,
          invert,
        })
      }
      // Single column, one field per row — unlike L7PolicyDialog's simpler, evenly-sized
      // fields, a rule field's hint length varies a lot per type (none / one line / two
      // lines), so pairing two fields side by side in a 2-column grid would put their
      // controls at different heights.
      groups={[{ columns: 1, fields }]}
    />
  );
}
