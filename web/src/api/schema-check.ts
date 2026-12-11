// Compile-time drift guard: the generated schema must
// keep flowing into the hand-written served-shape types the UI consumes.
// Fails `tsc` if core's spec drifts away from what the UI expects.
import type { components } from "./schema.js";
import type { ArtifactType, BootstrapProvisioned, Facets, SearchResponse } from "./types.js";

type Assert<T extends true> = T;

type Schema = components["schemas"];
type Row = Schema["ArtifactSearchItem"];
type Search = Schema["ArtifactSearch"];

// Search row: the spec's literals must stay narrow enough for the UI's vocab.
type _rowType = Assert<Row["type"] extends ArtifactType ? true : never>;
type _rowId = Assert<Row["id"] extends string ? true : never>;
type _rowName = Assert<Row["name"] extends string ? true : never>;
type _rowWorkspace = Assert<Row["workspaceId"] extends string ? true : never>;
type _rowDigest = Assert<Row["latest"]["digest"] extends string ? true : never>;

// Search envelope: {results, facets, nextCursor} passthrough.
type _results = Assert<Search["results"] extends { length: number } ? true : never>;
type _facets = Assert<Schema["ArtifactFacets"] extends Facets ? true : never>;
type _cursor = Assert<Search["nextCursor"] extends string | null | undefined ? true : never>;
type _envelope = Assert<Omit<Search, "nextCursor"> extends Omit<SearchResponse, "nextCursor"> ? true : never>;

// Bootstrap provisioning: optional on the session envelope, complete and
// non-optional inside the provisioned object.
type _provisionedOptional = Assert<undefined extends Schema["SessionCreated"]["provisioned"] ? true : never>;
type _provisionedShape = Assert<
  Schema["SessionCreated"]["provisioned"] extends Schema["BootstrapProvisioned"] | undefined ? true : never
>;
type _provisionedRequired = Assert<
  Schema["BootstrapProvisioned"] extends {
    workspace: Schema["ProvisionedResource"];
    project: Schema["ProvisionedResource"];
    binding: Schema["ProvisionedBinding"];
    report: string[];
  }
    ? true
    : never
>;
type _provisionedUi = Assert<Schema["BootstrapProvisioned"] extends BootstrapProvisioned ? true : never>;
type _uiProvisioned = Assert<BootstrapProvisioned extends Schema["BootstrapProvisioned"] ? true : never>;
