import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Problem, type UploadProgress } from "../api/client.js";
import {
  LAYER_LIMITS,
  LAYER_MEDIA_TYPES,
  NAME_RE,
  VERSION_RE,
  commitPublish,
  createPublishSession,
  decodeBase64Strict,
  encodeBase64,
  getPublishSession,
  hasSecretShapedKey,
  instructionsLayerDigest,
  parseChannels,
  pushArtifact,
  referralReportRows,
  reportPublishManifest,
  sha256Digest,
  utf8Bytes,
  validateChannelsLocally,
  validateDescriptorLocally,
  validateLayersLocally,
  type LayerMediaType,
  type LayerValidationLimits,
  type PublishCommitResponse,
  type PublishLayer,
  type PublishPlan,
  type PublishSession,
  type PublishSessionResponse,
  type PushResponse,
} from "../api/publish.js";
import type { ArtifactType } from "../api/types.js";
import { DataTable, type Column } from "../components/DataTable.js";
import { DigestChip } from "../components/DigestChip.js";
import { ProblemBanner } from "../components/ProblemBanner.js";
import { useWorkspaces } from "../state/workspace.jsx";

const ARTIFACT_TYPES: ArtifactType[] = ["agent", "mcp", "skill", "prompt"];
const INSTRUCTIONS_MEDIA_TYPE = "application/vnd.weftplane.agent.instructions.v1+markdown" as LayerMediaType;
const README_MEDIA_TYPE = "application/vnd.weftplane.readme.v1+markdown" as LayerMediaType;
const POLL_INTERVAL_MS = 500;
const MAX_POLLS = 20;

let layerSequence = 0;
function nextLayerKey(): string {
  layerSequence += 1;
  return `layer-${layerSequence}`;
}

interface LayerDraft {
  key: string;
  mediaType: LayerMediaType;
  contentBase64: string;
  text: string;
  size: number;
  digest?: string;
  fileName?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function mediaTypesFor(type: ArtifactType) {
  return LAYER_MEDIA_TYPES.filter((m) => (m.types as readonly string[]).includes(type));
}

function defaultLayer(type: ArtifactType): LayerDraft {
  const allowed = mediaTypesFor(type);
  const required = type === "agent" ? allowed.find((m) => m.mediaType === INSTRUCTIONS_MEDIA_TYPE) : undefined;
  const fallback = required ?? allowed.find((m) => m.mediaType === README_MEDIA_TYPE) ?? allowed[0];
  return {
    key: nextLayerKey(),
    mediaType: fallback.mediaType,
    contentBase64: "",
    text: "",
    size: 0,
  };
}

function defaultName(type: ArtifactType): string {
  switch (type) {
    case "agent":
      return "my-agent";
    case "mcp":
      return "my-mcp";
    case "skill":
      return "my-skill";
    case "prompt":
      return "my-prompt";
  }
}

function templateDescriptor(type: ArtifactType, name: string, version: string): string {
  const n = name || defaultName(type);
  const v = version || "1.0.0";
  if (type === "agent") {
    return JSON.stringify(
      {
        schemaVersion: 1,
        type: "agent",
        spec: {
          name: n,
          version: v,
          description: "",
          labels: [],
          references: { tools: [], mcp: [], skills: [], prompts: [], subAgents: [] },
          instructionsDigest: `sha256:${"0".repeat(64)}`,
        },
      },
      null,
      2,
    );
  }
  if (type === "mcp") {
    return JSON.stringify(
      {
        schemaVersion: 1,
        type: "mcp",
        spec: {
          name: n,
          version: v,
          description: "",
          labels: [],
          transport: { type: "stdio", command: ["node", "server.js"] },
        },
      },
      null,
      2,
    );
  }
  if (type === "skill") {
    return JSON.stringify(
      {
        schemaVersion: 1,
        type: "skill",
        spec: {
          name: n,
          version: v,
          description: "",
          labels: [],
          procedure: "",
          requiredTools: [],
        },
      },
      null,
      2,
    );
  }
  return JSON.stringify(
    {
      schemaVersion: 1,
      type: "prompt",
      spec: {
        name: n,
        version: v,
        description: "",
        labels: [],
        templates: [{ name: "default", body: "{{input}}", variables: [{ name: "input", type: "string", required: true }] }],
      },
    },
    null,
    2,
  );
}

function syncDescriptorIdentity(text: string, type: ArtifactType, name: string, version: string): string {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed) || parsed.type !== type || !isRecord(parsed.spec)) return text;
    if (parsed.spec.name === name && parsed.spec.version === version) return text;
    return JSON.stringify({ ...parsed, spec: { ...parsed.spec, name, version } }, null, 2);
  } catch {
    return text;
  }
}

function applyInstructionsDigest(text: string, digest: string): string {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed) || parsed.type !== "agent" || !isRecord(parsed.spec)) return text;
    if (parsed.spec.instructionsDigest === digest) return text;
    return JSON.stringify({ ...parsed, spec: { ...parsed.spec, instructionsDigest: digest } }, null, 2);
  } catch {
    return text;
  }
}

function isAllowedMediaType(type: ArtifactType, value: string): value is LayerMediaType {
  return mediaTypesFor(type).some((m) => m.mediaType === value);
}

function mediaLimit(mediaType: LayerMediaType): number {
  return LAYER_LIMITS[mediaType] ?? LAYER_LIMITS[README_MEDIA_TYPE];
}

function problemOf(err: unknown, fallback: string): Problem {
  return err instanceof Problem ? err : new Problem(0, fallback, err instanceof Error ? err.message : String(err));
}

function isPollableState(state: string | undefined): boolean {
  const s = (state ?? "").toLowerCase();
  return s === "validating" || s === "pushing";
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      window.clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function PublishPage() {
  const { selected } = useWorkspaces();
  const wsName = selected?.name;
  const [type, setType] = useState<ArtifactType>("agent");
  const [name, setName] = useState("");
  const [version, setVersion] = useState("");
  const [channelsInput, setChannelsInput] = useState("");
  const [descriptorText, setDescriptorText] = useState(() => templateDescriptor("agent", "", ""));
  const [autoSyncDescriptor, setAutoSyncDescriptor] = useState(true);
  const [layers, setLayers] = useState<LayerDraft[]>(() => [defaultLayer("agent")]);
  const [descriptorDigest, setDescriptorDigest] = useState<string | null>(null);
  const [localErrors, setLocalErrors] = useState<string[]>([]);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [sessionResponse, setSessionResponse] = useState<PublishSessionResponse | null>(null);
  const [sessionWorkspace, setSessionWorkspace] = useState<string | null>(null);
  const [pushedSession, setPushedSession] = useState<PublishSession | null>(null);
  const [pushResult, setPushResult] = useState<PushResponse | null>(null);
  const [commitResult, setCommitResult] = useState<PublishCommitResponse | null>(null);
  const [commitFailed, setCommitFailed] = useState(false);
  const [syncProblem, setSyncProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState<"validating" | "pushing" | "committing" | null>(null);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [aborted, setAborted] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const parsedDescriptor = useMemo((): {
    descriptor?: Record<string, unknown>;
    parseError?: string;
    serialized?: string;
  } => {
    try {
      const parsed: unknown = JSON.parse(descriptorText);
      if (!isRecord(parsed)) return { parseError: "Descriptor must be a JSON object" };
      return { descriptor: parsed, serialized: JSON.stringify(parsed) };
    } catch (err: unknown) {
      return { parseError: err instanceof Error ? err.message : "Malformed JSON" };
    }
  }, [descriptorText]);

  useEffect(() => {
    if (!parsedDescriptor.serialized) {
      setDescriptorDigest(null);
      return;
    }
    let cancelled = false;
    void sha256Digest(parsedDescriptor.serialized)
      .then((d) => {
        if (!cancelled) setDescriptorDigest(d);
      })
      .catch(() => {
        if (!cancelled) setDescriptorDigest(null);
      });
    return () => {
      cancelled = true;
    };
  }, [parsedDescriptor.serialized]);

  useEffect(() => {
    if (type !== "agent") return;
    const instructions = layers.find((l) => l.mediaType === INSTRUCTIONS_MEDIA_TYPE);
    if (!instructions || !instructions.contentBase64) return;
    const bytes = decodeBase64Strict(instructions.contentBase64);
    if (!bytes) return;
    let cancelled = false;
    void sha256Digest(bytes)
      .then((digest) => {
        if (!cancelled) setDescriptorText((prev) => applyInstructionsDigest(prev, digest));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [type, layers]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const secretShaped = useMemo(() => {
    if (!parsedDescriptor.descriptor) return false;
    return hasSecretShapedKey(parsedDescriptor.descriptor);
  }, [parsedDescriptor.descriptor]);

  const resetFlow = (nextType: ArtifactType = type): void => {
    abortRef.current?.abort();
    abortRef.current = null;
    setType(nextType);
    setAutoSyncDescriptor(true);
    setDescriptorText(templateDescriptor(nextType, name, version));
    setLayers([defaultLayer(nextType)]);
    setSessionResponse(null);
    setSessionWorkspace(null);
    setPushedSession(null);
    setPushResult(null);
    setCommitResult(null);
    setCommitFailed(false);
    setSyncProblem(null);
    setProgress(null);
    setLocalErrors([]);
    setProblem(null);
    setAborted(false);
  };

  const changeType = (next: ArtifactType): void => {
    if (next === type) return;
    resetFlow(next);
  };

  const updateLayer = (key: string, patch: Partial<LayerDraft>): void => {
    setLayers((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };

  const onLayerText = (key: string, text: string): void => {
    const bytes = new TextEncoder().encode(text);
    const contentBase64 = encodeBase64(bytes);
    updateLayer(key, {
      text,
      contentBase64,
      size: bytes.length,
      digest: undefined,
      fileName: undefined,
    });
    void sha256Digest(bytes)
      .then((digest) => {
        setLayers((prev) => prev.map((l) => (l.key === key && l.contentBase64 === contentBase64 ? { ...l, digest } : l)));
      })
      .catch(() => undefined);
  };

  const onLayerFile = (key: string, file: File | undefined): void => {
    if (!file) return;
    const layer = layers.find((l) => l.key === key);
    const limit = layer ? mediaLimit(layer.mediaType) : LAYER_LIMITS[README_MEDIA_TYPE];
    if (file.size > limit) {
      setProblem(new Problem(422, "validation-failed", `Layer ${file.name} exceeds the ${limit}-byte limit`));
      return;
    }
    void file
      .arrayBuffer()
      .then((buf) => {
        const bytes = new Uint8Array(buf);
        const contentBase64 = encodeBase64(bytes);
        updateLayer(key, {
          contentBase64,
          text: "",
          size: bytes.length,
          fileName: file.name,
          digest: undefined,
        });
        return sha256Digest(bytes).then((digest) => {
          setLayers((prev) => prev.map((l) => (l.key === key && l.contentBase64 === contentBase64 ? { ...l, digest } : l)));
        });
      })
      .then(() => setProblem(null))
      .catch((err: unknown) => setProblem(problemOf(err, "layer-file")));
  };

  const addLayer = (): void => {
    const allowed = mediaTypesFor(type);
    const used = new Set(layers.map((l) => l.mediaType));
    const nextType = allowed.find((m) => !used.has(m.mediaType));
    if (!nextType) return;
    setLayers((prev) => [...prev, { key: nextLayerKey(), mediaType: nextType.mediaType, contentBase64: "", text: "", size: 0 }]);
  };

  const removeLayer = (key: string): void => {
    setLayers((prev) => prev.filter((l) => l.key !== key));
  };

  const collectLayers = (): { layers: PublishLayer[]; errors: string[] } => {
    const errors: string[] = [];
    const out: PublishLayer[] = [];
    for (const layer of layers) {
      if (!layer.contentBase64) {
        const label = LAYER_MEDIA_TYPES.find((m) => m.mediaType === layer.mediaType)?.label ?? layer.mediaType;
        errors.push(`Layer "${label}" has no content; choose a file or enter text`);
        continue;
      }
      out.push({ mediaType: layer.mediaType, contentBase64: layer.contentBase64 });
    }
    return { layers: out, errors };
  };

  const prepareBundle = async (
    plan?: PublishPlan | null,
  ): Promise<{ descriptor: Record<string, unknown>; channels: string[]; layers: PublishLayer[] } | null> => {
    const errors: string[] = [];
    if (!wsName) errors.push("Select a workspace before publishing");
    if (!name || name.length < 3 || name.length > 63 || !NAME_RE.test(name)) {
      errors.push("name: must be 3-63 characters matching [a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?");
    }
    if (!version || version.startsWith("v") || !VERSION_RE.test(version)) {
      errors.push("version: must be SemVer 2.0.0 without a leading 'v'");
    }
    const channels = parseChannels(channelsInput);
    errors.push(...validateChannelsLocally(channels));

    let descriptor = parsedDescriptor.descriptor;
    if (parsedDescriptor.parseError || !descriptor) {
      errors.push(`Descriptor JSON: ${parsedDescriptor.parseError ?? "not an object"}`);
    }
    const collected = collectLayers();
    errors.push(...collected.errors);

    if (descriptor && type === "agent" && collected.errors.length === 0 && descriptor.type === "agent") {
      const digest = await instructionsLayerDigest(collected.layers);
      const spec = isRecord(descriptor.spec) ? descriptor.spec : null;
      if (digest && spec && spec.instructionsDigest !== digest) {
        descriptor = { ...descriptor, spec: { ...spec, instructionsDigest: digest } };
        setDescriptorText(JSON.stringify(descriptor, null, 2));
      }
    }

    if (descriptor) {
      errors.push(...validateDescriptorLocally(descriptor, type));
      const spec = isRecord(descriptor.spec) ? descriptor.spec : null;
      if (spec && name !== "" && spec.name !== name) {
        errors.push(`name: descriptor spec.name ${JSON.stringify(spec.name)} does not match form name ${JSON.stringify(name)}`);
      }
      if (spec && version !== "" && spec.version !== version) {
        errors.push(`version: descriptor spec.version ${JSON.stringify(spec.version)} does not match form version ${JSON.stringify(version)}`);
      }
    }

    if (collected.errors.length === 0) {
      const limits: LayerValidationLimits = {
        descriptorBytes: parsedDescriptor.serialized ? utf8Bytes(parsedDescriptor.serialized) : 0,
      };
      if (plan) {
        if (plan.maxLayers !== undefined) limits.maxLayers = plan.maxLayers;
        if (plan.maxLayerBytes !== undefined) limits.maxLayerBytes = plan.maxLayerBytes;
        if (plan.maxArtifactBytes !== undefined) limits.maxArtifactBytes = plan.maxArtifactBytes;
      }
      if (descriptor) {
        limits.descriptorBytes = utf8Bytes(JSON.stringify(descriptor));
        if (type === "agent" && collected.layers.length > 0) {
          const instructions = collected.layers.find((l) => l.mediaType === INSTRUCTIONS_MEDIA_TYPE);
          const spec = isRecord(descriptor.spec) ? descriptor.spec : null;
          if (instructions && spec && typeof spec.instructionsDigest === "string") {
            const digest = await instructionsLayerDigest(collected.layers);
            if (digest && digest !== spec.instructionsDigest) {
              errors.push("instructionsDigest: descriptor instructionsDigest does not match the instructions layer bytes");
            }
          }
        }
      }
      errors.push(...validateLayersLocally(type, collected.layers, limits));
    }

    setLocalErrors(errors);
    if (errors.length > 0 || !descriptor) return null;
    return { descriptor, channels, layers: collected.layers };
  };

  const startSession = async (andPush: boolean): Promise<void> => {
    if (!wsName || busy || sessionResponse) return;
    setProblem(null);
    setSyncProblem(null);
    setAborted(false);
    setPushResult(null);
    setCommitResult(null);
    setCommitFailed(false);
    setPushedSession(null);
    const workspace = wsName;
    setBusy("validating");
    try {
      const prepared = await prepareBundle();
      if (!prepared) {
        setBusy(null);
        return;
      }
      const response = await createPublishSession({
        workspace,
        type,
        name,
        version,
        descriptor: prepared.descriptor,
        channels: prepared.channels,
      });
      setSessionResponse(response);
      setSessionWorkspace(workspace);
      setBusy(null);
      if (andPush && response.pushPlan) {
        await runPush(response, prepared.descriptor, workspace, prepared.layers);
      }
    } catch (err: unknown) {
      setProblem(problemOf(err, "publish-session"));
      setBusy(null);
    }
  };

  const reportAndPoll = async (
    workspace: string,
    sessionId: string,
    manifestDigest: string,
    signal: AbortSignal,
  ): Promise<PublishSession> => {
    const reported = await reportPublishManifest(workspace, sessionId, manifestDigest);
    setPushedSession(reported);
    if (!isPollableState(reported.state)) return reported;
    let current = reported;
    for (let attempt = 0; attempt < MAX_POLLS; attempt += 1) {
      current = await getPublishSession(workspace, sessionId, signal);
      setPushedSession(current);
      if (!isPollableState(current.state)) return current;
      if (attempt < MAX_POLLS - 1) await sleep(POLL_INTERVAL_MS, signal);
    }
    return current;
  };

  const commitForSession = async (
    workspace: string,
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<void> => {
    setBusy("committing");
    setSyncProblem(null);
    setCommitFailed(false);
    try {
      const committed = await commitPublish(workspace, sessionId, signal);
      setCommitResult(committed);
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setAborted(true);
      } else {
        setCommitFailed(true);
        setSyncProblem(problemOf(err, "publish-commit"));
      }
    } finally {
      setBusy(null);
    }
  };

  const runPush = async (
    response: PublishSessionResponse,
    descriptor: Record<string, unknown>,
    workspace: string,
    preparedLayers?: PublishLayer[],
  ): Promise<void> => {
    if (!response.pushPlan || !response.session.id) return;
    const prepared = preparedLayers ? { layers: preparedLayers, errors: [] } : collectLayers();
    const layerErrors = [...prepared.errors];
    if (layerErrors.length === 0) {
      const limits: LayerValidationLimits = {
        descriptorBytes: utf8Bytes(JSON.stringify(descriptor)),
        maxLayers: response.pushPlan.maxLayers,
        maxLayerBytes: response.pushPlan.maxLayerBytes,
        maxArtifactBytes: response.pushPlan.maxArtifactBytes,
      };
      layerErrors.push(...validateLayersLocally(type, prepared.layers, limits));
    }
    if (layerErrors.length > 0) {
      setLocalErrors(layerErrors);
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy("pushing");
    setProgress(null);
    setProblem(null);
    setSyncProblem(null);
    setCommitResult(null);
    setCommitFailed(false);
    setAborted(false);
    try {
      const pushed = await pushArtifact(response.session.id, descriptor, prepared.layers, {
        signal: controller.signal,
        onProgress: (p) => setProgress(p),
      });
      setPushResult(pushed);
      setProgress(null);
      await reportAndPoll(workspace, response.session.id, pushed.manifestDigest, controller.signal);
      if (controller.signal.aborted) {
        setAborted(true);
        setBusy(null);
        return;
      }
      await commitForSession(workspace, response.session.id, controller.signal);
    } catch (err: unknown) {
      setProgress(null);
      setBusy(null);
      if (err instanceof DOMException && err.name === "AbortError") {
        setAborted(true);
      } else {
        setSyncProblem(problemOf(err, "publish-session-sync"));
      }
    } finally {
      abortRef.current = null;
    }
  };

  const retryCommit = async (): Promise<void> => {
    if (!sessionWorkspace || !sessionResponse || !pushResult || busy) return;
    await commitForSession(sessionWorkspace, sessionResponse.session.id);
  };

  const abortPush = (): void => {
    abortRef.current?.abort();
  };

  const submitValidateOnly = (e: FormEvent): void => {
    e.preventDefault();
    void startSession(false);
  };

  const submitValidateAndPush = (): void => {
    void startSession(true);
  };

  const continuePush = async (): Promise<void> => {
    if (!sessionResponse || !sessionResponse.pushPlan || busy) return;
    const prepared = await prepareBundle(sessionResponse.pushPlan);
    if (!prepared) return;
    await runPush(sessionResponse, prepared.descriptor, sessionWorkspace ?? wsName ?? "", prepared.layers);
  };

  const referralRows = referralReportRows(sessionResponse?.report);
  const referralColumns: Array<Column<(typeof referralRows)[number]>> = [
    { key: "index", header: "#", cell: (r) => r.index },
    { key: "kind", header: "KIND", cell: (r) => r.kind },
    { key: "name", header: "NAME", cell: (r) => r.name },
    { key: "requested", header: "REQUESTED", cell: (r) => r.requested },
    { key: "status", header: "STATUS", cell: (r) => r.status },
    {
      key: "resolved",
      header: "RESOLVED DIGEST / DETAIL",
      cell: (r) => (
        <span>
          {r.resolvedDigest ? <code>{r.resolvedDigest}</code> : null}
          {r.resolvedDigest && r.detail ? " — " : ""}
          {r.detail ?? ""}
          {!r.resolvedDigest && !r.detail ? "—" : ""}
        </span>
      ),
    },
  ];

  const allowedLayers = mediaTypesFor(type);
  const pushPlan = sessionResponse?.pushPlan ?? null;
  const channels = parseChannels(channelsInput);
  const resultHeading = commitResult
    ? "Publish committed"
    : syncProblem || commitFailed
      ? "Publish not committed"
      : busy === "committing"
        ? "Committing publish"
        : busy === "pushing"
          ? "Finalizing publish"
          : "Manifest pushed";
  const committedDigest =
    commitResult?.digest ?? commitResult?.releaseDigest ?? pushResult?.manifestDigest ?? pushedSession?.manifestDigest;

  return (
    <section aria-labelledby="publish-title" className="page">
      <h1 id="publish-title">Publish artifact</h1>
      <p className="muted">
        Build and validate a C3 artifact bundle in the browser. Descriptors and layers are hashed locally with
        WebCrypto SHA-256; the Console does not sign artifacts — signing and verification happen outside this browser
        builder.
      </p>

      {!sessionResponse ? (
        <form className="panel stack-form" onSubmit={submitValidateOnly} aria-label="Publish bundle builder">
          <fieldset className="bundle-fields">
            <legend>Metadata</legend>
            <label>
              Workspace{" "}
              <input value={wsName ?? ""} readOnly placeholder="select a workspace" aria-label="Workspace" />
            </label>
            <label>
              Type{" "}
              <select value={type} onChange={(e) => changeType(e.target.value as ArtifactType)} disabled={busy !== null}>
                {ARTIFACT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Name{" "}
              <input
                value={name}
                onChange={(e) => {
                  const next = e.target.value;
                  setName(next);
                  if (autoSyncDescriptor) setDescriptorText((prev) => syncDescriptorIdentity(prev, type, next, version));
                }}
                placeholder="my-artifact"
                required
              />
            </label>
            <label>
              Version{" "}
              <input
                value={version}
                onChange={(e) => {
                  const next = e.target.value;
                  setVersion(next);
                  if (autoSyncDescriptor) setDescriptorText((prev) => syncDescriptorIdentity(prev, type, name, next));
                }}
                placeholder="1.0.0"
                required
              />
            </label>
            <label>
              Channels (comma-separated, optional){" "}
              <input value={channelsInput} onChange={(e) => setChannelsInput(e.target.value)} placeholder="latest, stable" />
            </label>
          </fieldset>

          <label>
            Descriptor JSON (C3 schemaVersion 1, type {type}, spec object)
            <textarea
              rows={12}
              value={descriptorText}
              onChange={(e) => {
                setDescriptorText(e.target.value);
                setAutoSyncDescriptor(false);
              }}
              spellCheck={false}
              className="code-input"
            />
          </label>
          {parsedDescriptor.parseError ? (
            <p role="alert" className="banner banner-problem">
              Descriptor JSON error: {parsedDescriptor.parseError}
            </p>
          ) : null}
          {secretShaped ? (
            <p role="alert" className="banner banner-problem">
              Descriptor contains a secret-shaped field; secrets are refused before validation or upload.
            </p>
          ) : null}
          <p className="muted">
            Descriptor SHA-256 (serialized bytes):{" "}
            {descriptorDigest ? <code>{descriptorDigest}</code> : "calculating or descriptor invalid"}
          </p>

          <fieldset className="layers-fieldset">
            <legend>Layers</legend>
            {layers.length === 0 ? <p className="muted">No layers added; add the required layers for this artifact type.</p> : null}
            {layers.map((layer, index) => {
              const label = LAYER_MEDIA_TYPES.find((m) => m.mediaType === layer.mediaType)?.label ?? layer.mediaType;
              return (
                <div className="layer-row panel" key={layer.key}>
                  <div className="form-row">
                    <label>
                      Layer {index + 1} media type{" "}
                      <select
                        aria-label={`Layer ${index + 1} media type`}
                        value={layer.mediaType}
                        onChange={(e) => {
                          const next = e.target.value;
                          if (isAllowedMediaType(type, next)) updateLayer(layer.key, { mediaType: next });
                        }}
                      >
                        {allowedLayers.map((m) => (
                          <option key={m.mediaType} value={m.mediaType}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Choose file for layer {index + 1}{" "}
                      <input
                        type="file"
                        aria-label={`Choose file for layer ${index + 1}`}
                        onChange={(e: ChangeEvent<HTMLInputElement>) => onLayerFile(layer.key, e.target.files?.[0])}
                      />
                    </label>
                    <button type="button" onClick={() => removeLayer(layer.key)} aria-label={`Remove layer ${index + 1}`}>
                      Remove layer
                    </button>
                  </div>
                  <label>
                    Layer {index + 1} text content (or choose a file)
                    <textarea
                      rows={3}
                      value={layer.text}
                      onChange={(e) => onLayerText(layer.key, e.target.value)}
                      placeholder={layer.fileName ? `File loaded: ${layer.fileName}` : `Text content for ${label}`}
                      spellCheck={false}
                    />
                  </label>
                  <p className="muted">
                    {layer.fileName ? <span className="tag">file: {layer.fileName}</span> : null}{" "}
                    {layer.size} bytes · cap {mediaLimit(layer.mediaType)} bytes
                    {layer.digest ? (
                      <>
                        {" · "}
                        <code>{layer.digest}</code>
                      </>
                    ) : layer.contentBase64 ? (
                      " · digest pending"
                    ) : (
                      " · no content"
                    )}
                  </p>
                </div>
              );
            })}
            <button type="button" onClick={addLayer} disabled={layers.length >= allowedLayers.length || layers.length >= 8}>
              Add layer
            </button>
          </fieldset>

          {localErrors.length > 0 ? (
            <div role="alert" className="banner banner-problem">
              <div>
                <strong>Validation failed</strong>
                <ul>
                  {localErrors.map((err) => (
                    <li key={err}>{err}</li>
                  ))}
                </ul>
              </div>
            </div>
          ) : null}
          {problem ? <ProblemBanner problem={problem} /> : null}

          <div className="inline-actions">
            <button type="submit" disabled={!wsName || busy !== null}>
              {busy === "validating" ? "Validating…" : "Validate only"}
            </button>
            <button type="button" onClick={submitValidateAndPush} disabled={!wsName || busy !== null}>
              {busy === "validating" ? "Starting…" : "Validate and push"}
            </button>
          </div>
        </form>
      ) : (
        <div className="page">
          <section className="panel" aria-labelledby="publish-flow-title">
            <h2 id="publish-flow-title">Validated publish session</h2>
            <dl className="kv">
              <dt>Session</dt>
              <dd>
                <code>{sessionResponse.session.id || "(none)"}</code>
              </dd>
              <dt>State</dt>
              <dd>{pushedSession?.state ?? sessionResponse.session.state}</dd>
              <dt>Spec digest</dt>
              <dd>
                <code>{sessionResponse.session.specDigest ?? descriptorDigest ?? "—"}</code>
              </dd>
              <dt>Manifest digest</dt>
              <dd>
                {pushedSession?.manifestDigest || sessionResponse.session.manifestDigest ? (
                  <code>{pushedSession?.manifestDigest ?? sessionResponse.session.manifestDigest}</code>
                ) : (
                  "—"
                )}
              </dd>
              <dt>Push plan</dt>
              <dd>
                {pushPlan ? (
                  <>
                    <code>{pushPlan.repo}</code> tag <code>{pushPlan.versionTag}</code>
                  </>
                ) : (
                  "none (no browser push needed or plan unavailable)"
                )}
              </dd>
            </dl>
            <div className="inline-actions">
              <button type="button" onClick={() => resetFlow()} disabled={busy !== null}>
                Restart publish
              </button>
            </div>
          </section>

          <section className="panel" aria-labelledby="referral-report-title">
            <h2 id="referral-report-title">Referral report</h2>
            <DataTable
              caption="Referral report"
              columns={referralColumns}
              rows={referralRows}
              empty="No referrals reported for this publish session."
            />
          </section>

          <section className="panel" aria-labelledby="verification-title">
            <h2 id="verification-title">Verification summary</h2>
            {sessionResponse.report ? (
              <pre className="code-block">{JSON.stringify(sessionResponse.report, null, 2)}</pre>
            ) : (
              <p className="muted">No verification report was returned by Core.</p>
            )}
          </section>

          {!pushResult ? (
            <section className="panel" aria-labelledby="push-title">
              <h2 id="push-title">Push bundle</h2>
              {pushPlan ? (
                <>
                  <p className="muted">
                    Pushing uploads the descriptor config blob and {layers.filter((l) => l.contentBase64).length} populated
                    layer(s) through the BFF to <code>{pushPlan.repo}</code>. Large uploads report byte progress and can be
                    aborted.
                  </p>
                  {localErrors.length > 0 ? (
                    <div role="alert" className="banner banner-problem">
                      <ul>
                        {localErrors.map((err) => (
                          <li key={err}>{err}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {problem ? <ProblemBanner problem={problem} /> : null}
                  {aborted ? (
                    <p className="banner banner-degraded" role="status">
                      Upload aborted. The validated session remains usable for another push attempt.
                    </p>
                  ) : null}
                  {progress ? (
                    <div className="progress-block">
                      <progress
                        aria-label="Upload progress"
                        max={progress.total || 1}
                        value={Math.min(progress.loaded, progress.total || progress.loaded || 1)}
                      />
                      <span>
                        {progress.loaded} / {progress.total} bytes
                      </span>
                    </div>
                  ) : null}
                  <div className="inline-actions">
                    {busy === "pushing" ? (
                      <button type="button" onClick={abortPush}>
                        Abort upload
                      </button>
                    ) : (
                      <button type="button" onClick={() => void continuePush()} disabled={busy !== null}>
                        Push artifact
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <p className="muted">
                  No push plan was returned for this session; either Core already holds the artifact or browser upload is
                  unavailable. {sessionResponse.artifact?.digest ? `Artifact digest: ${sessionResponse.artifact.digest}.` : ""}
                </p>
              )}
              {!pushPlan && problem ? <ProblemBanner problem={problem} /> : null}
            </section>
          ) : (
            <section className="panel" aria-labelledby="publish-result-title">
              <h2 id="publish-result-title">{resultHeading}</h2>
              {busy === "pushing" ? (
                <p role="status" className="muted">
                  Reporting manifest and waiting for session validation…
                </p>
              ) : null}
              {busy === "committing" ? (
                <p role="status" className="muted">
                  Committing publish…
                </p>
              ) : null}
              {commitResult?.policyPending ? (
                <p role="status" className="banner banner-degraded">
                  Policy pre-check is pending (policyPending=true). The artifact is committed; a policy decision will follow.
                </p>
              ) : null}
              <dl className="kv">
                <dt>{commitResult ? "Committed digest" : "Manifest digest"}</dt>
                <dd className="digest-full">
                  <DigestChip digest={committedDigest ?? pushResult.manifestDigest} />
                </dd>
                {commitResult?.releaseDigest ? (
                  <>
                    <dt>Release digest</dt>
                    <dd className="digest-full">
                      <DigestChip digest={commitResult.releaseDigest} />
                    </dd>
                  </>
                ) : null}
                <dt>Config digest</dt>
                <dd>
                  <code>{pushResult.configDigest}</code>
                </dd>
                <dt>Version tag</dt>
                <dd>
                  <code>
                    {pushResult.repo}:{pushResult.versionTag}
                  </code>
                </dd>
                <dt>Channels</dt>
                <dd>
                  {(pushPlan?.channels ?? channels).length > 0 ? (
                    (pushPlan?.channels ?? channels).map((c) => (
                      <span className="tag" key={c}>
                        {c}
                      </span>
                    ))
                  ) : (
                    "—"
                  )}
                </dd>
                <dt>Reported session state</dt>
                <dd>{pushedSession?.state ?? sessionResponse.session.state}</dd>
                {commitResult?.policyState ? (
                  <>
                    <dt>Policy state</dt>
                    <dd>{commitResult.policyState}</dd>
                  </>
                ) : null}
                {commitResult?.version ? (
                  <>
                    <dt>Published version</dt>
                    <dd>{commitResult.version}</dd>
                  </>
                ) : null}
              </dl>
              {syncProblem ? (
                <>
                  <ProblemBanner problem={syncProblem} />
                  <p className="muted">
                    If commit did not complete, the pushed manifest digest is{" "}
                    <code>{pushResult.manifestDigest}</code>.
                  </p>
                </>
              ) : null}
              {aborted && !commitResult ? (
                <p className="banner banner-degraded" role="status">
                  Publish flow aborted before commit.
                </p>
              ) : null}
              <div className="inline-actions">
                {commitResult ? <Link to={`/catalog/${type}/${encodeURIComponent(name)}`}>Open artifact</Link> : null}
                {commitFailed && !busy ? (
                  <button type="button" onClick={() => void retryCommit()}>
                    Retry commit
                  </button>
                ) : null}
                {busy === "committing" ? (
                  <button type="button" onClick={abortPush}>
                    Abort
                  </button>
                ) : null}
                <button type="button" onClick={() => resetFlow()} disabled={busy !== null}>
                  Publish another
                </button>
              </div>
            </section>
          )}
        </div>
      )}
    </section>
  );
}
