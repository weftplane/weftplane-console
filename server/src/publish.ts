import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isIP } from "node:net";
import type { CoreFetch } from "./core.js";

const WORKSPACE_RE = /^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])$/;
const WORKSPACE_DETAIL = "workspace: must be 2-32 characters matching [a-z0-9]([a-z0-9-]{0,30}[a-z0-9])";
const NAME_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const SESSION_STATES = new Set(["validating", "validated", "committed", "failed", "expired"]);
const LABEL_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const ANNOTATION_KEY_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const CHANNEL_RE = /^[a-z0-9-]{1,32}$/;
const TAG_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const TYPES = new Set(["agent", "mcp", "skill", "prompt"]);

const MAX_SESSION_BODY = 2 << 20;
const MAX_PUSH_BODY = 32 << 20;
const MAX_DESCRIPTOR_BYTES = 1 << 20;
const MAX_INSTRUCTIONS_BYTES = 256 << 10;
const MAX_README_BYTES = 512 << 10;
const MAX_LICENSE_BYTES = 256 << 10;
const MAX_EVALS_BYTES = 4 << 20;
const MAX_ASSETS_BYTES = 8 << 20;
const MAX_JSON_SCHEMA_BYTES = 256 << 10;
const MAX_DESCRIPTOR_LABELS = 20;
const MAX_LABEL_LENGTH = 63;
const MAX_DESCRIPTOR_REFERRALS = 100;
const MAX_ANNOTATION_VALUE_BYTES = 1 << 10;
const MAX_LAYERS_C3 = 8;
const MAX_TOTAL_BYTES_C3 = 256 << 20;
const MAX_LAYERS_DEFAULT = 8;
const MAX_LAYER_BYTES_DEFAULT = 8 << 20;
const MAX_ARTIFACT_BYTES_DEFAULT = 16 << 20;
const PUSH_FLOW_TTL_MS = 900_000;
const MAX_FLOWS = 5000;
const MAX_CHANNELS = 20;

const MT_MANIFEST = "application/vnd.oci.image.manifest.v1+json";
const MT_CONFIG = (type: string) => `application/vnd.weftplane.${type}.v1+json`;
const MT_INSTRUCTIONS = "application/vnd.weftplane.agent.instructions.v1+markdown";
const MT_README = "application/vnd.weftplane.readme.v1+markdown";
const MT_LICENSE = "application/vnd.weftplane.license.v1+text";
const MT_EVALS = "application/vnd.weftplane.agent.evals.v1+json";
const MT_ASSETS = "application/vnd.weftplane.skill.assets.v1+tar";
const LAYER_ORDER = [MT_README, MT_INSTRUCTIONS, MT_LICENSE, MT_EVALS, MT_ASSETS];
const LAYER_TYPES: Record<string, string[]> = {
  [MT_INSTRUCTIONS]: ["agent"],
  [MT_EVALS]: ["agent"],
  [MT_ASSETS]: ["skill"],
  [MT_README]: ["agent", "mcp", "skill", "prompt"],
  [MT_LICENSE]: ["agent", "mcp", "skill", "prompt"],
};
const LAYER_LIMITS: Record<string, number> = {
  [MT_INSTRUCTIONS]: MAX_INSTRUCTIONS_BYTES,
  [MT_README]: MAX_README_BYTES,
  [MT_LICENSE]: MAX_LICENSE_BYTES,
  [MT_EVALS]: MAX_EVALS_BYTES,
  [MT_ASSETS]: MAX_ASSETS_BYTES,
};
const REQUIRED_LAYERS: Record<string, string[]> = {
  agent: [MT_INSTRUCTIONS],
};
const SECRETISH_KEYS = new Set(["password", "token", "apikey", "privatekey", "credentials"]);

export interface PublishPlanMeta {
  repo: string;
  versionTag: string;
  channels?: string[];
  maxArtifactBytes?: number;
  maxLayerBytes?: number;
  maxLayers?: number;
}

export interface PublishSession {
  id: string;
  workspaceId?: string;
  artifactKey?: string;
  version?: string;
  state: string;
  specDigest?: string;
  manifestDigest?: string;
  requestedBy?: string;
  createdAt?: string;
  expiresAt?: string;
  committedAt?: string;
}

export interface PublishArtifactMeta {
  type?: string;
  name?: string;
  digest?: string;
  repository?: string;
  version?: string;
}

interface Flow {
  workspace: string;
  type: string;
  name: string;
  version: string;
  descriptor: Record<string, unknown>;
  descriptorJson: string;
  descriptorDigest: string;
  sessionId: string;
  pushPlan: Required<Pick<PublishPlanMeta, "repo" | "versionTag">> & PublishPlanMeta;
  authHeader: string | null;
  expMs: number;
  manifestDigest?: string;
  manifestReported: boolean;
}

class PublishError extends Error {
  constructor(
    public status: number,
    public type: string,
    public title: string,
    public detail?: string,
  ) {
    super(title);
  }
}

class OciError extends Error {
  constructor(
    public status: number,
    public step: string,
  ) {
    super(`oci push failed at ${step}`);
  }
}

export interface PublishDeps {
  core: CoreFetch;
  getBearer: (req: IncomingMessage, res: ServerResponse) => Promise<string | null>;
  now: () => number;
  ociFetch?: typeof fetch;
}

export interface PublishHandlers {
  createSession: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  push: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  commit: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  workspaceForSession: (bearer: string, sessionId: string) => string | undefined;
  noteManifestReported: (bearer: string, sessionId: string, manifestDigest: string | undefined) => void;
}

const RELAYED_CORE_HEADERS = [
  "retry-after",
  "ratelimit-limit",
  "ratelimit-remaining",
  "ratelimit-reset",
  "x-weftplane-degraded",
  "x-request-id",
] as const;

function coreHeaders(out: Response): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const name of RELAYED_CORE_HEADERS) {
    const value = out.headers.get(name);
    if (value) headers[name] = value;
  }
  return headers;
}

function sendProblem(
  res: ServerResponse,
  status: number,
  type: string,
  title: string,
  detail?: string,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, { ...headers, "content-type": "application/problem+json", "cache-control": "no-store" });
  res.end(JSON.stringify({ type, title, ...(detail ? { detail } : {}) }));
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { ...headers, "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readResponseText(out: Response): Promise<string> {
  try {
    return await out.text();
  } catch {
    return "";
  }
}

function isProblemResponse(out: Response, text: string): boolean {
  const contentType = (out.headers.get("content-type") ?? "").toLowerCase();
  if (contentType.includes("application/problem+json")) return true;
  try {
    const doc: unknown = JSON.parse(text);
    return isRecord(doc) && typeof doc.type === "string" && typeof doc.title === "string";
  } catch {
    return false;
  }
}

function relayResponseText(res: ServerResponse, out: Response, text: string): void {
  const contentType = out.headers.get("content-type") ?? "application/problem+json";
  res.writeHead(out.status, { ...coreHeaders(out), "content-type": contentType, "cache-control": "no-store" });
  res.end(text);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function readBody(req: IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > max) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (tooLarge) reject(new PublishError(413, "payload-too-large", "Payload too large"));
      else resolve(Buffer.concat(chunks));
    });
    req.on("error", reject);
  });
}

async function readJson(req: IncomingMessage, max: number): Promise<unknown> {
  const raw = await readBody(req, max);
  try {
    return JSON.parse(raw.toString("utf8") || "{}");
  } catch {
    throw new PublishError(400, "validation-failed", "Malformed JSON body");
  }
}

function sha256Hex(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function digestOf(data: Buffer): string {
  return `sha256:${sha256Hex(data)}`;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isRecord(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

interface DescriptorIssue {
  field: string;
  detail: string;
}

function issue(errors: DescriptorIssue[], field: string, detail: string): void {
  errors.push({ field, detail });
}

function formatIssues(errors: DescriptorIssue[]): string {
  return errors.map((e) => `${e.field}: ${e.detail}`).join("; ");
}

function checkStrictKeys(obj: Record<string, unknown>, allowed: readonly string[], prefix: string, errors: DescriptorIssue[]): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) issue(errors, prefix ? `${prefix}.${key}` : key, "unknown field");
  }
}

function collectSecretish(value: unknown, field: string, errors: DescriptorIssue[], seen = new Set<unknown>()): void {
  if (!value || typeof value !== "object") return;
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((entry, i) => collectSecretish(entry, `${field}[${i}]`, errors, seen));
    return;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const child = field ? `${field}.${key}` : key;
    const lower = key.toLowerCase();
    if (SECRETISH_KEYS.has(lower)) {
      issue(errors, child, `descriptor keys matching "${lower}" are rejected; secrets belong in platform config, not artifact payloads`);
    }
    collectSecretish(entry, child, errors, seen);
  }
}

function validateNameField(name: unknown, field: string, errors: DescriptorIssue[]): void {
  if (typeof name !== "string") {
    issue(errors, field, "must be a string");
    return;
  }
  if (name.length < 3 || name.length > 63) {
    issue(errors, field, `invalid name ${JSON.stringify(name)}: must be 3-63 characters`);
    return;
  }
  if (!NAME_RE.test(name)) {
    issue(errors, field, `invalid name ${JSON.stringify(name)}: must match [a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?`);
  }
}

function validateVersionField(version: unknown, field: string, errors: DescriptorIssue[]): void {
  if (typeof version !== "string") {
    issue(errors, field, "must be a string");
    return;
  }
  if (version.startsWith("v")) {
    issue(errors, field, `invalid version ${JSON.stringify(version)}: must not carry a leading 'v'`);
    return;
  }
  if (!VERSION_RE.test(version)) {
    issue(errors, field, `invalid version ${JSON.stringify(version)}: not SemVer 2.0.0`);
  }
}

function validateStringField(value: unknown, field: string, errors: DescriptorIssue[]): void {
  if (value !== undefined && value !== null && typeof value !== "string") {
    issue(errors, field, "must be a string");
  }
}

function validateStringArrayField(value: unknown, field: string, errors: DescriptorIssue[]): void {
  if (value === undefined || value === null) return;
  if (!Array.isArray(value)) {
    issue(errors, field, "must be an array of strings");
    return;
  }
  value.forEach((entry, i) => {
    if (typeof entry !== "string") issue(errors, `${field}[${i}]`, "must be a string");
  });
}

function validateLabelsField(value: unknown, field: string, errors: DescriptorIssue[]): void {
  if (value === undefined || value === null) return;
  if (!Array.isArray(value)) {
    issue(errors, field, "must be an array of strings");
    return;
  }
  if (value.length > MAX_DESCRIPTOR_LABELS) {
    issue(errors, field, `too many labels: ${value.length} > ${MAX_DESCRIPTOR_LABELS}`);
  }
  value.forEach((label, i) => {
    if (typeof label !== "string") {
      issue(errors, `${field}[${i}]`, "must be a string");
    } else if (label.length > MAX_LABEL_LENGTH || !LABEL_RE.test(label)) {
      issue(errors, field, `invalid label ${JSON.stringify(label)}`);
    }
  });
}

function validateAnnotationsField(value: unknown, field: string, errors: DescriptorIssue[]): void {
  if (value === undefined || value === null) return;
  if (!isRecord(value)) {
    issue(errors, field, "must be an object of string values");
    return;
  }
  for (const [key, entry] of Object.entries(value)) {
    if (!ANNOTATION_KEY_RE.test(key)) {
      issue(errors, field, `invalid annotation key ${JSON.stringify(key)}: must be reverse-DNS`);
    }
    if (typeof entry !== "string") {
      issue(errors, field, `annotation ${JSON.stringify(key)} must be a string`);
    } else if (Buffer.byteLength(entry, "utf8") > MAX_ANNOTATION_VALUE_BYTES) {
      issue(errors, field, `annotation ${JSON.stringify(key)} value exceeds ${MAX_ANNOTATION_VALUE_BYTES} bytes`);
    }
  }
}

function validateAuthorsField(value: unknown, field: string, errors: DescriptorIssue[]): void {
  if (value === undefined || value === null) return;
  if (!Array.isArray(value)) {
    issue(errors, field, "must be an array");
    return;
  }
  value.forEach((entry, i) => {
    const prefix = `${field}[${i}]`;
    if (!isRecord(entry)) {
      issue(errors, prefix, "must be an object");
      return;
    }
    checkStrictKeys(entry, ["name", "email"], prefix, errors);
    validateStringField(entry.name, `${prefix}.name`, errors);
    validateStringField(entry.email, `${prefix}.email`, errors);
  });
}

function validateJsonSchemaSize(value: unknown, field: string, errors: DescriptorIssue[]): void {
  if (value === undefined) return;
  const raw = JSON.stringify(value);
  if (raw !== undefined && Buffer.byteLength(raw, "utf8") > MAX_JSON_SCHEMA_BYTES) {
    issue(errors, field, `JSON Schema exceeds ${MAX_JSON_SCHEMA_BYTES} bytes`);
  }
}

function validateCommonFields(spec: Record<string, unknown>, errors: DescriptorIssue[]): void {
  validateNameField(spec.name, "name", errors);
  validateVersionField(spec.version, "version", errors);
  validateLabelsField(spec.labels, "labels", errors);
  validateAnnotationsField(spec.annotations, "annotations", errors);
}

function validateReferral(raw: unknown, field: string, kind: string, nameOnly: boolean, errors: DescriptorIssue[]): void {
  if (!isRecord(raw)) {
    issue(errors, field, "must be an object");
    return;
  }
  checkStrictKeys(raw, ["kind", "name", "version", "digest"], field, errors);
  if (raw.kind !== kind) {
    issue(errors, `${field}.kind`, `referral kind ${JSON.stringify(raw.kind) ?? "undefined"} does not match bucket ${JSON.stringify(kind)}`);
  }
  validateStringField(raw.name, `${field}.name`, errors);
  validateStringField(raw.version, `${field}.version`, errors);
  validateStringField(raw.digest, `${field}.digest`, errors);
  if (kind === "tool") {
    const name = typeof raw.name === "string" ? raw.name : "";
    if (name === "" || /[\u0000-\u001f\u007f]/.test(name)) {
      issue(errors, `${field}.name`, "tool names are free strings but must be non-empty and control-char-free");
    }
    if (typeof raw.digest === "string" && raw.digest !== "") {
      issue(errors, `${field}.digest`, "tools are capabilities, not artifacts: digests are not accepted");
    }
    return;
  }
  if (typeof raw.name === "string") {
    validateNameField(raw.name, `${field}.name`, errors);
  } else if (raw.name === undefined) {
    validateNameField("", `${field}.name`, errors);
  }
  const version = typeof raw.version === "string" ? raw.version : "";
  const digest = typeof raw.digest === "string" ? raw.digest : "";
  if (version === "" && digest === "" && !nameOnly) {
    issue(errors, field, "referral needs a version or digest");
  }
  if (version !== "") validateVersionField(version, `${field}.version`, errors);
  if (digest !== "") {
    if (digest === "sha256:external") {
      issue(errors, `${field}.digest`, 'the "sha256:external" sentinel is never accepted from publishers');
    } else if (!DIGEST_RE.test(digest)) {
      issue(errors, `${field}.digest`, `invalid digest ${JSON.stringify(digest)}: want sha256:<64 hex chars>`);
    }
  }
}

function validateAgentSpec(spec: Record<string, unknown>, errors: DescriptorIssue[]): void {
  checkStrictKeys(
    spec,
    [
      "name",
      "version",
      "description",
      "license",
      "authors",
      "labels",
      "model",
      "references",
      "io",
      "instructionsDigest",
      "evals",
      "annotations",
    ],
    "spec",
    errors,
  );
  validateCommonFields(spec, errors);
  validateStringField(spec.description, "description", errors);
  validateStringField(spec.license, "license", errors);
  validateAuthorsField(spec.authors, "authors", errors);
  if (typeof spec.instructionsDigest !== "string" || !DIGEST_RE.test(spec.instructionsDigest)) {
    issue(errors, "instructionsDigest", "agent descriptors carry a sha256 digest of the instructions layer");
  }
  if (spec.model !== undefined && spec.model !== null) {
    if (!isRecord(spec.model)) {
      issue(errors, "model", "must be an object");
    } else {
      checkStrictKeys(spec.model, ["providers", "minContextTokens", "capabilities"], "model", errors);
      validateStringArrayField(spec.model.providers, "model.providers", errors);
      validateStringArrayField(spec.model.capabilities, "model.capabilities", errors);
      if (spec.model.minContextTokens !== undefined && spec.model.minContextTokens !== null) {
        if (typeof spec.model.minContextTokens !== "number" || !Number.isInteger(spec.model.minContextTokens)) {
          issue(errors, "model.minContextTokens", "must be an integer");
        }
      }
    }
  }
  if (spec.references !== undefined && spec.references !== null) {
    if (!isRecord(spec.references)) {
      issue(errors, "references", "must be an object");
    } else {
      checkStrictKeys(spec.references, ["tools", "mcp", "skills", "prompts", "subAgents"], "references", errors);
      const buckets: Array<[string, string]> = [
        ["tools", "tool"],
        ["mcp", "mcp"],
        ["skills", "skill"],
        ["prompts", "prompt"],
        ["subAgents", "subAgent"],
      ];
      let total = 0;
      for (const [bucket] of buckets) {
        const value = spec.references[bucket];
        if (value === undefined || value === null) continue;
        if (!Array.isArray(value)) {
          issue(errors, `references.${bucket}`, "must be an array");
          continue;
        }
        total += value.length;
      }
      if (total > MAX_DESCRIPTOR_REFERRALS) {
        issue(errors, "references", `${total} referrals exceed the ${MAX_DESCRIPTOR_REFERRALS} cap`);
      } else {
        for (const [bucket, kind] of buckets) {
          const value = spec.references[bucket];
          if (!Array.isArray(value)) continue;
          value.forEach((entry, i) => validateReferral(entry, `references.${bucket}[${i}]`, kind, false, errors));
        }
      }
    }
  }
  if (spec.io !== undefined && spec.io !== null) {
    if (!isRecord(spec.io)) {
      issue(errors, "io", "must be an object");
    } else {
      checkStrictKeys(spec.io, ["input", "output"], "io", errors);
      validateJsonSchemaSize(spec.io.input, "io.input", errors);
      validateJsonSchemaSize(spec.io.output, "io.output", errors);
    }
  }
  if (spec.evals !== undefined && spec.evals !== null) {
    if (!isRecord(spec.evals)) {
      issue(errors, "evals", "must be an object");
    } else {
      checkStrictKeys(spec.evals, ["datasets", "suites"], "evals", errors);
      for (const key of ["datasets", "suites"]) {
        const value = spec.evals[key];
        if (value !== undefined && value !== null && !Array.isArray(value)) {
          issue(errors, `evals.${key}`, "must be an array");
        }
      }
    }
  }
}

function validateMcpSpec(spec: Record<string, unknown>, errors: DescriptorIssue[]): void {
  checkStrictKeys(
    spec,
    ["name", "version", "description", "license", "authors", "labels", "transport", "capabilities", "tools", "container", "annotations"],
    "spec",
    errors,
  );
  validateCommonFields(spec, errors);
  validateStringField(spec.description, "description", errors);
  validateStringField(spec.license, "license", errors);
  validateAuthorsField(spec.authors, "authors", errors);
  validateStringField(spec.container, "container", errors);
  validateStringArrayField(spec.capabilities, "capabilities", errors);
  if (spec.transport === undefined || spec.transport === null) {
    issue(errors, "transport", "transport is required");
  } else if (!isRecord(spec.transport)) {
    issue(errors, "transport", "must be an object");
  } else {
    checkStrictKeys(spec.transport, ["type", "endpoint", "command"], "transport", errors);
    const transport = spec.transport;
    validateStringField(transport.type, "transport.type", errors);
    validateStringField(transport.endpoint, "transport.endpoint", errors);
    validateStringArrayField(transport.command, "transport.command", errors);
    if (transport.type === "stdio") {
      if (!Array.isArray(transport.command) || transport.command.length === 0) {
        issue(errors, "transport.command", "stdio transport needs a command");
      }
    } else if (transport.type === "sse" || transport.type === "streamable-http") {
      if (typeof transport.endpoint !== "string" || transport.endpoint === "") {
        issue(errors, "transport.endpoint", `${transport.type} transport needs an endpoint`);
      }
    } else {
      issue(errors, "transport.type", "transport must be stdio, sse, or streamable-http");
    }
  }
  if (spec.tools !== undefined && spec.tools !== null) {
    if (!Array.isArray(spec.tools)) {
      issue(errors, "tools", "must be an array");
    } else {
      spec.tools.forEach((tool, i) => {
        const prefix = `tools[${i}]`;
        if (!isRecord(tool)) {
          issue(errors, prefix, "must be an object");
          return;
        }
        checkStrictKeys(tool, ["name", "description", "inputSchema"], prefix, errors);
        if (typeof tool.name !== "string" || tool.name === "") {
          issue(errors, `${prefix}.name`, "tool name is required");
        }
        validateStringField(tool.description, `${prefix}.description`, errors);
        validateJsonSchemaSize(tool.inputSchema, `${prefix}.inputSchema`, errors);
      });
    }
  }
}

function validateSkillSpec(spec: Record<string, unknown>, errors: DescriptorIssue[]): void {
  checkStrictKeys(
    spec,
    ["name", "version", "description", "license", "labels", "procedure", "examples", "requiredTools", "annotations"],
    "spec",
    errors,
  );
  validateCommonFields(spec, errors);
  validateStringField(spec.description, "description", errors);
  validateStringField(spec.license, "license", errors);
  validateStringField(spec.procedure, "procedure", errors);
  if (spec.examples !== undefined && spec.examples !== null && !Array.isArray(spec.examples)) {
    issue(errors, "examples", "must be an array");
  }
  if (spec.requiredTools !== undefined && spec.requiredTools !== null) {
    if (!Array.isArray(spec.requiredTools)) {
      issue(errors, "requiredTools", "must be an array");
    } else {
      spec.requiredTools.forEach((entry, i) => validateReferral(entry, `requiredTools[${i}]`, "tool", true, errors));
    }
  }
}

function validatePromptSpec(spec: Record<string, unknown>, errors: DescriptorIssue[]): void {
  checkStrictKeys(
    spec,
    ["name", "version", "description", "license", "labels", "templates", "modelHints", "tests", "annotations"],
    "spec",
    errors,
  );
  validateCommonFields(spec, errors);
  validateStringField(spec.description, "description", errors);
  validateStringField(spec.license, "license", errors);
  if (spec.templates === undefined || spec.templates === null) {
    issue(errors, "templates", "at least one template is required");
  } else if (!Array.isArray(spec.templates)) {
    issue(errors, "templates", "must be an array");
  } else {
    if (spec.templates.length === 0) issue(errors, "templates", "at least one template is required");
    spec.templates.forEach((template, i) => {
      const prefix = `templates[${i}]`;
      if (!isRecord(template)) {
        issue(errors, prefix, "must be an object");
        return;
      }
      checkStrictKeys(template, ["name", "body", "variables"], prefix, errors);
      if (typeof template.name !== "string" || template.name === "") {
        issue(errors, `${prefix}.name`, "template name is required");
      }
      if (typeof template.body !== "string" || template.body === "") {
        issue(errors, `${prefix}.body`, "template body is required");
      }
      if (template.variables !== undefined && template.variables !== null) {
        if (!Array.isArray(template.variables)) {
          issue(errors, `${prefix}.variables`, "must be an array");
        } else {
          template.variables.forEach((variable, j) => {
            const vPrefix = `${prefix}.variables[${j}]`;
            if (!isRecord(variable)) {
              issue(errors, vPrefix, "must be an object");
              return;
            }
            checkStrictKeys(variable, ["name", "type", "required", "default"], vPrefix, errors);
            if (typeof variable.name !== "string" || variable.name === "") {
              issue(errors, `${vPrefix}.name`, "variable name is required");
            }
            validateStringField(variable.type, `${vPrefix}.type`, errors);
            if (variable.required !== undefined && variable.required !== null && typeof variable.required !== "boolean") {
              issue(errors, `${vPrefix}.required`, "must be a boolean");
            }
          });
        }
      }
    });
  }
  if (spec.modelHints !== undefined && spec.modelHints !== null) {
    if (!isRecord(spec.modelHints)) {
      issue(errors, "modelHints", "must be an object");
    } else {
      checkStrictKeys(spec.modelHints, ["providers", "temperature"], "modelHints", errors);
      validateStringArrayField(spec.modelHints.providers, "modelHints.providers", errors);
      if (spec.modelHints.temperature !== undefined && spec.modelHints.temperature !== null) {
        if (!isRecord(spec.modelHints.temperature)) {
          issue(errors, "modelHints.temperature", "must be an object");
        } else {
          checkStrictKeys(spec.modelHints.temperature, ["min", "max"], "modelHints.temperature", errors);
          for (const key of ["min", "max"]) {
            const value = spec.modelHints.temperature[key];
            if (value !== undefined && value !== null && (typeof value !== "number" || !Number.isFinite(value))) {
              issue(errors, `modelHints.temperature.${key}`, "must be a number");
            }
          }
        }
      }
    }
  }
  if (spec.tests !== undefined && spec.tests !== null && !Array.isArray(spec.tests)) {
    issue(errors, "tests", "must be an array");
  }
}

function validateDescriptor(descriptor: unknown, type: string): { descriptor: Record<string, unknown>; descriptorJson: string } {
  if (!isRecord(descriptor)) {
    throw new PublishError(422, "validation-failed", "Descriptor is invalid", "descriptor: must be a JSON object");
  }
  const descriptorJson = JSON.stringify(descriptor);
  if (Buffer.byteLength(descriptorJson, "utf8") > MAX_DESCRIPTOR_BYTES) {
    throw new PublishError(422, "validation-failed", "Descriptor is invalid", `descriptor: exceeds ${MAX_DESCRIPTOR_BYTES} bytes`);
  }
  const secretIssues: DescriptorIssue[] = [];
  collectSecretish(descriptor.spec, "spec", secretIssues);
  if (secretIssues.length > 0) {
    throw new PublishError(422, "secret-shaped-field", "Descriptor contains a secret-shaped field; secrets are refused", formatIssues(secretIssues));
  }
  const errors: DescriptorIssue[] = [];
  checkStrictKeys(descriptor, ["schemaVersion", "type", "spec"], "descriptor", errors);
  if (descriptor.schemaVersion === undefined) {
    issue(errors, "schemaVersion", "schemaVersion is required");
  } else if (descriptor.schemaVersion !== 1) {
    issue(errors, "schemaVersion", `schemaVersion ${String(descriptor.schemaVersion)} unsupported, want 1`);
  }
  if (descriptor.type === undefined) {
    issue(errors, "type", "type is required");
  } else if (typeof descriptor.type !== "string" || !TYPES.has(descriptor.type)) {
    issue(errors, "type", `unknown type ${JSON.stringify(descriptor.type)}`);
  } else if (descriptor.type !== type) {
    issue(errors, "type", `descriptor type ${JSON.stringify(descriptor.type)} does not match requested ${JSON.stringify(type)}`);
  }
  if (descriptor.spec === undefined) {
    issue(errors, "spec", "spec is required");
  } else if (!isRecord(descriptor.spec)) {
    issue(errors, "spec", "must be a JSON object");
  }
  if (errors.length === 0 && isRecord(descriptor.spec)) {
    switch (type) {
      case "agent":
        validateAgentSpec(descriptor.spec, errors);
        break;
      case "mcp":
        validateMcpSpec(descriptor.spec, errors);
        break;
      case "skill":
        validateSkillSpec(descriptor.spec, errors);
        break;
      case "prompt":
        validatePromptSpec(descriptor.spec, errors);
        break;
    }
  }
  if (errors.length > 0) {
    throw new PublishError(422, "validation-failed", "Descriptor is invalid", formatIssues(errors));
  }
  return { descriptor, descriptorJson };
}

function validateChannels(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_CHANNELS || raw.some((c) => typeof c !== "string" || !CHANNEL_RE.test(c))) {
    throw new PublishError(422, "validation-failed", "channels must be an array of channel names", "channels: must be an array of valid channel names");
  }
  return [...new Set(raw as string[])];
}

function normalizeSession(raw: unknown, fallbackVersion: string, nowMs: number): PublishSession {
  const doc = isRecord(raw) ? raw : {};
  const pick = (key: string): string | undefined => str(doc[key]);
  const state = pick("state") ?? (pick("id") ? "validating" : "committed");
  const out: PublishSession = {
    id: pick("id") ?? "",
    state,
    version: pick("version") ?? fallbackVersion,
  };
  for (const key of ["workspaceId", "artifactKey", "specDigest", "manifestDigest", "requestedBy", "createdAt", "expiresAt", "committedAt"] as const) {
    const v = pick(key);
    if (v !== undefined) out[key] = v;
  }
  if (!out.createdAt) out.createdAt = new Date(nowMs).toISOString();
  return out;
}

function normalizeArtifact(raw: unknown): PublishArtifactMeta | undefined {
  if (!isRecord(raw)) return undefined;
  const out: PublishArtifactMeta = {};
  for (const key of ["type", "name", "digest", "repository", "version"] as const) {
    const v = str(raw[key]);
    if (v !== undefined) out[key] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizePlan(raw: unknown): PublishPlanMeta | null {
  if (!isRecord(raw)) return null;
  const repo = str(raw.repo);
  const versionTag = str(raw.versionTag) ?? str(raw.version_tag);
  const maxArtifactBytes = raw.maxArtifactBytes ?? raw.max_artifact_bytes;
  const maxLayerBytes = raw.maxLayerBytes ?? raw.max_layer_bytes;
  const maxLayers = raw.maxLayers ?? raw.max_layers;
  if (
    !repo ||
    !versionTag ||
    typeof maxArtifactBytes !== "number" ||
    !Number.isFinite(maxArtifactBytes) ||
    maxArtifactBytes <= 0 ||
    typeof maxLayerBytes !== "number" ||
    !Number.isFinite(maxLayerBytes) ||
    maxLayerBytes <= 0 ||
    typeof maxLayers !== "number" ||
    !Number.isInteger(maxLayers) ||
    maxLayers <= 0
  ) {
    return null;
  }
  const out: PublishPlanMeta = { repo, versionTag, maxArtifactBytes, maxLayerBytes, maxLayers };
  const channels = raw.channels;
  if (Array.isArray(channels) && channels.every((c) => typeof c === "string")) out.channels = channels as string[];
  return out;
}

function isValidCoreSession(doc: Record<string, unknown>, expected: { type: string; name: string; version: string }): boolean {
  if (!isRecord(doc.session)) return false;
  const session = doc.session;
  return (
    typeof session.id === "string" &&
    UUID_RE.test(session.id) &&
    typeof session.workspaceId === "string" &&
    UUID_RE.test(session.workspaceId) &&
    session.artifactKey === `${expected.type}/${expected.name}` &&
    session.version === expected.version &&
    typeof session.state === "string" &&
    SESSION_STATES.has(session.state) &&
    typeof session.specDigest === "string" &&
    DIGEST_RE.test(session.specDigest) &&
    typeof session.requestedBy === "string" &&
    session.requestedBy !== "" &&
    typeof session.createdAt === "string" &&
    Number.isFinite(Date.parse(session.createdAt)) &&
    typeof session.expiresAt === "string" &&
    Number.isFinite(Date.parse(session.expiresAt)) &&
    isRecord(doc.report)
  );
}

function extractAuthHeader(rawPlan: Record<string, unknown> | null, docs: unknown[]): string | null {
  const safeHeader = (v: string): string | null => (/^(?:Basic|Bearer) [A-Za-z0-9._~+/=-]+$/i.test(v.trim()) ? v.trim() : null);
  const visit = (obj: Record<string, unknown>, depth: number): string | null => {
    if (depth > 3) return null;
    const direct = str(obj.authorization) ?? str(obj.Authorization);
    if (direct) {
      const safe = safeHeader(direct);
      if (safe) return safe;
    }
    const username = str(obj.username) ?? str(obj.user);
    const password = str(obj.secret) ?? str(obj.password);
    if (username && password) return `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
    const token = str(obj.token) ?? str(obj.accessToken) ?? str(obj.access_token);
    if (token) return safeHeader(`Bearer ${token}`);
    if (password) return safeHeader(`Bearer ${password}`);
    for (const key of ["auth", "credentials", "pushCredentials", "push_credentials"]) {
      const nested = obj[key];
      if (isRecord(nested)) {
        const found = visit(nested, depth + 1);
        if (found) return found;
      }
    }
    return null;
  };
  if (rawPlan) {
    const found = visit(rawPlan, 0);
    if (found) return found;
  }
  for (const doc of docs) {
    if (!isRecord(doc)) continue;
    const found = visit(doc, 0);
    if (found) return found;
  }
  return null;
}

function planExpiry(rawPlan: Record<string, unknown> | null, docs: unknown[], nowMs: number): number {
  let earliest = nowMs + PUSH_FLOW_TTL_MS;
  const candidates: unknown[] = [];
  if (rawPlan) candidates.push(rawPlan.expiresAt, rawPlan.expires_at);
  for (const doc of docs) {
    if (!isRecord(doc)) continue;
    candidates.push(doc.expiresAt, doc.expires_at);
    if (isRecord(doc.session)) candidates.push(doc.session.expiresAt, doc.session.expires_at);
    for (const key of ["credentials", "pushCredentials", "push_credentials", "auth"]) {
      const n = doc[key];
      if (isRecord(n)) candidates.push(n.expiresAt, n.expires_at);
    }
  }
  for (const c of candidates) {
    let ms: number | undefined;
    if (typeof c === "string") {
      const parsed = Date.parse(c);
      if (Number.isFinite(parsed)) ms = parsed;
    } else if (typeof c === "number" && Number.isFinite(c)) {
      ms = c > 10_000_000_000 ? c : c * 1000;
    }
    if (ms !== undefined) earliest = Math.min(earliest, ms);
  }
  return earliest;
}

function parseRepo(repo: string): { origin: string; path: string } {
  const explicit = /^(https?):\/\/(.+)$/i.exec(repo);
  const scheme = explicit ? explicit[1].toLowerCase() : undefined;
  const bare = explicit ? explicit[2] : repo;
  const slash = bare.indexOf("/");
  if (slash <= 0 || slash === bare.length - 1) throw new PublishError(502, "publish-plan-invalid", "Push plan repository is invalid");
  const host = bare.slice(0, slash);
  const path = bare.slice(slash + 1);
  if (!/^[A-Za-z0-9.:[\]-]+$/.test(host) || host.includes("..")) {
    throw new PublishError(502, "publish-plan-invalid", "Push plan repository is invalid");
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(path) || path.split("/").some((s) => s === "" || s === "." || s === "..")) {
    throw new PublishError(502, "publish-plan-invalid", "Push plan repository is invalid");
  }
  let hostname = host;
  if (host.startsWith("[")) {
    const end = host.indexOf("]");
    if (end <= 1) throw new PublishError(502, "publish-plan-invalid", "Push plan repository is invalid");
    hostname = host.slice(1, end);
    const remainder = host.slice(end + 1);
    if (remainder !== "" && !/^:\d+$/.test(remainder)) {
      throw new PublishError(502, "publish-plan-invalid", "Push plan repository is invalid");
    }
  } else {
    const colon = host.lastIndexOf(":");
    if (colon > 0 && /^\d+$/.test(host.slice(colon + 1))) hostname = host.slice(0, colon);
  }
  const plain = isPlainHttpHost(hostname);
  if (scheme === "http" && !plain) {
    throw new PublishError(502, "publish-plan-invalid", "Push plan repository uses plain http outside the local/in-cluster allowlist");
  }
  return { origin: `${scheme ?? (plain ? "http" : "https")}://${host}`, path };
}

function isPlainHttpHost(rawHostname: string): boolean {
  const hostname = rawHostname.toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".local")) return true;
  if (hostname.endsWith(".svc") || hostname.endsWith(".svc.cluster.local")) return true;
  const ipVersion = isIP(hostname);
  if (ipVersion === 4) {
    return (
      /^127\./.test(hostname) ||
      /^10\./.test(hostname) ||
      /^192\.168\./.test(hostname) ||
      /^172\.(?:1[6-9]|2\d|3[01])\./.test(hostname)
    );
  }
  return ipVersion === 6 && hostname === "::1";
}

function decodeLayerContent(b64: unknown, index = 0): Buffer {
  if (typeof b64 !== "string" || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) {
    throw new PublishError(422, "validation-failed", "Layer contentBase64 is not valid base64", `layers[${index}].contentBase64 is not valid base64`);
  }
  const data = Buffer.from(b64, "base64");
  if (data.toString("base64") !== b64) {
    throw new PublishError(422, "validation-failed", "Layer contentBase64 is not valid base64", `layers[${index}].contentBase64 is not valid base64`);
  }
  return data;
}

export function createPublishHandlers(deps: PublishDeps): PublishHandlers {
  const flows = new Map<string, Flow>();
  const nowMs = () => deps.now();
  const ociFetch = deps.ociFetch ?? fetch;

  function flowKey(bearer: string, sessionId: string): string {
    return `${sha256Hex(Buffer.from(bearer, "utf8"))}:${sessionId}`;
  }

  function sweep(): void {
    const now = nowMs();
    for (const [k, f] of flows) {
      if (f.expMs <= now) flows.delete(k);
    }
    while (flows.size >= MAX_FLOWS) {
      const first = flows.keys().next();
      if (first.done) break;
      flows.delete(first.value);
    }
  }

  async function forwardCoreError(res: ServerResponse, out: Response): Promise<void> {
    let text = "";
    try {
      text = await out.text();
    } catch {
      text = "";
    }
    let doc: unknown;
    try {
      doc = JSON.parse(text);
    } catch {
      doc = null;
    }
    if (isRecord(doc) && typeof doc.type === "string" && typeof doc.title === "string") {
      res.writeHead(out.status, {
        ...coreHeaders(out),
        "content-type": "application/problem+json",
        "cache-control": "no-store",
      });
      res.end(text);
      return;
    }
    sendProblem(res, out.status, "upstream", `Core publish request failed (${out.status})`, undefined, coreHeaders(out));
  }

  async function postCore(path: string, body: string, bearer: string, idempotencyKey?: string): Promise<Response> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      authorization: `Bearer ${bearer}`,
    };
    if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
    try {
      return await deps.core(path, { method: "POST", headers, body });
    } catch {
      throw new PublishError(502, "upstream", "Core unreachable");
    }
  }

  async function createSession(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let relayHeaders: Record<string, string> = {};
    try {
      const bearer = await deps.getBearer(req, res).catch(() => null);
      if (!bearer) {
        sendProblem(res, 401, "unauthenticated", "No console session");
        return;
      }
      const raw = await readJson(req, MAX_SESSION_BODY);
      if (!isRecord(raw)) {
        sendProblem(res, 400, "validation-failed", "Expected a JSON object");
        return;
      }
      const workspace = raw.workspace;
      if (typeof workspace !== "string" || !WORKSPACE_RE.test(workspace)) {
        sendProblem(res, 400, "validation-failed", "workspace is invalid", WORKSPACE_DETAIL);
        return;
      }
      const type = raw.type;
      if (typeof type !== "string" || !TYPES.has(type)) {
        sendProblem(res, 422, "validation-failed", "type must be agent|mcp|skill|prompt", "type: must be agent|mcp|skill|prompt");
        return;
      }
      const name = raw.name;
      if (typeof name !== "string" || name.length < 3 || name.length > 63 || !NAME_RE.test(name)) {
        sendProblem(
          res,
          422,
          "validation-failed",
          "name is invalid",
          "name: must be 3-63 characters matching [a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?",
        );
        return;
      }
      const version = raw.version;
      if (typeof version !== "string" || version.startsWith("v") || !VERSION_RE.test(version)) {
        sendProblem(res, 422, "validation-failed", "version is invalid", "version: must be SemVer 2.0.0 without a leading 'v'");
        return;
      }
      const parsedDescriptor = validateDescriptor(raw.descriptor, type);
      const spec = parsedDescriptor.descriptor.spec as Record<string, unknown>;
      if (spec.name !== name) {
        throw new PublishError(
          422,
          "validation-failed",
          "Descriptor is invalid",
          `name: descriptor spec.name ${JSON.stringify(spec.name)} does not match requested ${JSON.stringify(name)}`,
        );
      }
      if (spec.version !== version) {
        throw new PublishError(
          422,
          "validation-failed",
          "Descriptor is invalid",
          `version: descriptor spec.version ${JSON.stringify(spec.version)} does not match requested ${JSON.stringify(version)}`,
        );
      }
      const channels = validateChannels(raw.channels);
      const descriptorJson = parsedDescriptor.descriptorJson;
      const bodyText = `{"type":${JSON.stringify(type)},"name":${JSON.stringify(name)},"version":${JSON.stringify(version)},"descriptor":${descriptorJson}${channels.length > 0 ? `,"channels":${JSON.stringify(channels)}` : ""}}`;
      const idem = typeof req.headers["idempotency-key"] === "string" ? req.headers["idempotency-key"].slice(0, 200) : undefined;
      const base = `/v1/workspaces/${encodeURIComponent(workspace)}`;

      let out = await postCore(`${base}/publish/sessions`, bodyText, bearer, idem);
      let usedFallback = false;
      if (out.status === 404 || out.status === 405) {
        if (out.status === 404) {
          const text = await readResponseText(out);
          if (isProblemResponse(out, text)) {
            relayResponseText(res, out, text);
            return;
          }
        } else {
          await out.arrayBuffer().catch(() => undefined);
        }
        usedFallback = true;
        out = await postCore(`${base}/publishes`, bodyText, bearer, idem);
        if (out.status === 404 || out.status === 405) {
          const text = await readResponseText(out);
          if (isProblemResponse(out, text)) {
            relayResponseText(res, out, text);
            return;
          }
          sendProblem(
            res,
            503,
            "publish-unavailable",
            "Publish session API unavailable",
            "Core exposes neither /publish/sessions nor a compatible /publishes session contract",
          );
          return;
        }
      }
      if (!out.ok) {
        await forwardCoreError(res, out);
        return;
      }
      relayHeaders = coreHeaders(out);
      let doc: unknown;
      try {
        doc = await out.json();
      } catch {
        sendProblem(res, 502, "upstream", "Core returned an invalid publish response", undefined, relayHeaders);
        return;
      }
      const successStatus = out.status >= 200 && out.status < 300 ? out.status : 200;
      if (!isRecord(doc)) {
        sendProblem(res, 502, "upstream", "Core returned an invalid publish response", undefined, relayHeaders);
        return;
      }
      const rawPlan = isRecord(doc.pushPlan) ? doc.pushPlan : isRecord(doc.push_plan) ? doc.push_plan : null;
      const plan = normalizePlan(rawPlan);
      const rawSession = isRecord(doc.session) ? doc.session : doc;
      const session = normalizeSession(rawSession, version, nowMs());
      if (plan && !session.manifestDigest && isRecord(doc.artifact)) {
        session.manifestDigest = str(doc.artifact.digest);
      }
      const report = isRecord(doc.report) ? doc.report : doc.verification !== undefined ? doc.verification : null;
      const artifact = normalizeArtifact(doc.artifact);
      const expectedSession = { type, name, version };

      if (usedFallback && (!isValidCoreSession(doc, expectedSession) || !plan)) {
        sendProblem(
          res,
          503,
          "publish-unavailable",
          "Publish session API unavailable",
          "Core's /publishes fallback did not return a session create response; upgrade Core to expose /publish/sessions",
          relayHeaders,
        );
        return;
      }
      if (!isValidCoreSession(doc, expectedSession) || !plan) {
        sendProblem(
          res,
          502,
          "upstream",
          "Core returned an invalid publish session response",
          "expected {session, report, pushPlan} with a UUID session.id/workspaceId, matching artifactKey/version, and push plan limits",
          relayHeaders,
        );
        return;
      }

      if (plan) {
        if (!TAG_RE.test(plan.versionTag)) {
          sendProblem(res, 502, "publish-plan-invalid", "Core push plan tag is invalid", undefined, relayHeaders);
          return;
        }
        parseRepo(plan.repo);
        const authHeader = extractAuthHeader(rawPlan, [doc, doc.pushCredentials, doc.push_credentials, doc.credentials]);
        const expMs = planExpiry(rawPlan, [doc, doc.pushCredentials, doc.push_credentials, doc.credentials], nowMs());
        sweep();
        flows.set(flowKey(bearer, session.id), {
          workspace,
          type,
          name,
          version,
          descriptor: parsedDescriptor.descriptor,
          descriptorJson,
          descriptorDigest: digestOf(Buffer.from(canonicalJson(parsedDescriptor.descriptor), "utf8")),
          sessionId: session.id,
          pushPlan: plan as Flow["pushPlan"],
          authHeader,
          expMs,
          manifestReported: false,
        });
      }
      sendJson(
        res,
        successStatus,
        {
          session,
          report,
          pushPlan: plan,
          ...(artifact ? { artifact } : {}),
        },
        relayHeaders,
      );
    } catch (err) {
      if (err instanceof PublishError) sendProblem(res, err.status, err.type, err.title, err.detail, relayHeaders);
      else sendProblem(res, 500, "internal", "Internal error", undefined, relayHeaders);
    }
  }

  async function push(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const bearer = await deps.getBearer(req, res).catch(() => null);
      if (!bearer) {
        sendProblem(res, 401, "unauthenticated", "No console session");
        return;
      }
      const raw = await readJson(req, MAX_PUSH_BODY);
      if (!isRecord(raw)) {
        sendProblem(res, 400, "validation-failed", "Expected a JSON object");
        return;
      }
      const sessionId = raw.sessionId;
      if (typeof sessionId !== "string" || sessionId === "") {
        sendProblem(res, 400, "validation-failed", "sessionId is required");
        return;
      }
      const key = flowKey(bearer, sessionId);
      const flow = flows.get(key);
      if (!flow) {
        sendProblem(res, 404, "publish-flow-not-found", "No active publish flow for this session");
        return;
      }
      if (flow.expMs <= nowMs()) {
        flows.delete(key);
        sendProblem(res, 410, "publish-flow-expired", "Publish flow has expired; restart publish");
        return;
      }
      const descriptor = raw.descriptor;
      if (!isRecord(descriptor)) {
        sendProblem(res, 400, "validation-failed", "descriptor must be a JSON object");
        return;
      }
      const incomingDigest = digestOf(Buffer.from(canonicalJson(descriptor), "utf8"));
      if (incomingDigest !== flow.descriptorDigest) {
        sendProblem(res, 409, "publish-descriptor-mismatch", "Descriptor changed after validation; restart publish");
        return;
      }
      if (descriptor.type !== flow.type || descriptor.schemaVersion !== 1) {
        sendProblem(res, 400, "validation-failed", "Descriptor does not match the publish flow");
        return;
      }

      const rawLayers = raw.layers === undefined ? [] : raw.layers;
      if (!Array.isArray(rawLayers)) {
        sendProblem(res, 400, "validation-failed", "layers must be an array");
        return;
      }
      const maxLayers = Math.min(MAX_LAYERS_C3, flow.pushPlan.maxLayers ?? MAX_LAYERS_DEFAULT);
      const pushLayerLimit = flow.pushPlan.maxLayerBytes ?? MAX_LAYER_BYTES_DEFAULT;
      const maxArtifactBytes = Math.min(MAX_TOTAL_BYTES_C3, flow.pushPlan.maxArtifactBytes ?? MAX_ARTIFACT_BYTES_DEFAULT);
      if (rawLayers.length > maxLayers) {
        sendProblem(res, 422, "validation-failed", "Layer count exceeds the C3 limit", `layers: ${rawLayers.length} layers exceed the ${maxLayers}-layer cap`);
        return;
      }
      const layerMap = new Map<string, Buffer>();
      let layersTotal = 0;
      for (let i = 0; i < rawLayers.length; i++) {
        const item = rawLayers[i];
        if (!isRecord(item)) {
          sendProblem(res, 400, "validation-failed", "Each layer must be an object");
          return;
        }
        const mediaType = str(item.mediaType);
        if (!mediaType || !LAYER_ORDER.includes(mediaType) || !LAYER_TYPES[mediaType]?.includes(flow.type)) {
          sendProblem(
            res,
            422,
            "validation-failed",
            "Layer mediaType is not allowed for this artifact type",
            `layers[${i}].mediaType ${JSON.stringify(mediaType) ?? "undefined"} is not allowed for ${flow.type} artifacts`,
          );
          return;
        }
        if (layerMap.has(mediaType)) {
          sendProblem(res, 422, "validation-failed", "Duplicate layer mediaType", `layers[${i}]: duplicate layer media type ${JSON.stringify(mediaType)}`);
          return;
        }
        let data: Buffer;
        try {
          data = decodeLayerContent(item.contentBase64, i);
        } catch (err) {
          if (err instanceof PublishError) sendProblem(res, err.status, err.type, err.title, err.detail);
          else sendProblem(res, 500, "internal", "Internal error");
          return;
        }
        const limit = Math.min(LAYER_LIMITS[mediaType] ?? pushLayerLimit, pushLayerLimit);
        if (data.length > limit) {
          sendProblem(
            res,
            422,
            "validation-failed",
            "Layer exceeds its size cap",
            `layers[${i}] exceeds its ${limit} byte cap for ${mediaType}`,
          );
          return;
        }
        layersTotal += data.length;
        layerMap.set(mediaType, data);
      }
      for (const required of REQUIRED_LAYERS[flow.type] ?? []) {
        if (!layerMap.has(required)) {
          sendProblem(res, 422, "validation-failed", "Missing required layer", `layers: missing required layer ${required}`);
          return;
        }
      }
      if (layersTotal > MAX_TOTAL_BYTES_C3) {
        sendProblem(res, 422, "validation-failed", "Total layer size exceeds the C3 limit", `layers: total layer size ${layersTotal} exceeds ${MAX_TOTAL_BYTES_C3}`);
        return;
      }
      if (flow.type === "agent") {
        const instructions = layerMap.get(MT_INSTRUCTIONS);
        const expected = str((flow.descriptor.spec as Record<string, unknown>).instructionsDigest);
        if (!instructions || !expected || digestOf(instructions) !== expected) {
          sendProblem(
            res,
            422,
            "validation-failed",
            "instructionsDigest does not match the instructions layer",
            "instructionsDigest: descriptor instructionsDigest does not match the sha256 digest of the instructions layer bytes",
          );
          return;
        }
      }

      const configBytes = Buffer.from(flow.descriptorJson, "utf8");
      const layers = LAYER_ORDER.filter((mt) => layerMap.has(mt)).map((mt) => {
        const data = layerMap.get(mt)!;
        return { mediaType: mt, digest: digestOf(data), size: data.length, data };
      });
      const artifactBytes = configBytes.length + layers.reduce((sum, l) => sum + l.size, 0);
      if (artifactBytes > maxArtifactBytes) {
        sendProblem(res, 422, "validation-failed", "Artifact exceeds max_artifact_bytes", `artifact: ${artifactBytes} bytes exceeds ${maxArtifactBytes}-byte limit`);
        return;
      }
      const configDigest = digestOf(configBytes);
      const manifest = {
        schemaVersion: 2,
        mediaType: MT_MANIFEST,
        config: { mediaType: MT_CONFIG(flow.type), digest: configDigest, size: configBytes.length },
        layers: layers.map(({ mediaType, digest, size }) => ({ mediaType, digest, size })),
        annotations: {
          "org.opencontainers.image.created": new Date(nowMs()).toISOString().replace(/\.\d{3}Z$/, "Z"),
          "org.opencontainers.image.version": flow.version,
          "io.weftplane.name": flow.name,
          "io.weftplane.type": flow.type,
          "io.weftplane.workspace": flow.workspace,
        },
      };
      const manifestBytes = Buffer.from(JSON.stringify(manifest), "utf8");
      const manifestDigest = digestOf(manifestBytes);
      const { origin, path } = parseRepo(flow.pushPlan.repo);
      const authHeaders: Record<string, string> = flow.authHeader ? { authorization: flow.authHeader } : {};
      const oci = async (url: string, init: RequestInit): Promise<Response> => {
        try {
          return await ociFetch(url, init);
        } catch {
          throw new PublishError(502, "oci-unavailable", "OCI backend unreachable");
        }
      };
      const consume = (r: Response) => r.arrayBuffer().then(() => undefined, () => undefined);
      const base = `${origin}/v2/${path}`;

      const uploadBlob = async (data: Buffer, digest: string, step: string): Promise<void> => {
        const start = await oci(`${base}/blobs/uploads/`, {
          method: "POST",
          headers: { ...authHeaders, accept: "application/json" },
        });
        await consume(start);
        if (!start.ok) throw new OciError(start.status, `${step}-init`);
        const location = start.headers.get("location");
        if (!location) throw new OciError(start.status, `${step}-location`);
        let upload: URL;
        try {
          upload = new URL(location, origin);
        } catch {
          throw new OciError(start.status, `${step}-location`);
        }
        if (upload.origin !== origin) throw new OciError(start.status, `${step}-location`);
        upload.searchParams.set("digest", digest);
        const uploadUrl = upload.toString().replace(/%3A/gi, ":");
        const put = await oci(uploadUrl, {
          method: "PUT",
          headers: {
            ...authHeaders,
            "content-type": "application/octet-stream",
            "content-length": String(data.length),
          },
          body: new Uint8Array(data),
        });
        await consume(put);
        if (!put.ok) throw new OciError(put.status, step);
      };

      const pushManifest = async (reference: string, step: string): Promise<void> => {
        if (!/^(?:sha256:[a-f0-9]{64}|[A-Za-z0-9_][A-Za-z0-9._-]{0,127})$/.test(reference)) {
          throw new PublishError(502, "publish-plan-invalid", "Manifest reference is invalid");
        }
        const put = await oci(`${base}/manifests/${reference}`, {
          method: "PUT",
          headers: {
            ...authHeaders,
            "content-type": MT_MANIFEST,
            "content-length": String(manifestBytes.length),
          },
          body: new Uint8Array(manifestBytes),
        });
        await consume(put);
        if (!put.ok) throw new OciError(put.status, step);
      };

      try {
        await uploadBlob(configBytes, configDigest, "config-blob");
        for (const layer of layers) {
          await uploadBlob(layer.data, layer.digest, "layer-blob");
        }
        await pushManifest(manifestDigest, "manifest-digest");
        await pushManifest(flow.pushPlan.versionTag, "manifest-tag");
      } catch (err) {
        if (err instanceof OciError) {
          sendProblem(res, 502, "oci-push-failed", "OCI push failed", `${err.step} returned ${err.status}`);
          return;
        }
        throw err;
      }
      flow.manifestDigest = manifestDigest;
      flow.manifestReported = false;

      sendJson(res, 200, {
        sessionId,
        manifestDigest,
        configDigest,
        versionTag: flow.pushPlan.versionTag,
        repo: flow.pushPlan.repo,
        layers: layers.map(({ mediaType, digest, size }) => ({ mediaType, digest, size })),
      });
    } catch (err) {
      if (err instanceof PublishError) sendProblem(res, err.status, err.type, err.title, err.detail);
      else sendProblem(res, 500, "internal", "Internal error");
    }
  }

  async function relayCoreResponse(res: ServerResponse, out: Response): Promise<void> {
    let text = "";
    try {
      text = await out.text();
    } catch {
      text = "";
    }
    const contentType = out.headers.get("content-type") ?? (text ? "application/json" : "application/problem+json");
    res.writeHead(out.status, { ...coreHeaders(out), "content-type": contentType, "cache-control": "no-store" });
    res.end(text);
  }

  async function commit(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const bearer = await deps.getBearer(req, res).catch(() => null);
      if (!bearer) {
        sendProblem(res, 401, "unauthenticated", "No console session");
        return;
      }
      const raw = await readJson(req, 64 << 10);
      if (!isRecord(raw)) {
        sendProblem(res, 400, "validation-failed", "Expected a JSON object");
        return;
      }
      const sessionId = raw.sessionId;
      if (typeof sessionId !== "string" || sessionId === "") {
        sendProblem(res, 400, "validation-failed", "sessionId is required");
        return;
      }
      const key = flowKey(bearer, sessionId);
      const flow = flows.get(key);
      if (!flow) {
        sendProblem(res, 404, "publish-flow-not-found", "No active publish flow for this session");
        return;
      }
      if (flow.expMs <= nowMs()) {
        flows.delete(key);
        sendProblem(res, 410, "publish-flow-expired", "Publish flow has expired; restart publish");
        return;
      }
      if (raw.workspace !== undefined) {
        if (typeof raw.workspace !== "string" || !WORKSPACE_RE.test(raw.workspace)) {
          sendProblem(res, 400, "validation-failed", "workspace is invalid", WORKSPACE_DETAIL);
          return;
        }
        if (raw.workspace !== flow.workspace) {
          sendProblem(res, 400, "validation-failed", "workspace does not match the publish flow", "workspace: does not match the publish flow");
          return;
        }
      }
      if (raw.type !== undefined && raw.type !== flow.type) {
        sendProblem(res, 400, "validation-failed", "type does not match the publish flow", "type: does not match the publish flow");
        return;
      }
      if (!flow.manifestDigest) {
        sendProblem(res, 409, "publish-manifest-not-pushed", "Manifest has not been pushed for this session");
        return;
      }
      if (raw.manifestDigest !== undefined && raw.manifestDigest !== flow.manifestDigest) {
        sendProblem(res, 409, "publish-manifest-mismatch", "Reported manifest digest does not match the stored manifest digest");
        return;
      }
      if (!flow.manifestReported) {
        sendProblem(res, 409, "publish-manifest-not-reported", "Manifest has not been reported for validation");
        return;
      }
      const stagingRef = `${flow.sessionId}#${flow.manifestDigest}`;
      const bodyText = JSON.stringify({ type: flow.type, stagingRef });
      const idem = `console-publish-${sha256Hex(Buffer.from(stagingRef, "utf8"))}`;
      const out = await postCore(`/v1/workspaces/${encodeURIComponent(flow.workspace)}/publishes`, bodyText, bearer, idem);
      await relayCoreResponse(res, out);
    } catch (err) {
      if (err instanceof PublishError) sendProblem(res, err.status, err.type, err.title, err.detail);
      else sendProblem(res, 500, "internal", "Internal error");
    }
  }

  function workspaceForSession(bearer: string, sessionId: string): string | undefined {
    return flows.get(flowKey(bearer, sessionId))?.workspace;
  }

  function noteManifestReported(bearer: string, sessionId: string, manifestDigest: string | undefined): void {
    const flow = flows.get(flowKey(bearer, sessionId));
    if (!flow || !flow.manifestDigest || !manifestDigest) return;
    if (manifestDigest !== flow.manifestDigest) return;
    flow.manifestReported = true;
  }

  return { createSession, push, commit, workspaceForSession, noteManifestReported };
}
