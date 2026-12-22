Vendored snapshot of weftplane-core's `api/openapi.yaml` (spec info version
`0.3.0-a2`). It is not automatically synced and is not guaranteed to match
current Core main.

`pnpm --filter @weftplane/console-web generate:client` regenerates
`web/src/api/schema.d.ts` from this file with `openapi-typescript`; CI reruns
the generator and fails if the checked-in output differs. The hand-written
client in `web/src/api/` targets the served shapes, and
`web/src/api/schema-check.ts` is a compile-time guard that keeps those types
aligned with the generated schema.
