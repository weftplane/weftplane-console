import { api, uploadJson, uuidv7, type UploadProgress } from "./client.js";

export const MAX_DESCRIPTOR_BYTES = 1 << 20;
export const MAX_INSTRUCTIONS_BYTES = 256 << 10;
export const MAX_README_BYTES = 512 << 10;
export const MAX_LICENSE_BYTES = 256 << 10;
export const MAX_EVALS_BYTES = 4 << 20;
export const MAX_ASSETS_BYTES = 8 << 20;
export const MAX_SCHEMA_BYTES = 256 << 10;
export const MAX_ANNOTATION_VALUE_BYTES = 1 << 10;
export const MAX_LAYERS = 8;
export const MAX_REFERRALS = 100;
export const MAX_LABELS = 20;
export const MAX_LABEL_LENGTH = 63;
export const MAX_CHANNELS = 20;
export const MAX_TOTAL_BYTES = 256 << 20;
export const MAX_LAYER_BYTES = MAX_ASSETS_BYTES;
export const MAX_ARTIFACT_BYTES = MAX_TOTAL_BYTES;

export const SECRETISH_KEYS = new Set(["password", "token", "apikey", "privatekey", "credentials"]);
export const SECRET_KEY_RE = /^(?:password|token|apikey|privatekey|credentials)$/i;

export const NAME_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
export const VERSION_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;
export const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
export const LABEL_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const ANNOTATION_KEY_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
export const CHANNEL_RE = /^[a-z0-9-]{1,32}$/;

export const LAYER_MEDIA_TYPES = [
  {
    mediaType: "application/vnd.weftplane.agent.instructions.v1+markdown",
    label: "Agent instructions (markdown)",
    types: ["agent"],
  },
  {
    mediaType: "application/vnd.weftplane.readme.v1+markdown",
    label: "README (markdown)",
    types: ["agent", "mcp", "skill", "prompt"],
  },
  {
    mediaType: "application/vnd.weftplane.license.v1+text",
    label: "License (text)",
    types: ["agent", "mcp", "skill", "prompt"],
  },
  {
    mediaType: "application/vnd.weftplane.agent.evals.v1+json",
    label: "Agent evals (JSON)",
    types: ["agent"],
  },
  {
    mediaType: "application/vnd.weftplane.skill.assets.v1+tar",
    label: "Skill assets (tar)",
    types: ["skill"],
  },
] as const;

export type LayerMediaType = (typeof LAYER_MEDIA_TYPES)[number]["mediaType"];

export const LAYER_LIMITS: Record<string, number> = {
  "application/vnd.weftplane.agent.instructions.v1+markdown": MAX_INSTRUCTIONS_BYTES,
  "application/vnd.weftplane.readme.v1+markdown": MAX_README_BYTES,
  "application/vnd.weftplane.license.v1+text": MAX_LICENSE_BYTES,
  "application/vnd.weftplane.agent.evals.v1+json": MAX_EVALS_BYTES,
  "application/vnd.weftplane.skill.assets.v1+tar": MAX_ASSETS_BYTES,
};

export const REQUIRED_LAYERS: Record<string, string[]> = {
  agent: ["application/vnd.weftplane.agent.instructions.v1+markdown"],
};

export interface PublishLayer {
  mediaType: LayerMediaType;
  contentBase64: string;
  size?: number;
  digest?: string;
  fileName?: string;
}

export interface PublishPlan {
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

export interface PublishSessionResponse {
  session: PublishSession;
  report: unknown;
  pushPlan?: PublishPlan | null;
  artifact?: PublishArtifactMeta;
}

export interface PushResponse {
  sessionId: string;
  manifestDigest: string;
  configDigest: string;
  versionTag: string;
  repo: string;
  layers: Array<{ mediaType: string; digest: string; size: number }>;
}

export interface PublishCommitResponse {
  sessionId?: string;
  artifactId?: string;
  artifactID?: string;
  versionId?: string;
  versionID?: string;
  version?: string;
  digest?: string;
  releaseDigest?: string;
  policyState?: string;
  policyPending?: boolean;
  decisionId?: string;
  verification?: unknown;
  validation?: unknown;
  [key: string]: unknown;
}

export interface PublishSessionRequest {
  workspace: string;
  type: string;
  name: string;
  version: string;
  descriptor: Record<string, unknown>;
  channels?: string[];
}

export interface LayerValidationLimits {
  maxLayers?: number;
  maxLayerBytes?: number;
  maxArtifactBytes?: number;
  descriptorBytes?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function toBytes(input: string | Uint8Array): Uint8Array {
  return typeof input === "string" ? new TextEncoder().encode(input) : input;
}

export function utf8Bytes(input: string): number {
  return toBytes(input).length;
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    return `{${Object.keys(rec)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const bytes = toBytes(input);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy.buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Digest(input: string | Uint8Array): Promise<string> {
  return `sha256:${await sha256Hex(input)}`;
}

export function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function textToBase64(text: string): string {
  return encodeBase64(new TextEncoder().encode(text));
}

export function decodeBase64Strict(b64: string): Uint8Array | null {
  if (typeof b64 !== "string" || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return null;
  try {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return encodeBase64(bytes) === b64 ? bytes : null;
  } catch {
    return null;
  }
}

export function layerSizeFromBase64(b64: string): number {
  if (!b64) return 0;
  const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

export function hasSecretShapedKey(value: unknown, seen = new Set<unknown>()): boolean {
  if (!value || typeof value !== "object") return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) return value.some((v) => hasSecretShapedKey(v, seen));
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SECRETISH_KEYS.has(k.toLowerCase())) return true;
    if (hasSecretShapedKey(v, seen)) return true;
  }
  return false;
}

function addStrictKeys(obj: Record<string, unknown>, allowed: readonly string[], prefix: string, errors: string[]): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) errors.push(`${prefix ? `${prefix}.${key}` : key}: unknown field`);
  }
}

function collectSecretish(value: unknown, field: string, errors: string[], seen = new Set<unknown>()): void {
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
      errors.push(`${child}: descriptor keys matching "${lower}" are rejected; secrets belong in platform config, not artifact payloads`);
    }
    collectSecretish(entry, child, errors, seen);
  }
}

function addNameErrors(name: unknown, field: string, errors: string[]): void {
  if (typeof name !== "string") {
    errors.push(`${field}: must be a string`);
    return;
  }
  if (name.length < 3 || name.length > 63) {
    errors.push(`${field}: invalid name ${JSON.stringify(name)}: must be 3-63 characters`);
    return;
  }
  if (!NAME_RE.test(name)) {
    errors.push(`${field}: invalid name ${JSON.stringify(name)}: must match [a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?`);
  }
}

function addVersionErrors(version: unknown, field: string, errors: string[]): void {
  if (typeof version !== "string") {
    errors.push(`${field}: must be a string`);
    return;
  }
  if (version.startsWith("v")) {
    errors.push(`${field}: invalid version ${JSON.stringify(version)}: must not carry a leading 'v'`);
    return;
  }
  if (!VERSION_RE.test(version)) {
    errors.push(`${field}: invalid version ${JSON.stringify(version)}: not SemVer 2.0.0`);
  }
}

function addStringErrors(value: unknown, field: string, errors: string[]): void {
  if (value !== undefined && value !== null && typeof value !== "string") errors.push(`${field}: must be a string`);
}

function addStringArrayErrors(value: unknown, field: string, errors: string[]): void {
  if (value === undefined || value === null) return;
  if (!Array.isArray(value)) {
    errors.push(`${field}: must be an array of strings`);
    return;
  }
  value.forEach((entry, i) => {
    if (typeof entry !== "string") errors.push(`${field}[${i}]: must be a string`);
  });
}

function addLabelsErrors(value: unknown, field: string, errors: string[]): void {
  if (value === undefined || value === null) return;
  if (!Array.isArray(value)) {
    errors.push(`${field}: must be an array of strings`);
    return;
  }
  if (value.length > MAX_LABELS) errors.push(`${field}: too many labels: ${value.length} > ${MAX_LABELS}`);
  value.forEach((label, i) => {
    if (typeof label !== "string") errors.push(`${field}[${i}]: must be a string`);
    else if (label.length > MAX_LABEL_LENGTH || !LABEL_RE.test(label)) errors.push(`${field}: invalid label ${JSON.stringify(label)}`);
  });
}

function addAnnotationsErrors(value: unknown, field: string, errors: string[]): void {
  if (value === undefined || value === null) return;
  if (!isRecord(value)) {
    errors.push(`${field}: must be an object of string values`);
    return;
  }
  for (const [key, entry] of Object.entries(value)) {
    if (!ANNOTATION_KEY_RE.test(key)) errors.push(`${field}: invalid annotation key ${JSON.stringify(key)}: must be reverse-DNS`);
    if (typeof entry !== "string") errors.push(`${field}: annotation ${JSON.stringify(key)} must be a string`);
    else if (utf8Bytes(entry) > MAX_ANNOTATION_VALUE_BYTES) {
      errors.push(`${field}: annotation ${JSON.stringify(key)} value exceeds ${MAX_ANNOTATION_VALUE_BYTES} bytes`);
    }
  }
}

function addAuthorsErrors(value: unknown, field: string, errors: string[]): void {
  if (value === undefined || value === null) return;
  if (!Array.isArray(value)) {
    errors.push(`${field}: must be an array`);
    return;
  }
  value.forEach((entry, i) => {
    if (!isRecord(entry)) {
      errors.push(`${field}[${i}]: must be an object`);
      return;
    }
    addStrictKeys(entry, ["name", "email"], `${field}[${i}]`, errors);
    addStringErrors(entry.name, `${field}[${i}].name`, errors);
    addStringErrors(entry.email, `${field}[${i}].email`, errors);
  });
}

function addSchemaSizeErrors(value: unknown, field: string, errors: string[]): void {
  if (value === undefined) return;
  const raw = JSON.stringify(value);
  if (raw !== undefined && utf8Bytes(raw) > MAX_SCHEMA_BYTES) errors.push(`${field}: JSON Schema exceeds ${MAX_SCHEMA_BYTES} bytes`);
}

function addCommonErrors(spec: Record<string, unknown>, errors: string[]): void {
  addNameErrors(spec.name, "name", errors);
  addVersionErrors(spec.version, "version", errors);
  addLabelsErrors(spec.labels, "labels", errors);
  addAnnotationsErrors(spec.annotations, "annotations", errors);
}

function addReferralErrors(raw: unknown, field: string, kind: string, nameOnly: boolean, errors: string[]): void {
  if (!isRecord(raw)) {
    errors.push(`${field}: must be an object`);
    return;
  }
  addStrictKeys(raw, ["kind", "name", "version", "digest"], field, errors);
  if (raw.kind !== kind) {
    errors.push(`${field}.kind: referral kind ${JSON.stringify(raw.kind)} does not match bucket ${JSON.stringify(kind)}`);
  }
  addStringErrors(raw.name, `${field}.name`, errors);
  addStringErrors(raw.version, `${field}.version`, errors);
  addStringErrors(raw.digest, `${field}.digest`, errors);
  if (kind === "tool") {
    const name = typeof raw.name === "string" ? raw.name : "";
    if (name === "" || /[\u0000-\u001f\u007f]/.test(name)) {
      errors.push(`${field}.name: tool names are free strings but must be non-empty and control-char-free`);
    }
    if (typeof raw.digest === "string" && raw.digest !== "") {
      errors.push(`${field}.digest: tools are capabilities, not artifacts: digests are not accepted`);
    }
    return;
  }
  if (typeof raw.name === "string") addNameErrors(raw.name, `${field}.name`, errors);
  else if (raw.name === undefined) addNameErrors("", `${field}.name`, errors);
  const version = typeof raw.version === "string" ? raw.version : "";
  const digest = typeof raw.digest === "string" ? raw.digest : "";
  if (version === "" && digest === "" && !nameOnly) errors.push(`${field}: referral needs a version or digest`);
  if (version !== "") addVersionErrors(version, `${field}.version`, errors);
  if (digest !== "") {
    if (digest === "sha256:external") errors.push(`${field}.digest: the "sha256:external" sentinel is never accepted from publishers`);
    else if (!DIGEST_RE.test(digest)) errors.push(`${field}.digest: invalid digest ${JSON.stringify(digest)}: want sha256:<64 hex chars>`);
  }
}

function addAgentSpecErrors(spec: Record<string, unknown>, errors: string[]): void {
  addStrictKeys(
    spec,
    ["name", "version", "description", "license", "authors", "labels", "model", "references", "io", "instructionsDigest", "evals", "annotations"],
    "spec",
    errors,
  );
  addCommonErrors(spec, errors);
  addStringErrors(spec.description, "description", errors);
  addStringErrors(spec.license, "license", errors);
  addAuthorsErrors(spec.authors, "authors", errors);
  if (typeof spec.instructionsDigest !== "string" || !DIGEST_RE.test(spec.instructionsDigest)) {
    errors.push("instructionsDigest: agent descriptors carry a sha256 digest of the instructions layer");
  }
  if (spec.model !== undefined && spec.model !== null) {
    if (!isRecord(spec.model)) {
      errors.push("model: must be an object");
    } else {
      addStrictKeys(spec.model, ["providers", "minContextTokens", "capabilities"], "model", errors);
      addStringArrayErrors(spec.model.providers, "model.providers", errors);
      addStringArrayErrors(spec.model.capabilities, "model.capabilities", errors);
      if (spec.model.minContextTokens !== undefined && spec.model.minContextTokens !== null) {
        if (typeof spec.model.minContextTokens !== "number" || !Number.isInteger(spec.model.minContextTokens)) {
          errors.push("model.minContextTokens: must be an integer");
        }
      }
    }
  }
  if (spec.references !== undefined && spec.references !== null) {
    if (!isRecord(spec.references)) {
      errors.push("references: must be an object");
    } else {
      addStrictKeys(spec.references, ["tools", "mcp", "skills", "prompts", "subAgents"], "references", errors);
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
          errors.push(`references.${bucket}: must be an array`);
          continue;
        }
        total += value.length;
      }
      if (total > MAX_REFERRALS) errors.push(`references: ${total} referrals exceed the ${MAX_REFERRALS} cap`);
      else {
        for (const [bucket, kind] of buckets) {
          const value = spec.references[bucket];
          if (!Array.isArray(value)) continue;
          value.forEach((entry, i) => addReferralErrors(entry, `references.${bucket}[${i}]`, kind, false, errors));
        }
      }
    }
  }
  if (spec.io !== undefined && spec.io !== null) {
    if (!isRecord(spec.io)) {
      errors.push("io: must be an object");
    } else {
      addStrictKeys(spec.io, ["input", "output"], "io", errors);
      addSchemaSizeErrors(spec.io.input, "io.input", errors);
      addSchemaSizeErrors(spec.io.output, "io.output", errors);
    }
  }
  if (spec.evals !== undefined && spec.evals !== null) {
    if (!isRecord(spec.evals)) {
      errors.push("evals: must be an object");
    } else {
      addStrictKeys(spec.evals, ["datasets", "suites"], "evals", errors);
      for (const key of ["datasets", "suites"]) {
        const value = spec.evals[key];
        if (value !== undefined && value !== null && !Array.isArray(value)) errors.push(`evals.${key}: must be an array`);
      }
    }
  }
}

function addMcpSpecErrors(spec: Record<string, unknown>, errors: string[]): void {
  addStrictKeys(
    spec,
    ["name", "version", "description", "license", "authors", "labels", "transport", "capabilities", "tools", "container", "annotations"],
    "spec",
    errors,
  );
  addCommonErrors(spec, errors);
  addStringErrors(spec.description, "description", errors);
  addStringErrors(spec.license, "license", errors);
  addAuthorsErrors(spec.authors, "authors", errors);
  addStringErrors(spec.container, "container", errors);
  addStringArrayErrors(spec.capabilities, "capabilities", errors);
  if (spec.transport === undefined || spec.transport === null) {
    errors.push("transport: transport is required");
  } else if (!isRecord(spec.transport)) {
    errors.push("transport: must be an object");
  } else {
    addStrictKeys(spec.transport, ["type", "endpoint", "command"], "transport", errors);
    const transport = spec.transport;
    addStringErrors(transport.type, "transport.type", errors);
    addStringErrors(transport.endpoint, "transport.endpoint", errors);
    addStringArrayErrors(transport.command, "transport.command", errors);
    if (transport.type === "stdio") {
      if (!Array.isArray(transport.command) || transport.command.length === 0) errors.push("transport.command: stdio transport needs a command");
    } else if (transport.type === "sse" || transport.type === "streamable-http") {
      if (typeof transport.endpoint !== "string" || transport.endpoint === "") errors.push(`transport.endpoint: ${transport.type} transport needs an endpoint`);
    } else {
      errors.push("transport.type: transport must be stdio, sse, or streamable-http");
    }
  }
  if (spec.tools !== undefined && spec.tools !== null) {
    if (!Array.isArray(spec.tools)) {
      errors.push("tools: must be an array");
    } else {
      spec.tools.forEach((tool, i) => {
        const prefix = `tools[${i}]`;
        if (!isRecord(tool)) {
          errors.push(`${prefix}: must be an object`);
          return;
        }
        addStrictKeys(tool, ["name", "description", "inputSchema"], prefix, errors);
        if (typeof tool.name !== "string" || tool.name === "") errors.push(`${prefix}.name: tool name is required`);
        addStringErrors(tool.description, `${prefix}.description`, errors);
        addSchemaSizeErrors(tool.inputSchema, `${prefix}.inputSchema`, errors);
      });
    }
  }
}

function addSkillSpecErrors(spec: Record<string, unknown>, errors: string[]): void {
  addStrictKeys(
    spec,
    ["name", "version", "description", "license", "labels", "procedure", "examples", "requiredTools", "annotations"],
    "spec",
    errors,
  );
  addCommonErrors(spec, errors);
  addStringErrors(spec.description, "description", errors);
  addStringErrors(spec.license, "license", errors);
  addStringErrors(spec.procedure, "procedure", errors);
  if (spec.examples !== undefined && spec.examples !== null && !Array.isArray(spec.examples)) errors.push("examples: must be an array");
  if (spec.requiredTools !== undefined && spec.requiredTools !== null) {
    if (!Array.isArray(spec.requiredTools)) {
      errors.push("requiredTools: must be an array");
    } else {
      spec.requiredTools.forEach((entry, i) => addReferralErrors(entry, `requiredTools[${i}]`, "tool", true, errors));
    }
  }
}

function addPromptSpecErrors(spec: Record<string, unknown>, errors: string[]): void {
  addStrictKeys(
    spec,
    ["name", "version", "description", "license", "labels", "templates", "modelHints", "tests", "annotations"],
    "spec",
    errors,
  );
  addCommonErrors(spec, errors);
  addStringErrors(spec.description, "description", errors);
  addStringErrors(spec.license, "license", errors);
  if (spec.templates === undefined || spec.templates === null) {
    errors.push("templates: at least one template is required");
  } else if (!Array.isArray(spec.templates)) {
    errors.push("templates: must be an array");
  } else {
    if (spec.templates.length === 0) errors.push("templates: at least one template is required");
    spec.templates.forEach((template, i) => {
      const prefix = `templates[${i}]`;
      if (!isRecord(template)) {
        errors.push(`${prefix}: must be an object`);
        return;
      }
      addStrictKeys(template, ["name", "body", "variables"], prefix, errors);
      if (typeof template.name !== "string" || template.name === "") errors.push(`${prefix}.name: template name is required`);
      if (typeof template.body !== "string" || template.body === "") errors.push(`${prefix}.body: template body is required`);
      if (template.variables !== undefined && template.variables !== null) {
        if (!Array.isArray(template.variables)) {
          errors.push(`${prefix}.variables: must be an array`);
        } else {
          template.variables.forEach((variable, j) => {
            const vPrefix = `${prefix}.variables[${j}]`;
            if (!isRecord(variable)) {
              errors.push(`${vPrefix}: must be an object`);
              return;
            }
            addStrictKeys(variable, ["name", "type", "required", "default"], vPrefix, errors);
            if (typeof variable.name !== "string" || variable.name === "") errors.push(`${vPrefix}.name: variable name is required`);
            addStringErrors(variable.type, `${vPrefix}.type`, errors);
            if (variable.required !== undefined && variable.required !== null && typeof variable.required !== "boolean") {
              errors.push(`${vPrefix}.required: must be a boolean`);
            }
          });
        }
      }
    });
  }
  if (spec.modelHints !== undefined && spec.modelHints !== null) {
    if (!isRecord(spec.modelHints)) {
      errors.push("modelHints: must be an object");
    } else {
      addStrictKeys(spec.modelHints, ["providers", "temperature"], "modelHints", errors);
      addStringArrayErrors(spec.modelHints.providers, "modelHints.providers", errors);
      if (spec.modelHints.temperature !== undefined && spec.modelHints.temperature !== null) {
        if (!isRecord(spec.modelHints.temperature)) {
          errors.push("modelHints.temperature: must be an object");
        } else {
          addStrictKeys(spec.modelHints.temperature, ["min", "max"], "modelHints.temperature", errors);
          for (const key of ["min", "max"]) {
            const value = spec.modelHints.temperature[key];
            if (value !== undefined && value !== null && (typeof value !== "number" || !Number.isFinite(value))) {
              errors.push(`modelHints.temperature.${key}: must be a number`);
            }
          }
        }
      }
    }
  }
  if (spec.tests !== undefined && spec.tests !== null && !Array.isArray(spec.tests)) errors.push("tests: must be an array");
}

export function validateDescriptorLocally(descriptor: unknown, type: string): string[] {
  if (!isRecord(descriptor)) return ["descriptor: must be a JSON object"];
  const errors: string[] = [];
  if (utf8Bytes(JSON.stringify(descriptor)) > MAX_DESCRIPTOR_BYTES) errors.push(`descriptor: exceeds ${MAX_DESCRIPTOR_BYTES} bytes`);
  const secretErrors: string[] = [];
  collectSecretish(descriptor.spec, "spec", secretErrors);
  if (secretErrors.length > 0) return secretErrors;
  addStrictKeys(descriptor, ["schemaVersion", "type", "spec"], "descriptor", errors);
  if (descriptor.schemaVersion === undefined) errors.push("schemaVersion: schemaVersion is required");
  else if (descriptor.schemaVersion !== 1) errors.push(`schemaVersion: schemaVersion ${String(descriptor.schemaVersion)} unsupported, want 1`);
  if (descriptor.type === undefined) errors.push("type: type is required");
  else if (typeof descriptor.type !== "string" || !["agent", "mcp", "skill", "prompt"].includes(descriptor.type)) {
    errors.push(`type: unknown type ${JSON.stringify(descriptor.type)}`);
  } else if (descriptor.type !== type) errors.push(`type: descriptor type ${JSON.stringify(descriptor.type)} does not match requested ${JSON.stringify(type)}`);
  if (descriptor.spec === undefined) errors.push("spec: spec is required");
  else if (!isRecord(descriptor.spec)) errors.push("spec: must be a JSON object");
  if (errors.length === 0 && isRecord(descriptor.spec)) {
    switch (type) {
      case "agent":
        addAgentSpecErrors(descriptor.spec, errors);
        break;
      case "mcp":
        addMcpSpecErrors(descriptor.spec, errors);
        break;
      case "skill":
        addSkillSpecErrors(descriptor.spec, errors);
        break;
      case "prompt":
        addPromptSpecErrors(descriptor.spec, errors);
        break;
    }
  }
  return errors;
}

export function validateLayersLocally(type: string, layers: PublishLayer[], limits: LayerValidationLimits = {}): string[] {
  const errors: string[] = [];
  const maxLayers = Math.min(MAX_LAYERS, limits.maxLayers ?? MAX_LAYERS);
  if (layers.length > maxLayers) errors.push(`layers: ${layers.length} layers exceed the ${maxLayers}-layer cap`);
  const pushLayerLimit = limits.maxLayerBytes ?? MAX_LAYER_BYTES;
  const seen = new Set<string>();
  let total = 0;
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i];
    const meta = LAYER_MEDIA_TYPES.find((m) => m.mediaType === layer.mediaType);
    if (!meta || !(meta.types as readonly string[]).includes(type)) {
      errors.push(`layers[${i}].mediaType: ${JSON.stringify(layer.mediaType)} is not allowed for ${type} artifacts`);
    }
    if (seen.has(layer.mediaType)) {
      errors.push(`layers[${i}]: duplicate layer media type ${JSON.stringify(layer.mediaType)}`);
    } else {
      seen.add(layer.mediaType);
    }
    const bytes = decodeBase64Strict(layer.contentBase64);
    if (!bytes) {
      errors.push(`layers[${i}].contentBase64: is not valid base64`);
      continue;
    }
    const specLimit = LAYER_LIMITS[layer.mediaType] ?? pushLayerLimit;
    const limit = Math.min(specLimit, pushLayerLimit);
    if (bytes.length > limit) errors.push(`layers[${i}]: exceeds its ${limit} byte cap`);
    total += bytes.length;
  }
  for (const required of REQUIRED_LAYERS[type] ?? []) {
    if (!seen.has(required)) errors.push(`layers: missing required layer ${required}`);
  }
  if (total > MAX_TOTAL_BYTES) errors.push(`layers: total layer size ${total} exceeds ${MAX_TOTAL_BYTES}`);
  const maxArtifact = Math.min(MAX_TOTAL_BYTES, limits.maxArtifactBytes ?? MAX_TOTAL_BYTES);
  const artifactBytes = (limits.descriptorBytes ?? 0) + total;
  if (artifactBytes > maxArtifact) errors.push(`artifact: ${artifactBytes} bytes exceeds ${maxArtifact}-byte limit`);
  return errors;
}

export async function instructionsLayerDigest(layers: PublishLayer[]): Promise<string | null> {
  const instructions = layers.find((l) => l.mediaType === "application/vnd.weftplane.agent.instructions.v1+markdown");
  if (!instructions) return null;
  const bytes = decodeBase64Strict(instructions.contentBase64);
  if (!bytes) return null;
  return sha256Digest(bytes);
}

export function parseChannels(raw: string): string[] {
  return raw
    .split(",")
    .map((c) => c.trim())
    .filter(Boolean);
}

export function validateChannelsLocally(channels: string[]): string[] {
  const errors: string[] = [];
  if (channels.length > MAX_CHANNELS) errors.push(`channels: exceeds the ${MAX_CHANNELS}-entry limit`);
  channels.forEach((c, i) => {
    if (!CHANNEL_RE.test(c)) errors.push(`channels[${i}]: invalid channel name ${JSON.stringify(c)}: must match [a-z0-9-]{1,32}`);
  });
  return errors;
}

export function createPublishSession(request: PublishSessionRequest, signal?: AbortSignal): Promise<PublishSessionResponse> {
  const body: Record<string, unknown> = {
    workspace: request.workspace,
    type: request.type,
    name: request.name,
    version: request.version,
    descriptor: request.descriptor,
  };
  if (request.channels && request.channels.length > 0) body.channels = request.channels;
  return api<PublishSessionResponse>("/publish/session", { method: "POST", body, signal, idempotencyKey: uuidv7() });
}

export function pushArtifact(
  sessionId: string,
  descriptor: Record<string, unknown>,
  layers: PublishLayer[],
  opts: { signal?: AbortSignal; onProgress?: (progress: UploadProgress) => void } = {},
): Promise<PushResponse> {
  return uploadJson<PushResponse>(
    "/publish/push",
    {
      sessionId,
      descriptor,
      layers: layers.map((l) => ({ mediaType: l.mediaType, contentBase64: l.contentBase64 })),
    },
    { signal: opts.signal, onProgress: opts.onProgress, idempotencyKey: uuidv7() },
  );
}

function unwrapSession(raw: unknown): PublishSession {
  const src = isRecord(raw) && isRecord(raw.session) ? raw.session : raw;
  if (!isRecord(src)) return { id: "", state: "failed" };
  const pick = (key: string): string | undefined => (typeof src[key] === "string" ? (src[key] as string) : undefined);
  const out: PublishSession = {
    id: pick("id") ?? "",
    state: pick("state") ?? (pick("id") ? "validating" : "failed"),
  };
  for (const key of ["workspaceId", "artifactKey", "version", "specDigest", "manifestDigest", "requestedBy", "createdAt", "expiresAt", "committedAt"] as const) {
    const v = pick(key);
    if (v !== undefined) out[key] = v;
  }
  return out;
}

export function reportPublishManifest(workspace: string, sessionId: string, manifestDigest: string): Promise<PublishSession>;
export function reportPublishManifest(sessionId: string, manifestDigest: string, workspace: string): Promise<PublishSession>;
export function reportPublishManifest(a: string, b: string, c: string): Promise<PublishSession> {
  let workspace: string;
  let sessionId: string;
  let manifestDigest: string;
  if (b.startsWith("sha256:")) {
    sessionId = a;
    manifestDigest = b;
    workspace = c;
  } else {
    workspace = a;
    sessionId = b;
    manifestDigest = c;
  }
  return api<unknown>(`/v1/publish/sessions/${encodeURIComponent(sessionId)}/manifest?workspace=${encodeURIComponent(workspace)}`, {
    method: "PUT",
    body: { manifestDigest },
  }).then(unwrapSession);
}

export function getPublishSession(workspace: string, sessionId: string, signal?: AbortSignal): Promise<PublishSession> {
  return api<unknown>(`/v1/publish/sessions/${encodeURIComponent(sessionId)}?workspace=${encodeURIComponent(workspace)}`, { signal }).then(unwrapSession);
}

export function commitPublish(ws: string, sessionId: string, signal?: AbortSignal): Promise<PublishCommitResponse> {
  return api<PublishCommitResponse>("/publish/commit", {
    method: "POST",
    body: { workspace: ws, sessionId },
    signal,
    idempotencyKey: uuidv7(),
  });
}

export interface ReferralReportRow {
  index: number;
  kind: string;
  name: string;
  requested: string;
  status: string;
  resolvedDigest?: string;
  detail?: string;
}

function firstString(...values: unknown[]): string {
  for (const v of values) {
    if (typeof v === "string" && v !== "") return v;
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return "";
}

function normalizeStatus(raw: string, hasDigest: boolean): string {
  const s = raw.toLowerCase().replace(/[_\s]+/g, "-");
  if (s === "resolved" || s === "ok" || s === "verified" || s === "found" || s === "pass") return "resolved";
  if (s === "missing" || s === "not-found" || s === "unresolved" || s === "absent") return "missing";
  if (s === "digest-mismatch" || s === "mismatch" || s === "conflict") return "digest-mismatch";
  if (s === "tombstoned" || s === "tombstone" || s === "deleted") return "tombstoned";
  if (s === "") return hasDigest ? "resolved" : "missing";
  return s;
}

export function referralReportRows(report: unknown): ReferralReportRow[] {
  if (!report) return [];
  let list: unknown[] = [];
  if (Array.isArray(report)) list = report;
  else if (typeof report === "object") {
    const rec = report as Record<string, unknown>;
    for (const key of ["referrals", "results", "items", "entries"]) {
      if (Array.isArray(rec[key])) {
        list = rec[key] as unknown[];
        break;
      }
    }
  }
  return list.filter((item) => item && typeof item === "object").map((raw, i) => {
    const item = raw as Record<string, unknown>;
    const resolved = firstString(
      item.resolvedDigest,
      item.resolved_digest,
      item.resolved && typeof item.resolved === "object"
        ? (item.resolved as Record<string, unknown>).digest
        : undefined,
    );
    const rawStatus = firstString(item.status, item.state, item.outcome, item.resolution);
    const detail = firstString(item.detail, item.message, item.reason, item.error);
    return {
      index: i + 1,
      kind: firstString(item.kind, item.type) || "referral",
      name: firstString(item.name, item.ref, item.reference) || "—",
      requested: firstString(item.requested, item.version, item.digest, item.ref) || "—",
      status: normalizeStatus(rawStatus, resolved !== ""),
      ...(resolved ? { resolvedDigest: resolved } : {}),
      ...(detail ? { detail } : {}),
    };
  });
}
