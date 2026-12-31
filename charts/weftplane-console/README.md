# weftplane-console Helm chart

Deploys the Weftplane Console: one non-root container serving the static React
SPA and the Node BFF on port 8090, fronted by a Service on port 80, an optional
Ingress, and a least-privilege egress NetworkPolicy.

- Chart: `weftplane-console` version `1.0.10` (current release)
- Image: `ghcr.io/weftplane/console:v1.0.10` (default tag is `v<appVersion>`);
  pin a digest with `image.digest=sha256:<64 lowercase hex>`, which renders
  `repository@digest` and ignores `image.tag` (malformed digests fail render).
  The image's `Dockerfile` pins both `node:22-alpine` stages by multi-arch index
  digest.

## Install

Published OCI chart (multi-arch image, chart pulled anonymously):

```sh
helm upgrade --install weftplane-console oci://ghcr.io/weftplane/weftplane-console \
  --version 1.0.10 \
  --namespace weftplane --create-namespace \
  --set console.url=http://console.weftplane.local \
  --set core.url=http://weftplane-core.weftplane.svc.cluster.local:8081
```

From a checkout:

```sh
helm upgrade --install weftplane-console ./charts/weftplane-console \
  --namespace weftplane --create-namespace
```

For plain-HTTP demo installs behind ingress, also set
`--set cookieSecure="0" --set csp.upgradeInsecureRequests=false`.
`console.url` must be the browser-facing origin (no trailing slash) whenever
SSO is enabled: the redirect URI is derived as `<console.url>/auth/callback`.

The umbrella chart `oci://ghcr.io/weftplane/weftplane` composes this chart as
`console`; use this chart directly only for component-level installs.

## Values

| Key | Default | Description |
|---|---|---|
| `fullnameOverride` | `weftplane-console` | Stable resource names: Deployment, Service, and NetworkPolicy render as `weftplane-console` regardless of release name (the umbrella Ingress and cross-chart service references assume it) |
| `image.repository` | `ghcr.io/weftplane/console` | Console image repository |
| `image.tag` | `""` | Image tag; empty defaults to `v<Chart.AppVersion>` (`v1.0.10`); ignored when `image.digest` is set |
| `image.digest` | `""` | Optional `sha256:<64 lowercase hex>` digest pin; renders `repository@digest` and fails render when malformed |
| `image.pullPolicy` | `IfNotPresent` | Image pull policy |
| `console.url` | `http://localhost:5173` | Public Console origin (CSP, PKCE redirect URI) |
| `core.url` | `http://weftplane-core.weftplane.svc.cluster.local:8081` | In-cluster Core REST base URL (BFF-only) |
| `lens.queryUrl` | `""` | Lens Connect-JSON query endpoint; empty makes `/v1/lens/*` return `503 lens-unconfigured` |
| `lens.queryTokenSecret` | `""` | Secret holding the raw Lens query token |
| `lens.queryTokenKey` | `lens-query-token` | Key in `lens.queryTokenSecret` |
| `lens.egressNamespace` | `""` | Namespace allowed to reach the Lens query port under the `core` policy profile; empty falls back to the release namespace (umbrella layout) |
| `lens.egressPort` | `9443` | Lens query port allowed under the `core` profile |
| `idp.authorizeUrl` | `""` | IdP authorization endpoint (browser-facing); enables OIDC + PKCE when all three IdP values and `console.url` are set |
| `idp.tokenUrl` | `""` | IdP token endpoint (BFF-facing) |
| `idp.clientId` | `""` | OIDC client id |
| `link.issuer` | `""` | Expected issuer for `/link` deep-link tokens (`WFP_LINK_ISSUER`); empty uses `link.coreIssuer` or Core's default `https://core.weftplane.internal`. Set only when Core mints links with a custom `CORE_LINK_ISSUER` |
| `link.coreIssuer` | `""` | Fallback expected issuer (`WFP_CORE_ISSUER`) when `link.issuer` is empty; empty uses Core's default `https://core.weftplane.internal` |
| `csp.upgradeInsecureRequests` | `true` | Send `upgrade-insecure-requests` in the BFF CSP; set `false` for plain HTTP |
| `cookieSecure` | `"1"` | Set `"0"` so the refresh cookie omits `Secure` on plain HTTP |
| `devProxy` | `"1"` | Enable the closed `/v1/*` BFF surface (Core GET/HEAD plus the allowlisted write routes) |
| `pickupDisabled` | `"1"` | Set `"0"` to enable session pickup (`POST /auth/session/pickup`) |
| `replicaCount` | `1` | Deployment replicas (session state is in-memory per pod) |
| `resources` | 50m/64Mi requests, 256Mi limit | Container resources |
| `service.type` | `ClusterIP` | `ClusterIP`, `NodePort`, or `LoadBalancer` |
| `service.nodePort` | `""` | Static NodePort when `service.type=NodePort`; empty lets the cluster allocate |
| `ingress.enabled` | `true` | Create an Ingress |
| `ingress.className` | `nginx` | Ingress class |
| `ingress.host` | `console.weftplane.local` | Ingress host |
| `ingress.tls` | `false` | Enable TLS block for `ingress.host` |
| `ingress.bodySize` | `"32m"` | nginx `proxy-body-size` annotation; must cover the 32 MiB publish push limit; empty omits it |
| `networkPolicy.enabled` | `true` | Create the egress NetworkPolicy (must be a real boolean; a null or non-boolean value fails the render); `false` omits it and skips template validation of `idpCIDR`/`idpAllowAny` while `values.schema.json` still rejects non-boolean, non-null `idpAllowAny` values (Helm does not enforce `type: boolean` for `null`; cluster-wide policy escape hatch) |
| `networkPolicy.profile` | `core` | `core` = least-privilege egress (Core, DNS, Lens, IdP, extraEgress); `open` = all egress (explicit dev/demo opt-in) |
| `networkPolicy.coreNamespace` | `weftplane` | Core namespace allowed by the `core` profile |
| `networkPolicy.corePort` | `8081` | Core port allowed by the `core` profile |
| `networkPolicy.idpNamespace` | `""` | IdP namespace allowed on `idpPort` when `idp.authorizeUrl` is set (in-cluster IdP) |
| `networkPolicy.idpPort` | `443` | IdP egress port |
| `networkPolicy.idpCIDR` | `[]` | Strict IPv4/IPv6 CIDRs (`<ip>/<prefix>`, no whitespace or zone) allowed on `idpPort` when `idpNamespace` is empty (external IdP); malformed entries fail render, and catch-all (`/0`) entries fail render unless `idpAllowAny=true` |
| `networkPolicy.idpAllowAny` | `false` | Boolean opt-in to allow any-destination IdP egress on `idpPort`; non-boolean values (e.g. the string `"true"`) fail render |
| `networkPolicy.extraEgress` | `[]` | Extra NetworkPolicy egress rules appended to the `core` profile |

## Publish egress and request size

Artifact publishing runs in the BFF through Core's live publish-session flow:

- `POST /publish/session` validates a strict C3 descriptor, workspace name
  (2-32 chars), and session name (3-63 chars) (2 MiB request-body cap), and
  calls Core's `POST /v1/workspaces/{ws}/publish/sessions` proxy, which returns
  201 `{session, report, pushPlan}`. The BFF requires the Core envelope's UUID
  `session.id`/`workspaceId`, matching `artifactKey`/`version`, `report`, and
  positive `maxArtifactBytes`/`maxLayerBytes`/`maxLayers` plan limits; malformed
  responses return 502 `upstream`. The legacy `.../publishes` route is attempted
  only on 405 or a plain route-missing 404 for older Core builds (a Core
  `application/problem+json` 404 such as unknown workspace is relayed without
  fallback) and must satisfy the same envelope or the BFF returns
  `503 publish-unavailable`. The validated descriptor is serialized once and
  reused byte-for-byte as the OCI config blob. Legacy push credentials, if a
  plan carries them, are used only for OCI auth and stripped from the response.
  Core degraded/rate-limit/request-id headers are relayed.
- `POST /publish/push` (32 MiB request-body cap) validates C3 layers (at most
  8 layers, 256 MiB total, per-type caps, required layers and agent
  `instructionsDigest`) and pushes the raw descriptor config blob, layers,
  manifest digest and version tag to the repository in Core's push plan. The
  manifest is schema v2 with fixed annotations; layer order is fixed.
- `PUT /v1/publish/sessions/{id}/manifest` reports the manifest to Core;
  `GET /v1/publish/sessions/{id}` polls it and `DELETE /v1/publish/sessions/{id}`
  cancels it. When the BFF knows the flow, it adds the flow's `workspace` query
  parameter if absent.
- `POST /v1/workspaces/{ws}/dashboard/links` is forwarded to Core with the
  request body, `Content-Type`, `Idempotency-Key`, and response status, headers
  (including `no-store`), and body preserved.
- `POST /publish/commit` relays Core's commit (`POST
  /v1/workspaces/{ws}/publishes`) and returns Core's 201 (`digest`,
  `releaseDigest`, `policyState`, `policyPending`, optional `decisionId`,
  `verification`, `validation`) or error Problem verbatim, preserving safe Core
  headers.

The session flow lives in BFF memory only (keyed per caller and session,
expiring at the earlier of Core's `session.expiresAt` and 900 s, bounded), so
publish within one pod and do not expect a flow to survive a restart.
Push-plan repository URLs may use plain `http` only for
localhost, loopback/IP-literal RFC 1918 private addresses, `.local`, and
`.svc(.cluster.local)` service names; DNS names that merely start with private
ranges are not treated as IPs, and other hosts require `https`. Under the `core` NetworkPolicy profile, grant
egress to the registry with `networkPolicy.extraEgress` (or use
`networkPolicy.profile=open` in a demo environment). `ingress.bodySize`
defaults to `32m`, which covers the push request-body cap.

```yaml
networkPolicy:
  extraEgress:
    - to:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: registry
      ports:
        - protocol: TCP
          port: 5000
```

## IdP and deep links

Setting `idp.authorizeUrl` requires `idp.tokenUrl`, `idp.clientId`, and
`console.url`; templating fails otherwise. Under the default `core`
NetworkPolicy profile, IdP egress is fail-closed: with `idp.authorizeUrl` set
and `networkPolicy.idpNamespace` empty, rendering fails unless
`networkPolicy.idpCIDR` lists the external IdP's CIDRs or
`networkPolicy.idpAllowAny=true` explicitly opts in to any destination on
`idpPort`. `networkPolicy.idpCIDR` entries are validated strictly: IPv4
octets 0–255 with prefix 0–32, or IPv6 hex groups (1–4 digits, at most one
`::`, fewer than 8 groups with `::`) with prefix 0–128, with no whitespace or
zone identifier; malformed entries fail render. Catch-all entries (prefix
length 0 for either family) fail render unless `networkPolicy.idpAllowAny=true`.
`networkPolicy.idpAllowAny` must be a boolean; string values such as `"true"`
fail render. `networkPolicy.profile=open` (all egress) is a separate explicit
dev/demo opt-in. When `lens.queryUrl` is set, Lens egress targets
`lens.egressNamespace`, falling back to the release namespace when it is
empty. With no IdP configured, session pickup can be enabled with
`pickupDisabled="0"`. Core mints deep links through
`POST /v1/workspaces/{ws}/dashboard/links` (which the Console forwards through
its closed allowlist) with issuer `https://core.weftplane.internal` by default.
Deep-link validation (`POST /link/exchange`) checks the token signature against
Core's `/.well-known/jwks.json` and requires `iss` to equal Core's default
issuer, or `link.issuer` / `link.coreIssuer` (`WFP_LINK_ISSUER` /
`WFP_CORE_ISSUER`) when configured for a custom `CORE_LINK_ISSUER`; any other
issuer is rejected. Deep-link tokens
must carry `sub`, `jti`, `wfp_ws`, and `wfp_view`, with an expiry no more than
300 s after `iat` (Core's default TTL). Accepted `jti` values are tracked in a
bounded in-memory cache per pod until token expiry and replayed tokens are
rejected with `400 link-replayed`; the cache is not shared across replicas.

## Security posture

- Container runs as UID/GID 1000, non-root, read-only root filesystem, no
  privilege escalation, all capabilities dropped.
- Both `Dockerfile` stages pin `node:22-alpine` by multi-arch index digest;
  deployments can pin the console image with `image.digest`.
- NetworkPolicy defaults are fail-closed: the `core` profile allows only Core,
  DNS, Lens (scoped), IdP (scoped or explicit CIDR/`idpAllowAny` opt-in), and
  explicit `extraEgress` rules; any-destination egress requires an explicit
  opt-in.
- Readiness/liveness probes call `GET /auth/config` with the
  `X-Weftplane-Console: 1` header.
- The BFF applies strict CSP and security headers; the Ingress repeats the
  framing/content-type/referrer headers at the edge.
- No inline script/style is emitted by the built SPA.

## Upgrade and uninstall

```sh
helm upgrade weftplane-console oci://ghcr.io/weftplane/weftplane-console --version 1.0.10 -n weftplane
helm uninstall weftplane-console -n weftplane
```

Session state is in-memory only and refresh families are dropped on pod
restart; users sign in again.

## License

Apache-2.0.
