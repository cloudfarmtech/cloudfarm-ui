/**
 * Central query-key factory. Every member returns a plain key array, and the
 * roots stay split ("vms" vs "server-detail" vs "server-picker"): unifying
 * roots would change invalidation semantics.
 *
 * `*.all` = broad invalidation root. `*.lists` = the ["<root>", "list"]
 * invalidation prefix. `*.list(projectId, region)` = the full query key.
 */

export const STALE = {
  /** Status-transition polling cadence. */
  realtime: 5_000,
  short: 30_000,
  medium: 60_000,
  long: 5 * 60_000,
} as const;

// `string | null`: `useScope()` returns `projectId`/`region` as `string | null`
// before a session/project resolves (the query itself stays `enabled: false`
// until then). Widened so every call site can pass the scope value straight
// through — same runtime array either way.
type Id = string | null;

function listable<R extends string>(root: R) {
  return {
    all: [root] as const,
    lists: [root, "list"] as const,
    list: (projectId: Id, region: Id) => [root, "list", projectId, region] as const,
  };
}

export const qk = {
  /* -------------------------------- compute ------------------------------- */
  vms: listable("vms"),
  serverDetail: {
    all: ["server-detail"] as const,
    detail: (projectId: Id, region: Id, id: Id) =>
      ["server-detail", projectId, region, id] as const,
    sub: (section: string, projectId: Id, region: Id, id: Id) =>
      ["server-detail", section, projectId, region, id] as const,
    security: (projectId: Id, region: Id, id: Id, namesKey: string) =>
      ["server-detail", "security", projectId, region, id, namesKey] as const,
  },
  serverPicker: {
    all: ["server-picker"] as const,
    sub: (name: string, projectId: Id, region: Id, ...rest: Id[]) =>
      ["server-picker", name, projectId, region, ...rest] as const,
  },
  createPicker: (name: string, projectId: Id, region: Id) =>
    ["create-picker", name, projectId, region] as const,
  bootVolumes: (projectId: Id, region: Id) => ["boot-volumes", projectId, region] as const,
  bootVolumeSnapshots: (projectId: Id, region: Id) =>
    ["boot-volume-snapshots", projectId, region] as const,
  /** The instance id→name directory every cross-resource name join reads
   *  (`@/lib/server-directory`). Its own root, never under `vms`: a failed
   *  directory read must not touch the Servers list's state. */
  serverDirectory: {
    all: ["server-directory"] as const,
    scoped: (projectId: Id, region: Id) => ["server-directory", projectId, region] as const,
  },
  /** One Keystone user's display name (`GET /v3/users/{id}`), cached per id so
   *  every surface naming the same actor shares one read. Region-scoped: the
   *  identity endpoint is per region. */
  userName: (region: Id, userId: Id) => ["user-name", region, userId] as const,
  /** Own-account profile enrichment (GET /v3/users/{id}) for the /settings Profile tab. */
  userProfile: (userId: Id, region: Id) => ["user-profile", userId, region] as const,
  serverGroups: listable("server-groups"),
  keyPairs: {
    ...listable("key-pairs"),
    /** ONE key pair by NAME (`GET /os-keypairs/{name}`) — the read behind the
     *  View-details dialog when it is opened from somewhere other than the list
     *  (e.g. an instance's Overview). Nova keys key pairs by user + name. */
    detail: (projectId: Id, region: Id, name: Id) =>
      ["key-pairs", "detail", projectId, region, name] as const,
  },
  flavors: listable("flavors"),

  /* -------------------------------- storage ------------------------------- */
  volumes: listable("volumes"),
  volumeDetail: {
    all: ["volume-detail"] as const,
    /** Primary read only — snapshots, backups and encryption are separate keys
     *  so each section polls, errors and retries independently. */
    detail: (projectId: Id, region: Id, id: Id) =>
      ["volume-detail", projectId, region, id] as const,
    servers: (projectId: Id, region: Id, id: Id) =>
      ["volume-detail", "servers", projectId, region, id] as const,
    snapshots: (projectId: Id, region: Id, id: Id) =>
      ["volume-detail", "snapshots", projectId, region, id] as const,
    backups: (projectId: Id, region: Id, id: Id) =>
      ["volume-detail", "backups", projectId, region, id] as const,
    encryption: (projectId: Id, region: Id, id: Id) =>
      ["volume-detail", "encryption", projectId, region, id] as const,
  },
  volumePicker: {
    all: ["volume-picker"] as const,
    sub: (name: string, projectId: Id, region: Id) =>
      ["volume-picker", name, projectId, region] as const,
  },
  volumeTransfer: (projectId: Id, region: Id, id: Id) =>
    ["volume-transfer", projectId, region, id] as const,
  volumeActionOpts: (name: string, projectId: Id, region: Id) =>
    ["volume-action-opts", name, projectId, region] as const,
  snapshots: listable("snapshots"),
  backups: listable("backups"),

  /* ---------------------------- object storage ---------------------------- */
  buckets: listable("buckets"),
  /** The S3-compatible endpoint shown in the bucket list's S3-access dialog,
   *  derived from the Keystone catalog. Region-scoped and NOT project-scoped:
   *  the endpoint is a property of the deployment, and re-fetching it on every
   *  project switch would re-read the catalog to learn the same URL. */
  objectStoreEndpoint: (region: Id) => ["object-store-endpoint", region] as const,

  /* ------------------------------ key manager ----------------------------- */
  /** Barbican secrets (`/key-manager`). Project- AND region-scoped like every
   *  other list: a secret belongs to the token's project, and Barbican is a
   *  per-region service. */
  keyManager: listable("key-manager"),
  /** Barbican containers (`/secret-containers`). A separate root from
   *  `keyManager`: the two collections are independent reads, and deleting a
   *  container does not change any secret (nor the reverse — deleting a secret
   *  DOES change a container, which is why neither invalidates the other
   *  automatically; the container list is refetched on its own mutations). */
  secretContainers: listable("secret-containers"),
  /** `/key-manager/[id]` — one secret. A separate root from `keyManager`
   *  (never invalidated by `removeSecrets`'s `keyManager.all` invalidation):
   *  the detail client navigates back to the list on a successful delete
   *  rather than refetching an id it just deleted. */
  keyManagerDetail: {
    all: ["key-manager-detail"] as const,
    detail: (projectId: Id, region: Id, id: Id) =>
      ["key-manager-detail", projectId, region, id] as const,
    /** The "Used in containers" section's own read — the full `GET
     *  /v1/containers` collection, cross-referenced client-side against this
     *  secret's id. A separate key from `secretContainers.list`: sharing it
     *  would let two hooks race different query functions onto the same
     *  cache entry. */
    containers: (projectId: Id, region: Id) =>
      ["key-manager-detail", "containers", projectId, region] as const,
    /** The Consumers section's own read — `GET /v1/secrets/{id}/consumers`,
     *  per-secret so it is keyed by id like the detail read itself. */
    consumers: (projectId: Id, region: Id, id: Id) =>
      ["key-manager-detail", "consumers", projectId, region, id] as const,
  },

  /** `/secret-containers/[id]` — one container. A separate root from
   *  `secretContainers`, the mirror of `keyManagerDetail`'s reasoning: the
   *  detail client navigates back to the list on a successful delete rather
   *  than refetching an id it just deleted. */
  secretContainerDetail: {
    all: ["secret-container-detail"] as const,
    detail: (projectId: Id, region: Id, id: Id) =>
      ["secret-container-detail", projectId, region, id] as const,
    /** The Secrets section's own read — the full `GET /v1/secrets`
     *  collection, joined client-side against this container's `secret_refs`.
     *  A separate key from `keyManager.list` so two hooks never race different
     *  query functions onto one cache entry, exactly as
     *  `keyManagerDetail.containers` is kept off `secretContainers.list`. */
    secrets: (projectId: Id, region: Id) =>
      ["secret-container-detail", "secrets", projectId, region] as const,
  },

  /* -------------------------------- images -------------------------------- */
  images: listable("images"),
  instanceSnapshots: listable("instance-snapshots"),
  imageDetail: {
    all: ["image-detail"] as const,
    detail: (projectId: Id, region: Id, id: Id) =>
      ["image-detail", projectId, region, id] as const,
  },
  imageImportMethods: ["image", "import-methods"] as const,
  /** Best-effort `web-download` source-URI lookup for a `killed` image — a
   *  separate root from `imageDetail` (no `.all`/`.detail` shape shared). */
  imageDetailTasks: (projectId: Id, region: Id, id: Id) =>
    ["image-detail-tasks", projectId, region, id] as const,

  /* -------------------------------- network ------------------------------- */
  networks: listable("networks"),
  /** Create-network AZ-hints: the `network_availability_zone` extension probe
   *  (session-cached) + the network-scoped AZ list (project/region scoped). */
  networkAzHints: {
    extension: (region: Id) => ["networks", "az-extension", region] as const,
    list: (projectId: Id, region: Id) =>
      ["networks", "az-hints", projectId, region] as const,
  },
  networkDetail: {
    all: ["network-detail"] as const,
    /** Primary read only — subnets, ports and dhcp are separate keys so each
     *  section polls, errors and retries independently. */
    detail: (projectId: Id, region: Id, id: Id) =>
      ["network-detail", projectId, region, id] as const,
    subnets: (projectId: Id, region: Id, id: Id) =>
      ["network-detail", "subnets", projectId, region, id] as const,
    ports: (projectId: Id, region: Id, id: Id) =>
      ["network-detail", "ports", projectId, region, id] as const,
    dhcp: (projectId: Id, region: Id, id: Id) =>
      ["network-detail", "dhcp", projectId, region, id] as const,
    /** Best-effort router id→name join for interface ports — never its own
     *  section, no error state. */
    routerNames: (projectId: Id, region: Id) =>
      ["network-detail", "router-names", projectId, region] as const,
    /** Best-effort security-group id→name join for the Ports section — same
     *  contract as `routerNames`: never its own section, no error state. */
    securityGroupNames: (projectId: Id, region: Id) =>
      ["network-detail", "security-group-names", projectId, region] as const,
  },
  routers: {
    ...listable("routers"),
    externalNetworks: (projectId: Id, region: Id) =>
      ["routers", "external-networks", projectId, region] as const,
    subnets: (projectId: Id, region: Id) => ["routers", "subnets", projectId, region] as const,
    /** Exclusion sources for the Connect-subnet picker (external networks +
     *  subnets already carrying a router interface). */
    attachNetworks: (projectId: Id, region: Id) =>
      ["routers", "attach-networks", projectId, region] as const,
    attachPorts: (projectId: Id, region: Id) =>
      ["routers", "attach-ports", projectId, region] as const,
  },
  routerDetail: {
    all: ["router-detail"] as const,
    /** Primary read only — ports, subnets, floating IPs and external networks
     *  are separate keys so each section polls, errors and retries
     *  independently. */
    detail: (projectId: Id, region: Id, id: Id) =>
      ["router-detail", projectId, region, id] as const,
    ports: (projectId: Id, region: Id, id: Id) =>
      ["router-detail", "ports", projectId, region, id] as const,
    subnets: (projectId: Id, region: Id, id: Id) =>
      ["router-detail", "subnets", projectId, region, id] as const,
    floatingIps: (projectId: Id, region: Id, id: Id) =>
      ["router-detail", "floating-ips", projectId, region, id] as const,
    extNets: (projectId: Id, region: Id, id: Id) =>
      ["router-detail", "ext-nets", projectId, region, id] as const,
  },
  floatingIps: {
    ...listable("floating-ips"),
    qosFip: (region: Id) => ["floating-ips", "qos-fip", region] as const,
    externalNetworks: (projectId: Id, region: Id) =>
      ["floating-ips", "external-networks", projectId, region] as const,
    qosPolicies: (projectId: Id, region: Id) =>
      ["floating-ips", "qos-policies", projectId, region] as const,
    associable: (projectId: Id, region: Id) =>
      ["floating-ips", "associable", projectId, region] as const,
  },
  floatingIpDetail: {
    all: ["floating-ip-detail"] as const,
    detail: (projectId: Id, region: Id, id: Id) =>
      ["floating-ip-detail", projectId, region, id] as const,
    /** The port-forwardings sub-collection — its own section, its own state. */
    portForwardings: (projectId: Id, region: Id, id: Id) =>
      ["floating-ip-detail", "port-forwardings", projectId, region, id] as const,
    /** The floating-IP list read behind the detail page's Associate picker —
     *  its own key, because `floatingIps.list` carries a different shape. */
    takenFixedIps: (projectId: Id, region: Id) =>
      ["floating-ip-detail", "taken-fixed-ips", projectId, region] as const,
    /** The Forward-port dialog's instance-interface picker. Keyed by the external
     *  network too: the router-reachability rule is judged against it, so the
     *  same project's candidates differ per address pool. */
    forwardingCandidates: (projectId: Id, region: Id, externalNetworkId: Id) =>
      ["floating-ip-detail", "forwarding-candidates", projectId, region, externalNetworkId] as const,
  },
  securityGroups: listable("security-groups"),
  ports: {
    ...listable("ports"),
    /** Networks read that resolves each port's network name for the list. */
    networks: (projectId: Id, region: Id) => ["ports", "networks", projectId, region] as const,
    /** Routers read that resolves a router-attached port's router name — same
     *  best-effort contract as `networks`: never its own section, no error state. */
    routers: (projectId: Id, region: Id) => ["ports", "routers", projectId, region] as const,
  },
  portDetail: {
    all: ["port-detail"] as const,
    detail: (projectId: Id, region: Id, id: Id) =>
      ["port-detail", projectId, region, id] as const,
    /** Subnets read that resolves a port's fixed-IP subnet names. */
    subnets: (projectId: Id, region: Id, id: Id) =>
      ["port-detail", "subnets", projectId, region, id] as const,
  },
  loadBalancers: listable("load-balancers"),
  /** The project-wide Neutron ports, floating IPs and subnets the load-balancer
   *  detail screen resolves members against. Its own root, outside
   *  `loadBalancerDetail`, so only the member mutations invalidate it — every
   *  other load-balancer mutation invalidates `loadBalancerDetail.all`. */
  lbMemberSources: {
    all: ["lb-member-sources"] as const,
    scoped: (projectId: Id, region: Id) => ["lb-member-sources", projectId, region] as const,
  },
  lbPicker: (name: string, projectId: Id, region: Id) =>
    ["lb-picker", name, projectId, region] as const,
  loadBalancerDetail: {
    all: ["load-balancer-detail"] as const,
    /** Primary read only — status, stats and enrichment are separate keys so
     *  each section polls, errors and retries independently. */
    detail: (projectId: Id, region: Id, id: Id) =>
      ["load-balancer-detail", projectId, region, id] as const,
    /** GET /status — the "listeners" section's own read. */
    status: (projectId: Id, region: Id, id: Id) =>
      ["load-balancer-detail", "status", projectId, region, id] as const,
    /** GET /stats — the "stats" section's own read. */
    stats: (projectId: Id, region: Id, id: Id) =>
      ["load-balancer-detail", "stats", projectId, region, id] as const,
    /** Everything else (listeners/pools/members/health-monitors/l7/VIP
     *  name/enrichment ports) — no section of its own, silent degrade. */
    enrichment: (projectId: Id, region: Id, id: Id) =>
      ["load-balancer-detail", "enrichment", projectId, region, id] as const,
  },
  databases: {
    ...listable("databases"),
    /** The one flavor-catalogue read the list shares across all rows — the
     *  instance record carries a flavor id and no name, so the list joins
     *  against `GET /flavors` once instead of fanning out per row. Scoped by
     *  project/region like any other list read, but deliberately NOT under
     *  `databases.list`, so a list refetch (5s while transitional) doesn't
     *  re-pull a catalogue that effectively never changes. */
    flavors: (projectId: Id, region: Id) => ["databases", "flavors", projectId, region] as const,
    /* ---- create-form pickers (`/databases/new`) ---- */
    datastores: (projectId: Id, region: Id) => ["databases", "datastores", projectId, region] as const,
    /** Neutron networks + router-interface ports, settled together because the
     *  router-attachment predicate needs both to answer one question. */
    createNetworks: (projectId: Id, region: Id) =>
      ["databases", "create-networks", projectId, region] as const,
    configurations: (projectId: Id, region: Id) =>
      ["databases", "configurations", projectId, region] as const,
    /** Scope-less prefix for invalidating the configuration-group collection
     *  after a create/delete, from a caller that has no reason to know the
     *  current project/region tuple. */
    configurationsAll: ["databases", "configurations"] as const,
    availabilityZones: (projectId: Id, region: Id) =>
      ["databases", "availability-zones", projectId, region] as const,
  },
  /** `/database-backups` — the project-wide Trove backup list. */
  databaseBackups: listable("database-backups"),
  databaseDetail: {
    all: ["database-detail"] as const,
    /** Primary read (`GET /instances/{id}`) — drives pageState + polling. */
    detail: (projectId: Id, region: Id, id: Id) =>
      ["database-detail", projectId, region, id] as const,
    /** `GET /v2.0/networks/{id}` — the instance's network NAME. The instance
     *  read carries only the id, on `addresses[].network`. */
    network: (projectId: Id, region: Id, networkId: Id) =>
      ["database-detail", "network", projectId, region, networkId] as const,
    /** `GET /flavors/{id}` — the resolved flavor name/spec (Overview field). */
    flavor: (projectId: Id, region: Id, flavorId: Id) =>
      ["database-detail", "flavor", projectId, region, flavorId] as const,
    /** "Databases" section's own read. */
    databases: (projectId: Id, region: Id, id: Id) =>
      ["database-detail", "databases", projectId, region, id] as const,
    /** "Users" section's own read. */
    users: (projectId: Id, region: Id, id: Id) =>
      ["database-detail", "users", projectId, region, id] as const,
    /** "Backups" section's own read. */
    backups: (projectId: Id, region: Id, id: Id) =>
      ["database-detail", "backups", projectId, region, id] as const,
    /** "Replicas" section's own read (a bounded ≤3 per-replica fan-out). */
    replicas: (projectId: Id, region: Id, id: Id) =>
      ["database-detail", "replicas", projectId, region, id] as const,
  },
  databaseConfigurationDetail: {
    all: ["database-configuration-detail"] as const,
    /** Primary read (`GET /configurations/{id}`) — drives pageState. This is
     *  the ONLY read that carries `values` and `instance_count`; the collection
     *  route behind `qk.databases.configurations` carries neither, so the two
     *  keys are deliberately separate rather than one being derived from the
     *  other. There is no poll: the resource has no status axis. */
    detail: (projectId: Id, region: Id, id: Id) =>
      ["database-configuration-detail", projectId, region, id] as const,
    /** "Applied to" section's own read (`GET /configurations/{id}/instances`). */
    instances: (projectId: Id, region: Id, id: Id) =>
      ["database-configuration-detail", "instances", projectId, region, id] as const,
    /** `GET /datastores/versions/{version_id}/parameters` — the allowed-parameter
     *  catalogue for THIS group's datastore version. Keyed by the version id,
     *  not the group id, so every group on the same version shares one cache
     *  entry: the catalogue is a property of the version and never of a group. */
    parameters: (projectId: Id, region: Id, versionId: Id) =>
      ["database-configuration-detail", "parameters", projectId, region, versionId] as const,
  },
  k8s: {
    ...listable("k8s"),
    detail: (projectId: Id, region: Id, id: Id) =>
      ["k8s", "detail", projectId, region, id] as const,
    nodegroups: (projectId: Id, region: Id, id: Id) =>
      ["k8s", "nodegroups", projectId, region, id] as const,
    template: (id: Id) => ["k8s", "template", id] as const,
    /** Resolves `cluster.fixed_network` to its Neutron name when Magnum returned
     *  a UUID (never a raw UUID as the Cluster Network label). */
    fixedNetwork: (id: Id) => ["k8s", "fixed-network", id] as const,
    /** The CAPI-created network, found by name suffix on the cluster's
     *  `stack_id` — the default path, where Magnum records no `fixed_network`. */
    capiNetwork: (projectId: Id, region: Id, stackId: Id) =>
      ["k8s", "capi-network", projectId, region, stackId] as const,
  },
  k8sPicker: (name: string, projectId: Id, region: Id) =>
    ["k8s-picker", name, projectId, region] as const,
  securityGroupDetail: {
    all: ["security-group-detail"] as const,
    detail: (projectId: Id, region: Id, id: Id) =>
      ["security-group-detail", projectId, region, id] as const,
  },
  securityGroupPorts: {
    all: ["security-group-ports"] as const,
    detail: (projectId: Id, region: Id, id: Id) =>
      ["security-group-ports", projectId, region, id] as const,
  },

  /* -------------------------------- identity ------------------------------ */
  // User-scoped (not project-scoped): keyed by the current user's id plus the
  // token scope (project + region) so switching either re-keys and re-fetches.
  applicationCredentials: {
    all: ["application-credentials"] as const,
    list: (userId: Id, projectId: Id, region: Id) =>
      ["application-credentials", "list", userId, projectId, region] as const,
  },
  // EC2 (S3-compatible) credentials are USER-scoped, not project-scoped, so the
  // list key is (region, userId) — switching project does not re-key it, but a
  // region change (different identity endpoint) does.
  ec2Credentials: {
    all: ["ec2-credentials"] as const,
    lists: ["ec2-credentials", "list"] as const,
    list: (region: Id, userId: Id) => ["ec2-credentials", "list", region, userId] as const,
  },

  /* --------------------------------- misc --------------------------------- */
  overview: {
    sub: (name: string, projectId: Id, region: Id) => ["overview", name, projectId, region] as const,
    regions: ["overview", "regions"] as const,
  },
  regions: ["regions"] as const,
} as const;
