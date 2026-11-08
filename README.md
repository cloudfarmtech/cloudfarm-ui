<h1 align="center">CloudFarm UI</h1>

<p align="center">
  A clean, modern UI console for OpenStack, built end to end by AI agents.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue.svg"></a>
  <img alt="Status: Beta" src="https://img.shields.io/badge/status-beta-orange.svg">
  <img alt="Node 24" src="https://img.shields.io/badge/node-24-339933.svg?logo=node.js&logoColor=white">
  <a href="https://github.com/cloudfarmtech/cloudfarm-ui/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/cloudfarmtech/cloudfarm-ui?include_prereleases"></a>
</p>

---

CloudFarm UI is a UI console for OpenStack and Ceph-based S3-compatible object storage, built with Next.js, React, TypeScript, and shadcn/ui.
First, it was built for organizations running their own single-tenant private OpenStack clouds and has no multi-tenancy layer, billing, pricing, cost tracking, or metering.

It requires a running [skyline-apiserver](https://opendev.org/openstack/skyline-apiserver).

<table>
  <tr>
    <td><a href="screenshots/01-home.png"><img src="screenshots/01-home.png" alt="Overview: resources that need action, quota usage and quick actions"></a></td>
    <td><a href="screenshots/02-instances.png"><img src="screenshots/02-instances.png" alt="Instances list with status, addresses, flavor and image"></a></td>
  </tr>
  <tr>
    <td><a href="screenshots/03-k8s-create.png"><img src="screenshots/03-k8s-create.png" alt="Create Kubernetes cluster form with a live summary"></a></td>
    <td><a href="screenshots/04-database-detail.png"><img src="screenshots/04-database-detail.png" alt="Database detail: overview, databases and actions"></a></td>
  </tr>
</table>

## Built with Claude Code

CloudFarm UI was built entirely through an agentic workflow with **Claude Code**: the design (design system, components, UI templates, pages), the code (core functionality) and the tests (unit, component, e2e).

> **Beta.** Under active development. Releases follow semver and stay in the `0.x` line. Expect rough edges and [report them](#support-and-contact).

**Contents:**  [Requirements](#requirements) · [Quick start](#quick-start) ·
[Configuration](#configuration) · [GitLab issue reporting](#issue-reporting-to-your-gitlab) ·
[Supported services](#supported-openstack-services) ·
[Development](#development) · [Contributing](#contributing) ·
[Support](#support-and-contact)

## Requirements

- **skyline-apiserver — required.** Install it with the [skyline-apiserver documentation](https://docs.openstack.org/skyline-apiserver/latest/).
- **Core services:** Keystone, Nova, Neutron, Cinder, Glance.
- **Optional services:** Octavia (Amphora and OVN providers), Trove, Magnum with the Cluster API
  Helm driver (`magnum-capi-helm`), Barbican.
- **Object storage:** Ceph RADOS Gateway with Keystone authentication, serving the Swift and S3
  APIs. The S3 endpoint is read from the Keystone catalog; nothing to configure.
- **Server:** Node.js 24. No database, cache or message queue; all state lives in OpenStack.
- **HTTPS** in front of the app (see [Quick start](#quick-start)).
- **OpenStack 2026.1** — the tested release. Others are expected to work but are not verified;
  reports are welcome.

> UI mostly designed and tested for a regular project member. A role `admin` unlocks extra actions (image deactivation, shared and external networks, load balancer failover); but that path is less tested and may show display issues.

## Quick start

```bash
git clone --branch vX.Y.Z --depth 1 https://github.com/cloudfarmtech/cloudfarm-ui.git
cd cloudfarm-ui
corepack enable                      # provides the pinned pnpm
pnpm install --frozen-lockfile
pnpm build                           # -> .next/standalone

# Next.js does not copy static assets into the standalone build
cp -r public .next/standalone/public
mkdir -p .next/standalone/.next
cp -r .next/static .next/standalone/.next/static

cd .next/standalone
cat > .env <<'EOF'
SKYLINE_HOST=https://skyline.example.com
TRUST_PROXY_HEADERS=1
HOSTNAME=0.0.0.0
PORT=3000
EOF
node --env-file=.env server.js
```

- **Source.** Clone or download **Source code** from the [Releases page](https://github.com/cloudfarmtech/cloudfarm-ui/releases);
  `vX.Y.Z` above is the tag of a release listed there.
  `main` moves only at releases, so a plain clone is the latest one.
- **Artifact.** `.next/standalone` is self-contained (`server.js`, pruned `node_modules`, static
  assets) and needs only Node.js 24.
- **Configuration.** `.env` holds the deployment's settings; every variable is listed in
  [Configuration](#configuration). The process reads the file with `--env-file`, and a systemd
  unit can load the same file with `EnvironmentFile=`. Variables already exported in the
  process environment take precedence over the file.
- **Stateless.** Run it like any stateless service, dockerize it or wrap it in a systemd service. It can also run as several instances behind a load balancer.
- **HTTPS is required.** Put a TLS-terminating proxy (nginx, HAProxy, an ingress) in front and
  set `TRUST_PROXY_HEADERS=1`. The session cookie is `Secure` on every host except `localhost`,
  so sign-in fails over plain HTTP on a real hostname. Object storage uploads sign requests with
  WebCrypto, which browsers enable only on secure origins.

### Health checks

| Endpoint | Purpose | Response |
|---|---|---|
| `GET /api/health` | Liveness: the process is up | `200 {"status":"healthy"}` |
| `GET /api/health/ready` | Readiness: required configuration is loaded | `200 {"status":"ready"}`, or `503` naming the missing variable |
| `GET /api/version` | Build identity | `{"product","version","artifact_id","commit","channel","built_at"}` |

A build from source reports `null` for every field except `product`.

## Configuration

Lives in the **.env** file. [`.env.example`](.env.example) has more context.

| Variable | Default | Purpose |
|---|---|---|
| `SKYLINE_HOST` | `http://localhost:9999` | **Required.** skyline-apiserver base URL. Readiness answers `503` until it is set. |
| `SKYLINE_PROXY_TARGET` | `$SKYLINE_HOST/api/openstack/skyline/api/v1` | Skyline REST API URL with its proxy prefix. Override only if Skyline is fronted differently. |
| `TRUST_PROXY_HEADERS` | `0` | `1` behind a TLS-terminating proxy: trust `X-Forwarded-Proto` and `X-Forwarded-Host`. |
| `HOSTNAME` | `localhost` | Bind address; `0.0.0.0` to accept outside connections. |
| `PORT` | `3000` | Listen port. |

## Issue reporting to your GitLab

Optional. Connect the console to your own GitLab, and your users can report problems straight
from the UI. A **Feedback** button appears in the top bar. Users pick a bug report or a feature
request, write a title and a description, and the server opens an issue in your GitLab project.

Each issue carries:

- **Title:** `[bug]` or `[feature]`, the console address and the user's title
- **Labels:** `feedback::bug` or `feedback::feature`, plus `from-ui`
- **Context:** the reporter's username and project, the UI version, the console address and the
  browser
- **Description:** the user's text, rendered inert, so GitLab quick actions, `@mentions` and
  `#references` inside it have no effect

Each issue names the console it came from, so several installations can report into one GitLab
project.

| Variable | Value |
|---|---|
| `FEEDBACK_ENABLED` | `true` to turn the feature on. Default `false`. |
| `FEEDBACK_GITLAB_URL` | Your GitLab base URL, without `/api/v4`, e.g. `https://gitlab.example.com`. |
| `FEEDBACK_GITLAB_PROJECT` | Project that receives the issues: path (`group/project`) or numeric ID. |
| `FEEDBACK_GITLAB_TOKEN` | A dedicated project access token, role **Guest**, scope `api`. Guest is enough: the console only creates issues. |

- The token stays on the server. GitLab is called by the console server, never by the browser,
  and no error shown to users includes the GitLab host or the token.
- Only signed-in users can send reports, limited to 5 per user every 10 minutes. The limit is
  kept in memory by each instance and resets on restart.

## Supported OpenStack services

| UI Name | Backend Service Name |
|---|---|
| Instances | Nova |
| Kubernetes | Magnum (Magnum CAPI Helm) |
| Images | Glance |
| Instance Snapshots | Glance, Cinder |
| Key Pairs | Nova |
| Server Groups | Nova |
| Flavors | Nova |
| Volumes | Cinder |
| Volume Snapshots | Cinder |
| Volume Backups | Cinder |
| Object Storage | Ceph RADOS Gateway (Swift and S3 APIs) |
| Databases | Trove |
| Configuration Groups (Databases) | Trove |
| Backups (Databases) | Trove |
| Networks | Neutron |
| Routers | Neutron |
| Floating IPs | Neutron |
| Load Balancers | Octavia (Amphora and OVN providers) |
| Security Groups | Neutron |
| Ports | Neutron |
| Secrets | Barbican |
| Secret Containers | Barbican |
| Certificates | Barbican |

## Development

Needs Node.js 24 (`.nvmrc`), pnpm pinned in `package.json` (via `corepack enable`), and a
reachable skyline-apiserver: there is no mock backend, the dev server proxies to a real one.

```bash
git clone https://github.com/cloudfarmtech/cloudfarm-ui.git && cd cloudfarm-ui
corepack enable && pnpm install
cp .env.example .env.local           # set SKYLINE_HOST; keep TRUST_PROXY_HEADERS=0
pnpm dev                             # http://localhost:3000
```

`pnpm dev:https` serves a secure origin, needed for object storage uploads. Put a self-signed
pair in `certificates/` or point `DEV_HTTPS_*` at your own.

Development-only variables, on top of [Configuration](#configuration):

| Variable | Purpose |
|---|---|
| `DEV_ALLOWED_ORIGINS` | Comma-separated hostnames allowed to reach dev HMR and assets from another machine (`dev.example.com`, `*.example.com`). `localhost` is always allowed. |
| `DEV_HOST`, `DEV_HTTPS_KEY`, `DEV_HTTPS_CERT` | `pnpm dev:https` bind address and certificate pair. Defaults: `0.0.0.0`, `certificates/dev.key`, `certificates/dev.crt`. |
| `E2E_BASE_URL` | Run Playwright against an already running server instead of starting one. |
| `LIVE_SMOKE`, `LIVE_USERNAME`, `LIVE_PASSWORD`, `LIVE_REGION` | Enable the live-smoke specs and the account they sign in with. |

| Command | What it does |
|---|---|
| `pnpm dev` / `pnpm dev:https` | dev server with hot reload, over HTTP / HTTPS |
| `pnpm build` / `pnpm start` | production build (`.next/standalone`) / serve it |
| `pnpm typecheck` | TypeScript, no emit |
| `pnpm lint` | ESLint over `src` and `e2e`, zero warnings |
| `pnpm test` / `pnpm test:watch` | Vitest unit and component tests / watch mode |
| `pnpm e2e` | Playwright journeys against mocked API responses |
| `pnpm e2e:critical:cross-browser` | critical journeys in Chromium, Firefox, WebKit |
| `pnpm verify` | typecheck, lint, design-token and dead-CSS checks, public-asset check, unit tests |
| `pnpm verify:merge` | `verify` + production build |
| `pnpm verify:full` | `verify:merge` + Playwright + cross-browser journeys |

Specs named `*-live-smoke.spec.ts` hit a real backend and run only with `LIVE_SMOKE=1`:

```bash
LIVE_SMOKE=1 LIVE_USERNAME=... LIVE_PASSWORD=... LIVE_REGION=... \
E2E_BASE_URL=https://localhost:3000 pnpm exec playwright test e2e/networks-live-smoke.spec.ts
```

Product rules (component boundaries, required loading and error states) are in
[`CONTRIBUTING.md`](CONTRIBUTING.md); copy, casing, status tiers, icons and dialog sizing in
[`docs/UI-CONVENTIONS.md`](docs/UI-CONVENTIONS.md).

## Contributing

Issues and pull requests are welcome. Read [`CONTRIBUTING.md`](CONTRIBUTING.md) and run
`pnpm verify` first.

This repository is a release mirror. A maintainer reviews your pull request here, applies the
accepted change upstream by hand, and it ships with the next release. The pull request is then
closed rather than merged through the GitHub button.

## Support and contact

- **Bugs and feature requests:** [GitHub Issues](https://github.com/cloudfarmtech/cloudfarm-ui/issues)
- **Security vulnerabilities:** privately, as described in [`SECURITY.md`](SECURITY.md). Not in a
  public issue.
- **Questions and feedback:** a GitHub issue. The maintainer is named in [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).
- **Release notes:** [Releases page](https://github.com/cloudfarmtech/cloudfarm-ui/releases)

## License

Apache License 2.0. See [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).

<p align="center"><a href="https://cloudfarm.tech">cloudfarm.tech</a></p>
