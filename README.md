# Weftplane Console

[![CI](https://github.com/weftplane/weftplane-console/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/weftplane/weftplane-console/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/weftplane/weftplane-console?label=release)](https://github.com/weftplane/weftplane-console/releases)
[![License](https://img.shields.io/github/license/weftplane/weftplane-console)](LICENSE)
[![Chart](https://img.shields.io/badge/chart-1.0.10-blue)](charts/weftplane-console/Chart.yaml)
[![Kubernetes](https://img.shields.io/badge/kubernetes-1.33--1.35-blue)](https://weftplane.github.io/weftplane/compatibility/)

**The Weftplane Console is the browser control plane for a Weftplane platform: catalog, publish, deploy, govern, and observe agents from one place.** It is a Vite + React + TypeScript SPA behind a thin zero-dependency Node BFF, using the shared `@weftplane/design-tokens` package — shipped as the `ghcr.io/weftplane/console` image and the `weftplane-console` Helm chart.

Docs site: [weftplane.github.io/weftplane](https://weftplane.github.io/weftplane/) · Quick links: [Installation](https://weftplane.github.io/weftplane/installation/) · [Administration](https://weftplane.github.io/weftplane/administration/) · [Compatibility](https://weftplane.github.io/weftplane/compatibility/) · [Umbrella chart](https://github.com/weftplane/weftplane)

## What it does

- **Catalog and artifacts** — browse and inspect agents, MCP servers, skills, and prompts in the active workspace.
- **Publish** — bundle builder at `/publish`: validate a strict C3 descriptor and layers, push the descriptor config blob and C3 layers to OCI with a schema v2 manifest, report the manifest back to Core for validation, then commit the publish through Core (secret-shaped descriptor fields are refused early).
- **Deploy** — deployment dashboard, release detail with scale/rollback, and `/deploy/new` with digest-pinned artifact resolution, `secretKeyRef` value sources (names/keys only, never resolved), and Gate admission as the authoritative decision.
- **Govern** — approvals inbox and decision verbs, audit viewer with chain verification, and `/policies` pack authoring with a parse-only Gate CEL editor, references for Gate's eight implemented built-ins (seven planned built-ins are shown separately and are not insertable), an `AgentPolicy`-CRD-aligned JSON preview, and recorded snapshot packs.
- **Administer** — workspaces, projects, users/groups/custom roles/role bindings, service accounts and API tokens, plus auth sessions at `/settings/sessions`.
- **Observe** — Lens traces, token usage, cost rollup, reconciliation, deployment events (`QueryDeployEvents`), and deep links at `/link` that land signed-in users on the requested Lens view and workspace.

## Architecture

The SPA never calls Core or Lens directly. Core serves no CORS headers, so the BFF is the console's browser-facing API surface and enforces a closed route set:

- `/auth/*` session routes: `GET /auth/config`, `GET /auth/login`, `GET /auth/callback`, `GET /auth/session`, `POST /auth/session/refresh`, `POST /auth/session/pickup` (when enabled), and `POST /auth/logout`.
- **Lens query proxy** — `/v1/lens/*` is handled by the BFF independently of `WFP_DEV_PROXY`; the six named routes are `GET /v1/lens/traces`, `GET /v1/lens/traces/{id}`, `POST /v1/lens/usage`, `POST /v1/lens/cost`, `GET /v1/lens/reconciliation`, and `GET /v1/lens/deploy-events`. They forward to Lens's `QueryTraces`, `GetTrace`, `QueryTokenUsage`, `QueryCostRollup`, `QueryReconciliation`, and `QueryDeployEvents` RPCs respectively. The BFF resolves the workspace name to a UUID, re-checks the caller's `whoami` bindings for a lens-capable built-in role (`admin`, `publisher`, `deployer`, `approver`, `viewer`; reconciliation is `admin`-only), and injects the static Lens query token server-side; the SPA sees neither the workspace UUID nor the Lens token. Unknown `/v1/lens/*` paths return 404 and are never forwarded. When `WFP_LENS_QUERY_URL` and `WFP_LENS_QUERY_TOKEN` are not both set, the six routes return `503 lens-unconfigured`.
- **Core passthrough** — with `WFP_DEV_PROXY=1` (default off in `config.ts`; the Helm chart sets it to `1`), `GET`/`HEAD /v1/*` is forwarded to Core, plus a closed write allowlist:
  - `POST /v1/approvals/{id}/decision`
  - releases: `POST /v1/workspaces/{ws}/releases`, `PATCH`/`DELETE /v1/workspaces/{ws}/releases/{ns}/{name}`
  - workspaces and projects: `POST /v1/workspaces`, `PATCH`/`DELETE /v1/workspaces/{ws}`, `POST /v1/workspaces/{ws}/projects`, `PATCH`/`DELETE /v1/workspaces/{ws}/projects/{project}`
  - role bindings: `POST`/`DELETE` under `/v1/workspaces/{ws}/role_bindings`, `/v1/workspaces/{ws}/projects/{project}/role_bindings`, and `POST`/`DELETE /v1/platform/role_bindings`
  - custom roles: `POST`/`PATCH`/`DELETE` under `/v1/workspaces/{ws}/roles`
  - identity: `PATCH /v1/users/{id}`, `POST /v1/groups`, `POST`/`DELETE /v1/groups/{id}/members`
  - service accounts and tokens: `POST`/`PATCH`/`DELETE` under `/v1/workspaces/{ws}/service_accounts`, `POST`/`DELETE .../{id}/tokens`
  - sessions: `DELETE /v1/auth/sessions/{id}`
  - dashboard deep-link mint: `POST /v1/workspaces/{ws}/dashboard/links`
  - publish manifest report: `PUT /v1/publish/sessions/{id}/manifest`
  - publish session cancel: `DELETE /v1/publish/sessions/{id}`

  Writes outside that allowlist return 404, as does any `/v1/*` request when `WFP_DEV_PROXY` is off (except the Lens routes above).
- **Direct BFF routes** (not gated by `WFP_DEV_PROXY`):
  - `POST /link/exchange` — validates a compact JWS deep-link token (`ES256`/`EdDSA`) against Core's cached `/.well-known/jwks.json` (audience `weftplane-console`, `iss` matching the expected issuer, `exp - iat` ≤ 300 s, required `sub`, `jti`, `wfp_ws`, and `wfp_view` claims). Core mints tokens through `POST /v1/workspaces/{ws}/dashboard/links` with issuer `https://core.weftplane.internal` by default; the BFF defaults the expected issuer to that same value and accepts `WFP_LINK_ISSUER` (or `WFP_CORE_ISSUER`) as an override when Core is configured with a custom `CORE_LINK_ISSUER`. Issuer equality is always enforced, so a mismatched issuer is rejected. Accepted `jti` values are tracked in a bounded per-process in-memory cache keyed by issuer + `jti` until token expiry, and replay is rejected. Returns `{workspace, view, subject, exp, fallback}`; unknown views fall back to `/lens/traces`. Errors are 400 `invalid-link-token`, 400 `link-replayed`, 410 `link-expired`, or 502 `jwks-unavailable`; tokens are never logged or echoed. The replay cache is per pod and not shared across replicas.
  - `POST /publish/session` — sends the descriptor to Core's live `POST /v1/workspaces/{ws}/publish/sessions` session proxy (raw passthrough to Registry, returning 201 `{session, report, pushPlan}`), preceded by strict C3 descriptor validation (unknown fields refused, descriptor/instructions/readme/license/evals/assets/JSON-Schema size caps, label and referral limits, agent `instructionsDigest`, secret-shaped key refusal). Workspace names must be 2-32 characters matching `[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])` and session names 3-63 characters, matching Core and Registry. The validated descriptor is serialized once, sent verbatim in the session request, and reused byte-for-byte as the OCI config blob. Core's response must carry a UUID `session.id` and `workspaceId`, matching `artifactKey`/`version`, the required `report`, and a `pushPlan` with positive `maxArtifactBytes`/`maxLayerBytes`/`maxLayers` limits; malformed envelopes are rejected with 502 `upstream`. The legacy `.../publishes` fallback is attempted only on 405 or a plain route-missing 404 for older Core builds (a Core `application/problem+json` 404 such as unknown workspace is relayed without fallback), and a fallback response must satisfy the same envelope or the BFF returns `503 publish-unavailable`. Push credentials, if an older plan carries them, are used only for OCI auth and stripped from the response. The BFF keeps the session-bound flow in memory keyed by `sha256(bearer):sessionId`, expiring at the earlier of Core's `session.expiresAt` and 900 s (bounded), and returns `{session, report, pushPlan, artifact?}`. Core's safe response headers (`X-Weftplane-Degraded`, `Retry-After`, `RateLimit-Limit`/`-Remaining`/`-Reset`, `X-Request-Id`) are relayed on session create success and errors. Push-plan repository URLs may use plain `http` only for localhost, loopback/IP-literal RFC 1918 private addresses, `.local`, and `.svc(.cluster.local)` service names (DNS names that merely start with private ranges are rejected); other hosts require `https`.
  - `POST /publish/push` — checks the session flow and descriptor digest, validates C3 layer media types, allowed/required layers, base64, sizes (≤ 8 layers, ≤ 256 MiB total, per-type caps), and agent `instructionsDigest`, then pushes the raw descriptor config blob, layers, manifest digest, and version tag. Manifest schema v2 carries fixed annotations (`org.opencontainers.image.created`, `org.opencontainers.image.version`, `io.weftplane.name`, `io.weftplane.type`, `io.weftplane.workspace`) with layers in fixed media-type order. OCI failures surface as 502 `oci-push-failed` without leaking upstream details.
  - `POST /publish/commit` — requires a pushed and manifest-reported flow for the caller's session, then relays Core's `POST /v1/workspaces/{ws}/publishes` commit with a deterministic idempotency key and a `sessionId#manifestDigest` staging reference. Core's 201 is returned verbatim (`sessionId`, `artifactId`, `versionId`, `version`, `digest`, `releaseDigest`, `policyState`, `policyPending`, optional `decisionId`, `verification`, `validation`) or its error Problem verbatim, preserving safe Core headers (`X-Weftplane-Degraded`, `Retry-After`, `RateLimit-*`, `X-Request-Id`).
  - When `WFP_DEV_PROXY=1`, `GET /v1/publish/sessions/{id}`, `PUT /v1/publish/sessions/{id}/manifest`, and `DELETE /v1/publish/sessions/{id}` are forwarded to Core with the flow's `workspace` query parameter added when absent; a successful manifest PUT with a matching `manifestDigest` marks the flow as reported for `/publish/commit`. `POST /v1/workspaces/{ws}/dashboard/links` is forwarded to Core with the request body, `Content-Type`, `Idempotency-Key`, and response status/headers/body (including `no-store`) preserved.
- `POST /csp-report` for CSP violation reports.

All handled BFF routes other than the `GET /auth/login` and `GET /auth/callback` navigations require the `X-Weftplane-Console: 1` header. Paths under `/auth/*` outside the closed set return 404. The static SPA surface accepts only `GET`/`HEAD`; other methods return 405.

The access token lives in SPA memory; the refresh token is an `HttpOnly`, `SameSite=Strict` cookie scoped to `/auth`, rotated on every refresh. The BFF keeps session state in memory only (keyed by refresh-token hash) and drops it on logout or refresh-family revocation. Auth paths:

- **Session pickup** (`POST /auth/session/pickup`) exchanges an `id_token` at Core `POST /v1/auth/sessions` or a one-time bootstrap token at Core `POST /v1/auth/bootstrap/session`; the response forwards Core's bootstrap `provisioned` object. Disable with `WFP_DISABLE_PICKUP=1`.
- **OIDC authorization code + PKCE** activates when `WFP_IDP_AUTHORIZE_URL`, `WFP_IDP_TOKEN_URL`, `WFP_IDP_CLIENT_ID`, and `WFP_CONSOLE_URL` are configured. `GET /auth/login` redirects to the IdP authorize URL with state, nonce, PKCE S256, and `redirect_uri=<WFP_CONSOLE_URL>/auth/callback`; the callback checks the single-use state cookie, exchanges the code server-side, and creates the Core session.

The BFF applies a strict CSP and security headers on every response (`default-src 'none'`, `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`). `upgrade-insecure-requests` is env-gated via `WFP_CSP_UPGRADE_INSECURE_REQUESTS` (default on; disable for plain-HTTP deployments). `WFP_CSP_REPORT_ONLY=1` sends the policy as `Content-Security-Policy-Report-Only`.

## Functional surfaces and known limits

All routes that were placeholders in earlier releases are implemented: `/publish`, `/deploy/new`, `/lens/deploy-events`, `/lens/reconciliation`, `/admin/workspaces`, `/settings/sessions`, and `/link`.

- **Admin shells** (`/admin/workspaces`, `/admin/projects`, `/admin/users`, `/admin/service-accounts`) call the Core IAM REST endpoints through the allowlisted BFF routes above. Workspace-scoped bindings use the workspace role-binding endpoint, project-scoped bindings use the project endpoint (`scope: "project"` or `"resource"`), and platform bindings use the platform endpoint. Workspace delete requires typing the workspace name and notes the seven-day grace period; group membership changes take effect at next login; service-account and API tokens are revealed once with a prefix retained afterward.
- **Sessions** (`/settings/sessions`) lists the caller's auth sessions from Core and marks the current session via the access JWT `sid` claim; revoking the current session signs out of the Console.
- **Policies** (`/policies`) lets you author a pack draft in the browser against Gate's `gate.weftplane.io/v1` CEL environment, check CEL syntax (parse-only — expressions are never evaluated in the browser; Gate remains authoritative), insert only the eight built-ins registered in Gate's current CEL environment (`wp.digestPinned`, `wp.publishCommitted`, `wp.deployVisible`, `wp.signatureVerified`, `wp.sbomPresent`, `wp.scanFresh`, `wp.vulnsBelow`, `wp.quotaWithin`), review baseline rules, and copy an `AgentPolicy` JSON preview aligned to the CRD (`spec.scope`, `spec.rules[].id/type/cel/rego/action/message`, `spec.enforcement.mode` — no `severity` or `approval` fields). Seven documented future built-ins are listed separately and marked planned/not insertable because Gate does not implement them. Persisting is disabled because **Core has no policy CRUD proxy yet (OQ-console-01)**; the page states this explicitly and the Save button is disabled. Apply packs through the operator out of band. The recorded pack snapshot remains read-only display data; decisions and the hash chain live in `/policies/decisions` and `/audit`.
- **Deploy wizard** (`/deploy/new`) resolves the chosen artifact to a pinned digest, submits a Core release request with optional replicas/runtime/values, and treats Gate admission as authoritative. `secretKeyRef` value sources carry only secret name and key — the Console never resolves secret values. The form does not send `target.cluster`: Core rejects a non-empty `target.cluster` with 422 `validation-failed` and writes no AgentRelease until Fleet placement routing exists, so placement across management/remote clusters is not offered yet; optional replicas remain under `target.replicas`.
- **Publish dependency** (`/publish`) drives the live Core publish flow: `POST /publish/session` (`POST /v1/workspaces/{ws}/publish/sessions` returning 201 `{session, report, pushPlan}`; the legacy `.../publishes` route is attempted only on 405 or a plain route-missing 404 for older Core, not on a Core problem 404, and `503 publish-unavailable` is returned only when no compatible session contract is available), `POST /publish/push`, manifest report via `PUT /v1/publish/sessions/{id}/manifest?workspace=…`, session polling via `GET /v1/publish/sessions/{id}?workspace=…`, cancel via `DELETE /v1/publish/sessions/{id}?workspace=…`, and `POST /publish/commit`. Session/push request bodies are capped at 2 MiB and 32 MiB respectively; the descriptor JSON validated at session creation is serialized once, sent in the session request, and preserved byte-for-byte as the config blob, and the SPA refuses a commit until the manifest has been pushed and reported. A Core commit 201 carrying `releaseDigest`/`policyState`/`policyPending` shows a pending-policy banner when `policyPending` is true rather than a completed-policy claim. Core error Problems (422/409/403/503) and safe degraded/rate-limit headers are relayed verbatim.
- **Deep links** (`/link?slt=…`) strip the token from the URL via `history.replaceState`, keep it in memory only for the exchange, and store only the pending destination (workspace, view, expiry) for sign-in pickup. Anonymous visitors are sent to `/login` with a pending notice; expired links show an expired notice instead of a destination. Signed-in visitors in another workspace get a workspace-switch prompt; the default dashboard consumes the pending destination after sign-in.
- **Telemetry** — Lens pages carry the notice that operational telemetry is not the audit chain (A2); audit records live in Governance → Audit.

## Layout

| Path | What |
|---|---|
| `packages/design-tokens` | Brand palette as primitives → semantics → light/dark/high-contrast themes; CSS custom properties + TS constants with contrast validation |
| `server` | BFF: `/auth/*` session routes, Lens query proxy, closed `/v1/*` passthrough allowlist, `/publish/*`, `/link/exchange`, security headers/CSP, static SPA serving |
| `web` | SPA: shell + routes for catalog, publish, deployments, deploy wizard, approvals, policies, audit, admin, sessions, link, and Lens views |
| `charts/weftplane-console` | Helm chart (image, ingress, network policy, cookie/CSP/dev-proxy/pickup/Lens/IdP/link values); see its [README](charts/weftplane-console/README.md) |
| `fixtures/core-openapi.yaml` | Vendored copy of Core's `api/openapi.yaml`; `web/src/api/schema.d.ts` is generated from it with a CI drift gate |

## Develop

Requires Node 22+ and pnpm 10.

```sh
pnpm install
pnpm dev                                   # BFF on :8090 (WFP_COOKIE_SECURE=0 WFP_DEV_PROXY=1)
pnpm --filter @weftplane/console-web dev   # Vite dev server on :5173 (proxies /auth, /v1, /csp-report to :8090)
pnpm build                                 # BFF + SPA build
pnpm lint
pnpm test
```

## Install with Helm

The chart is published as an OCI artifact; the image defaults to
`ghcr.io/weftplane/console:v1.0.10` (derived from `appVersion`). Chart 1.0.10 /
image v1.0.10 are the current release. Pin the image by digest with
`--set image.digest=sha256:<64 lowercase hex>` (renders `repository@digest`;
malformed digests fail render). The `Dockerfile` pins both `node:22-alpine`
stages by multi-arch index digest.

The `console` image and `weftplane-console` OCI chart are keyless cosign-signed.
Images carry SPDX JSON SBOM and SLSA-lite provenance attestations (verified
in-workflow), and each release creates a GitHub release with the chart package
attached; both come from the shared `component-release.yml` workflow in
`weftplane/weftplane`, which requires a successful `ci.yml` push run on `main`
for the tagged commit before publishing.

```sh
helm upgrade --install weftplane-console oci://ghcr.io/weftplane/weftplane-console \
  --version 1.0.10 \
  --namespace weftplane --create-namespace \
  --set console.url=http://console.weftplane.local \
  --set core.url=http://weftplane-core.weftplane.svc.cluster.local:8081
```

For plain-HTTP demo installs also set `cookieSecure="0"` and
`csp.upgradeInsecureRequests=false`. Configure `lens.queryUrl` plus
`lens.queryTokenSecret`, the IdP trio (`idp.authorizeUrl`, `idp.tokenUrl`,
`idp.clientId`) with `console.url`, and `link.issuer` only when Core mints deep
links with a custom `CORE_LINK_ISSUER`. The BFF defaults the expected issuer to
Core's default `https://core.weftplane.internal`; set `link.issuer`
(`WFP_LINK_ISSUER`) or `link.coreIssuer` (`WFP_CORE_ISSUER`) if Core uses a
different issuer. The chart
defaults `ingress.bodySize` to `32m` (the publish push limit) and its `core`
NetworkPolicy profile is least-privilege: grant OCI registry egress through
`networkPolicy.extraEgress` (or use `networkPolicy.profile=open` for demos).
With SSO enabled, IdP egress is fail-closed: set `networkPolicy.idpNamespace`
(in-cluster IdP), `networkPolicy.idpCIDR` (external IdP CIDRs), or explicitly
`networkPolicy.idpAllowAny=true`; an empty namespace without an opt-in fails
render. `networkPolicy.idpCIDR` entries are strictly validated IPv4/IPv6 CIDRs
(`<ip>/<prefix>`, no whitespace or zone) and catch-all `/0` entries fail render
unless `networkPolicy.idpAllowAny=true`; `networkPolicy.idpAllowAny` must be a
boolean (a string such as `"true"` fails render). When `lens.queryUrl` is set, Lens egress targets
`lens.egressNamespace`, which defaults to the release namespace.
The umbrella chart `oci://ghcr.io/weftplane/weftplane` composes this chart.
See [charts/weftplane-console/README.md](charts/weftplane-console/README.md)
for the full value table and security posture.

## Configuration

BFF environment variables (defaults from `server/src/config.ts`;
`WFP_CSP_UPGRADE_INSECURE_REQUESTS` is read in `server/src/headers.ts`):

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8090` | BFF listen port |
| `WFP_CORE_URL` | `http://localhost:8081` | Core REST base URL |
| `WFP_WEB_DIST` | `web/dist` | Built SPA directory |
| `WFP_CONSOLE_URL` | — | Public Console origin; derives the OIDC redirect URI `<url>/auth/callback` |
| `WFP_IDP_AUTHORIZE_URL` | — | IdP authorization endpoint (enables SSO together with the next two) |
| `WFP_IDP_TOKEN_URL` | — | IdP token endpoint (server-side code exchange) |
| `WFP_IDP_CLIENT_ID` | — | OIDC client id |
| `WFP_DISABLE_PICKUP` | `false` | Set to `1`/`true` to close session pickup |
| `WFP_DEV_PROXY` | `false` | Set to `1` to enable the `/v1/*` Core GET/HEAD passthrough and closed write allowlist (does not gate Lens routes) |
| `WFP_COOKIE_SECURE` | `true` | Set to `0` for plain-HTTP demos |
| `WFP_CSP_REPORT_ONLY` | `false` | Send CSP as report-only |
| `WFP_CSP_UPGRADE_INSECURE_REQUESTS` | `true` | Set to `0` for plain-HTTP deployments |
| `WFP_LENS_QUERY_URL` | — | Lens Connect-JSON query base URL; with `WFP_LENS_QUERY_TOKEN` enables the six `/v1/lens/*` routes (independent of `WFP_DEV_PROXY`) |
| `WFP_LENS_QUERY_TOKEN` | — | Lens query token injected server-side |
| `WFP_LINK_ISSUER` | `https://core.weftplane.internal` | Expected `iss` for `/link` deep-link tokens (Core's default `CORE_LINK_ISSUER`); falls back to `WFP_CORE_ISSUER` when unset. A token with any other issuer is rejected with `400 invalid-link-token` |
| `WFP_CORE_ISSUER` | — | Fallback alias for `WFP_LINK_ISSUER` |

## License

Apache-2.0.
