# weftplane-console — changelog

## v1.0.10 (2026-12-31)

Release train: Node base image digest pin (node:22-alpine multi-arch index digest), fail-closed NetworkPolicy defaults (idpCIDR/idpAllowAny, lens.egressNamespace default ""), optional image.digest, stable fullnameOverride weftplane-console with null-safe guard, README/values comment updates, and migration to the shared component-release.yml workflow.

### Changed

- **Node base image digest pin.** `Dockerfile` pins both `node:22-alpine`
  stages to the multi-arch index digest
  `sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400`
  (`node:22-alpine@sha256:...`), removing the mutable tag reference.
- **Fail-closed NetworkPolicy defaults.** With `idp.authorizeUrl` set and
  `networkPolicy.idpNamespace` empty, rendering now fails unless the external
  IdP's CIDRs are listed in the new `networkPolicy.idpCIDR` array (default
  `[]`) or the new `networkPolicy.idpAllowAny` is explicitly set to `true`
  (default `false`); the implicit any-destination TCP 443 rule is gone.
  `networkPolicy.idpCIDR` entries are validated strictly (`<ip>/<prefix>`, no
  whitespace or zone; IPv4 octets 0-255 and prefix 0-32; IPv6 hex groups
  1-4 digits, at most one `::`, fewer than 8 groups with `::`, prefix 0-128),
  catch-all `/0` entries fail render unless `networkPolicy.idpAllowAny=true`,
  and `networkPolicy.idpCIDR` must be a list of strings while
  `networkPolicy.idpAllowAny` must be a boolean (string `"true"` fails render).
  The new `lens.egressNamespace` default is `""`, falling back to the release
  namespace when `lens.queryUrl` is set (umbrella layout) while keeping the
  explicit override. The `open` policy profile remains an explicit dev/demo
  opt-in; secure defaults (`cookieSecure="1"`,
  `csp.upgradeInsecureRequests=true`, `pickupDisabled="1"`) are unchanged.
- **Chart image digest support.** New optional `image.digest` (default `""`):
  when set to `sha256:<64 lowercase hex>`, the Deployment renders
  `repository@digest` and ignores `image.tag`; malformed digests fail render.
  Otherwise the existing tag behavior is unchanged.
- **Stable resource names and NetworkPolicy null guard.** The chart now
  defaults `fullnameOverride: weftplane-console` so the Deployment, Service,
  and NetworkPolicy render as `weftplane-console` regardless of release name
  (the umbrella Ingress and cross-chart service references assume the stable
  name). `networkPolicy.enabled` must be a real boolean: a null or
  non-boolean value fails the render instead of silently dropping the
  NetworkPolicy.
- Chart README/values comment updates for the above (including the
  `fullnameOverride` default and the `networkPolicy.enabled` boolean
  requirement).
- **Dependency security overrides.** `pnpm-workspace.yaml` forces `js-yaml`
  4.3.3 (GHSA-2xrw-5p2q-h55j; previously 4.3.2 via `@redocly/openapi-core`)
  and `ws` 8.23.4 (GHSA-25qv-j4h4-x525, GHSA-8862-65x6-997w,
  GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr; previously 8.23.0 via jsdom);
  `pnpm-lock.yaml` regenerated with no other dependency changes.
- **Release workflow:** `.github/workflows/release.yml` is now a thin caller of
  the shared `component-release.yml` reusable workflow in `weftplane/weftplane`
  (pinned to `release-actions-v1`). Each release first waits for a successful
  `ci.yml` push run on `main` for the tagged commit, then guards the tag
  against the chart version, keyless cosign-sign the `console` image with SPDX
  JSON SBOM and SLSA-lite provenance attestations (verified in-workflow),
  keyless cosign-sign the OCI chart, and create a GitHub release with the chart
  package attached. Previously published artifacts are not retroactively
  signed.

## v1.0.9 (2026-12-30)

Reserved routes, Lens deploy events, admin IAM surfaces, policy authoring, deep
links, and the aligned publish backend ship in v1.0.9.

### Added

- **Reserved routes implemented.** `/publish` (browser artifact bundle builder,
  local SHA-256 hashing, validate-only and validate-and-push flows, push
  progress/abort, referral report, manifest report/poll, commit with
  `policyPending` display), `/deploy/new` (artifact picker, pinned-digest
  resolution, release submission, parked-approval outcome), `/lens/deploy-events`
  (real Lens `QueryDeployEvents` via the BFF), `/lens/reconciliation` (admin-only
  metering reconciliation query), `/admin/workspaces` (workspace
  create/rename/suspend/delete with 7-day purge notice), `/settings/sessions`
  (list/revoke sessions), and `/link` (deep-link exchange and post-login
  destination handoff).
- **Lens deploy events.** BFF route `GET /v1/lens/deploy-events` forwards to
  Lens `QueryDeployEvents` with `releaseNamespace`, `releaseName`, `timeRange`,
  `projectId`, and pagination inputs, keeping the existing workspace-UUID
  resolution and per-user role checks. The page no longer reads Core release
  describe events.
- **Admin IAM surfaces wired server-side.** Users, groups and group members,
  projects, workspace/project/platform role bindings, custom roles, service
  accounts, API tokens, and session revocation use the BFF's closed `/v1/*`
  write allowlist. Project role bindings use the project endpoint with
  `scope: "project"` (or `"resource"`) and never send a body `project`; the
  workspace binding form no longer exposes a project field. Anonymous shells
  are replaced by live IAM management views.
- **Policy pack authoring.** Local AgentPolicy pack editor aligned to the
  `AgentPolicy` CRD (`spec.scope`, `spec.rules[].id/type/cel/rego/action/message`,
  `spec.enforcement.mode`), parse-only CEL validation (never evaluated in the
  browser), baseline rule reference, CRD-aligned JSON preview, and
  recorded-snapshot packs kept read-only. Only Gate's eight implemented built-ins
  (`wp.digestPinned`, `wp.publishCommitted`, `wp.deployVisible`,
  `wp.signatureVerified`, `wp.sbomPresent`, `wp.scanFresh`, `wp.vulnsBelow`,
  `wp.quotaWithin`) are insertable; seven still-planned built-ins are listed
  separately as disabled. Persisting remains disabled until Core gains a policy
  CRUD proxy (OQ-console-01).
- **Deep links.** `/link/exchange` validates compact JWS tokens (`ES256`/`EdDSA`)
  against Core's JWKS, requires `sub`, `jti`, `wfp_ws`, `wfp_view`, and an
  `exp - iat` lifetime of at most 300 s (Core's default TTL), and enforces
  `iss` equality against the expected issuer. The expected issuer defaults to
  Core's `https://core.weftplane.internal` and can be overridden with
  `WFP_LINK_ISSUER` or `WFP_CORE_ISSUER`; mismatched issuers fail closed with
  `400 invalid-link-token`. Accepted `jti` values are recorded in a bounded
  per-process in-memory cache keyed by issuer + `jti` until token expiry, and
  replays are rejected with `400 link-replayed`; the cache is not shared across
  replicas.
- **Aligned publish backend.** `/publish/session` applies strict C3 descriptor
  validation (unknown-field refusal, descriptor/instructions/readme/license/
  evals/assets/JSON-Schema size caps, label/referral limits, agent
  `instructionsDigest`, secret-shaped key refusal), preserves the raw validated
  descriptor JSON as the config blob, and calls Core's live
  `POST /v1/workspaces/{ws}/publish/sessions` proxy returning 201
  `{session, report, pushPlan}`. Core's envelope is validated for UUID
  `session.id`/`workspaceId`, matching `artifactKey`/`version`, required
  `report`, and positive plan limits; malformed envelopes return
  502 `upstream`. The legacy `.../publishes` route is attempted only on 405 or
  a plain route-missing 404 for older Core builds; a Core
  `application/problem+json` 404 (e.g. unknown workspace) is relayed without
  fallback, and a fallback must satisfy the same envelope or returns
  `503 publish-unavailable`. Legacy push credentials, if present, are used only
  for OCI auth and stripped from the response. The BFF requires workspace names
  of 2-32 characters and session names of 3-63 characters, matching Core and
  Registry validation.
  `/publish/push` enforces C3 layer media types, required layers, per-type and
  total size caps (≤ 8 layers, ≤ 256 MiB total), base64, and agent
  `instructionsDigest`, then pushes the config blob, layers in fixed order,
  schema v2 manifest with fixed annotations, manifest digest, and version tag.
  Push-plan repository URLs accept plain `http` only for localhost, loopback
  and RFC 1918 IP literals, `.local`, and `.svc(.cluster.local)` service names;
  DNS names that merely start with private ranges are rejected, and other
  hosts require `https`. `/publish/commit` requires a pushed and manifest-reported flow and
  relays Core's commit with a deterministic idempotency key and
  `sessionId#manifestDigest` staging reference, returning Core's 201
  (`sessionId`, `artifactId`, `versionId`, `version`, `digest`, `releaseDigest`,
  `policyState`, `policyPending`, optional `decisionId`/`verification`/
  `validation`) or error Problem verbatim. Authenticated session GET, manifest
  PUT, and session DELETE traffic to Core gains the flow's `workspace` query
  parameter when absent, and `POST /v1/workspaces/{ws}/dashboard/links` is
  forwarded with status, headers, and body preserved. Core degraded,
  Retry-After, rate-limit, and request-id headers are relayed on publish
  responses. Flows remain in-memory, keyed by `sha256(bearer):sessionId`,
  expiring at the earlier of Core's `session.expiresAt` and 900 s, bounded.
- **Chart packaging.** Chart metadata set to `1.0.9` / `appVersion` `1.0.9`,
  with a chart README, configurable ingress `bodySize` (default `32m`),
  `link.issuer` / `link.coreIssuer`, and `networkPolicy.extraEgress`; values
  schema updated for the new values.
- **Behavioral tests.** Added `web/src/test/behavior.test.tsx` covering
  anonymous link handoff → login pickup, signed-in workspace switch prompt,
  current-session revoke → logout, typed workspace deletion and grace notice,
  `/deploy/new` digest/`secretKeyRef` submission, and the full publish
  validate → push → report → poll → commit flow. Server tests cover lens deploy
  events forwarding/authorization, Core-default link issuer/TTL and overrides,
  replay rejection, the live Core publish-session envelope/headers, dashboard
  link mint forwarding, session DELETE workspace-query forwarding, and the
  publish/commit contracts.

### Fixed

- **Project role bindings.** Creating a project-scoped binding previously
  posted to the workspace endpoint, which ignored the project field. The
  client and admin UI now use the project endpoint with `scope: "project"` or
  `"resource"`, list/delete through the project endpoints, and keep workspace
  bindings on the workspace endpoint.
- **Deploy events provenance.** `/lens/deploy-events` previously claimed Lens
  had no `QueryDeployEvents` and read Core release describe events; it now uses
  Lens's `QueryDeployEvents` RPC through the BFF.
- **Link issuer validation.** `/link/exchange` previously skipped issuer equality
  when the configured issuer was empty; it now defaults the expected issuer to
  Core's `https://core.weftplane.internal` (with `WFP_LINK_ISSUER`/
  `WFP_CORE_ISSUER` overrides) and always enforces equality, rejecting any other
  issuer with `400 invalid-link-token`. Token lifetime is capped at Core's
  300 s TTL.
- **Core publish/link contract alignment.** Fixed mismatches against Core's
  landed routes: default link issuer and TTL, dashboard link mint and session
  DELETE BFF allowlist with flow workspace query, strict Core 201
  `{session, report, pushPlan}` envelope validation, session-expiry-bounded
  flow TTL, Core commit field casing/201 shape, and safe Core header relay.
- **Policy preview/snippets.** The preview no longer emits `severity` or
  `approval` fields that are absent from the `AgentPolicy` CRD (and would be
  pruned), and only Gate-implemented CEL built-ins are insertable; planned
  built-ins are clearly separated.
- **Publish fallback, allowlist, and validation.** The publish-session fallback
  is attempted only on 405 or a plain route-missing 404; a Core
  `application/problem+json` 404 (such as unknown workspace) is relayed without
  fallback. A fallback accepts only a session create response that includes the
  UUID session/report/push-plan envelope; otherwise, or when both routes are
  unavailable, the BFF returns `503 publish-unavailable` (no fabricated success
  from Core's commit-shaped `/publishes` response). The write allowlist includes
  `DELETE /v1/publish/sessions/{id}` and
  `POST /v1/workspaces/{ws}/dashboard/links`, and session GET/PUT/DELETE paths
  receive the flow workspace query when absent. Plain `http` push-plan
  repositories are restricted to real loopback/private IP literals (`node:net`
  `isIP`), localhost, `.local`, and `.svc(.cluster.local)` hosts so DNS names
  like `10.evil.example` are rejected. Workspace names align to Core's 2-32
  character rule and session names enforce Registry's 3-63 character rule.
- **Deploy wizard placement.** Removed the optional cluster input from
  `/deploy/new`; the wizard sends `target.replicas` when set and never sends
  `target.cluster`, matching Core's 422 `validation-failed` rejection until
  Fleet placement routing exists. README deploy wording updated to match.
- **Documentation accuracy.** README and chart README now describe six Lens
  routes, real `QueryDeployEvents`, Core's default deep-link issuer and 300 s
  TTL, dashboard link mint forwarding, the live Core publish-session proxy and
  aligned C3 publish/commit flow, session cancel/workspace-query forwarding,
  request caps, project binding endpoints, and the 1.0.9 version
  metadata; overclaims about C2/legacy Core behavior and rule/approval editing
  were removed.
- Lens workspace authorization reads Core whoami bindings by `workspaceId`
  (UUID) and handles both built-in role strings and custom role objects.
- BFF allowlisted writes omit `content-type` and body when the request has no
  body, fixing bodyless DELETE/POST forwarding.
- Publish OCI parsing accepts explicit registry schemes or infers `http` only
  for in-cluster/local hosts, preserves literal `sha256:` in blob upload URLs,
  and validates manifest references.
- Web publish hashing passes a copied `ArrayBuffer` to WebCrypto so strict
  TypeScript builds accept the digest input.
- Permission and session views surface Core 403/Problem responses verbatim;
  operations telemetry is labeled as not the audit chain (A2).

## v1.0.8 (2026-12-16)

Approvals inbox renders Gate's wire form, and the decision POST reaches Core.

### Fixed

- **Empty approvals page.** Core proxies Gate's `ListApprovalsResponse`
  verbatim (protojson), so rows carry the Gate approval record
  (`subjectName`, `changeDigest`, `snapshottedObject`, …) rather than the
  Console's Release-shaped `Approval`. The inbox rendered release fields
  that the wire form does not have, so every row came out blank. The
  client now normalizes the Gate shape (artifact pins from the snapshot's
  annotations/spec, project derived from the `wp-*` namespace) and passes
  release-shaped rows through unchanged.
- **Decision POST refused by the BFF.** `POST
  /v1/approvals/<id>/decision` was outside the closed route set, so the
  SPA's approve/deny request 404'd. The dev-proxy route now admits exactly
  that path as a write, forwarding the JSON body and the
  `content-type`/`idempotency-key` headers with the caller's token.
- Regression tests: server route test for the decision POST (method,
  path, auth, body, idempotency key) and a web render test for the Gate
  protojson row shape.

## v1.0.7 (2026-12-12)

Chart-only release; the image is unchanged.

### Fixed

- The NetworkPolicy's IdP egress rule is now scoped instead of hardcoded
  to any destination on port 443. `networkPolicy.idpNamespace` selects the
  IdP's namespace via `namespaceSelector` and `networkPolicy.idpPort` sets
  the port (defaults: any destination, 443), so an in-cluster IdP such as
  Dex on port 5556 works under the least-privilege `core` profile.
- Rendering fails with a clear message when `idp.authorizeUrl` is set
  without `idp.tokenUrl` or `idp.clientId`; all three must be set together
  for the PKCE flow.
- Rendering also fails when `idp.authorizeUrl` is set but `console.url` is
  empty: the BFF derives the redirect URI as `<console.url>/auth/callback`,
  so an empty public origin would silently disable SSO.

## v1.0.6 (2026-12-11)

### Added

- **Bootstrap provisioning on first-run pickup.** Core's bootstrap
  session response may carry a `provisioned` object (default workspace,
  project, workspace-admin binding, and report). The BFF forwards it
  unchanged; the SPA stores it after bootstrap login, shows a success
  banner with the report, and reloads workspaces so the provisioned
  workspace is selected. When an older Core omits `provisioned`, the
  banner hints at `wftctl login --bootstrap-token` instead.
- Login copy states the bootstrap token is single-use, that the Console
  form and `wftctl login --bootstrap-token` are mutually exclusive, and
  that the form provisions the default workspace, project, and
  workspace-admin binding.

### Changed

- Vendored Core 1.0.6's OpenAPI spec into `fixtures/core-openapi.yaml`
  and regenerated `web/src/api/schema.d.ts`; pinned the
  `BootstrapProvisioned` shape on BFF/SPA types with forward-compatible
  passthrough of unknown fields and schema-check assertions.
- Workspace loading now ignores stale responses with a generation
  counter and clears state on sign-out; malformed non-array
  `provisioned.report` values are guarded.
- Added tests for bootstrap pickup provisioning, absent/malformed
  provisioning, workspace reload, banner dismissal, and status
  announcements.

## v1.0.5 (2026-12-09)

### Added

- Chart values `csp.upgradeInsecureRequests` (default `true`, wired to
  `WFP_CSP_UPGRADE_INSECURE_REQUESTS`), `service.type` (default
  `ClusterIP`), and optional `service.nodePort` (rendered only for
  `NodePort`) so the Console can run without an ingress on plain HTTP.
- Lens traces empty state now names the likely cause and where to fix
  it (Lens OTLP ingest bindings in the Administration manual).

### Fixed

- The BFF sends `upgrade-insecure-requests` only when
  `WFP_CSP_UPGRADE_INSECURE_REQUESTS` is not `0` or `false`, so plain
  HTTP deployments do not have requests rewritten to HTTPS.
- Added headers and Lens empty-state tests.

## v1.0.4 (2026-12-08)

### Fixed

- **Lens span protojson normalization.** Clean spans arrive without
  `errorType`, root spans without `parentSpanId`, and `statusCode` rides
  the numeric-string wire shape; without normalization every trace row
  rendered as errored and traces were attributed to child spans.
  `queryTraces` and `getTrace` now normalize decoded spans back to the
  declared shape; pinned with decode tests.

## v1.0.3 (2026-12-08)

### Fixed

- **401 retry authentication.** The 401 retry path re-evaluates the
  `Authorization` header per attempt, so a refreshed session token is
  actually used by the retried request.
- **Workspace list after pickup login.** Workspaces refetch when the
  session becomes authenticated, avoiding the mount-time race in the
  pickup flow.
- **`/auth/config` CSRF.** The config fetch sends the required
  `x-weftplane-console: 1` header instead of receiving 403 on every
  page.
- Added client-auth tests covering authorization header refresh.

## v1.0.2 (2026-12-07)

### Fixed

- Default `WFP_CORE_URL` now points at Core's REST port `8081` instead
  of `8080` (which is the MCP image container default). This aligns the
  standalone default with the chart's in-cluster default and network
  policy `corePort`; README updated.

## v1.0.1 (2026-12-05)

Republish of the image and chart from the consolidated post-GA `main`.

### Fixed

- The chart's fullname helper honors `fullnameOverride`, so resource
  naming can be pinned from values regardless of release name.

## v1.0.0 (2026-11-27)

Web console: catalog, deployments, approvals, audit, Lens dashboards.

## Added

- SPA shell with catalog and deployment views; design-token layer with
  build-time AA contrast validation (light/dark/high-contrast).
- BFF session layer: auth-code + PKCE login, refresh rotation, logout,
  session pickup; generated TypeScript client from Core's OpenAPI with
  a CI drift gate.
- Lens traces, usage, and cost pages with chart wiring and the Lens
  query proxy in the BFF.
- Approvals inbox, decision verbs, and overview wiring; audit viewer
  with decision records and chain verification; release timeline with
  rollback picker.
- Recorded policy packs, admin shells, and Q6 route cuts.
- Per-route accessibility sweep (axe-gated routes); Helm chart with
  ingress and network policy.

## Fixed

- The Lens query proxy used the wrong Connect service path; Lens pages
  now reach the `weftplane.lens.v1.LensQuery` service.
- Stale `loadMore` appends are aborted and `since` parsing guarded
  (no more duplicated audit rows on slow clicks).
- Bar fills render as SVG rects, not inline styles.
- The decision note is posted verbatim, never trimmed; the all-ready
  claim is suppressed when releases fetch fails.
- Lens success content-type pinned to `application/json`.
- react-router / vite / vitest upgraded to clear OSV advisories; BFF
  response headers hardened and unauthenticated growth bounded.
