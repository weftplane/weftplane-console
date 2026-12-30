export const CEL_ENVIRONMENT = "gate.weftplane.io/v1";

export interface BuiltinSnippet {
  name: string;
  signature: string;
  returns: string;
  description: string;
  example: string;
}

// Built-ins actually registered by Gate's gate.weftplane.io/v1 CEL environment.
export const BUILTIN_SNIPPETS: BuiltinSnippet[] = [
  {
    name: "wp.digestPinned",
    signature: "wp.digestPinned()",
    returns: "bool",
    description: "Spec digest is present, sha256-formatted, and equal to the annotations.weftplane.io/digest pin.",
    example: "wp.digestPinned()",
  },
  {
    name: "wp.publishCommitted",
    signature: "wp.publishCommitted()",
    returns: "bool",
    description: "Artifact publish state is committed.",
    example: "wp.publishCommitted()",
  },
  {
    name: "wp.deployVisible",
    signature: "wp.deployVisible()",
    returns: "bool",
    description: "Caller workspace may deploy the artifact (own, share-grant, or verified/featured).",
    example: "wp.deployVisible()",
  },
  {
    name: "wp.signatureVerified",
    signature: "wp.signatureVerified()",
    returns: "bool",
    description: "Gate's own cosign verification passed; unavailable verification is unevaluated (fail-closed).",
    example: "wp.signatureVerified()",
  },
  {
    name: "wp.sbomPresent",
    signature: "wp.sbomPresent()",
    returns: "bool",
    description: "Artifact has a recorded SBOM digest.",
    example: "wp.sbomPresent()",
  },
  {
    name: "wp.scanFresh",
    signature: "wp.scanFresh(maxAge)",
    returns: "bool",
    description: "Scan age is within a Go duration (e.g. \"168h\"); unscanned or invalid timestamps are unevaluated.",
    example: "wp.scanFresh('168h')",
  },
  {
    name: "wp.vulnsBelow",
    signature: "wp.vulnsBelow(severity, max)",
    returns: "bool",
    description: "Scan count for severity (critical|high only) is at most max; other severities are unevaluated.",
    example: "wp.vulnsBelow('critical', 0)",
  },
  {
    name: "wp.quotaWithin",
    signature: "wp.quotaWithin(kind)",
    returns: "bool",
    description: "Named quota snapshot matches the request kind, is fresh (<= 60 s stale), and used < max.",
    example: "wp.quotaWithin('releases')",
  },
];

// Documented future built-ins: not registered in Gate's current CEL environment,
// so packs containing them fail to compile. Shown for planning only.
export const PLANNED_SNIPPETS: BuiltinSnippet[] = [
  {
    name: "wp.slsaAtLeast",
    signature: "wp.slsaAtLeast(level)",
    returns: "bool",
    description: "Planned — provenance verified against the trusted-builder allowlist at or above the minimum SLSA level.",
    example: "wp.slsaAtLeast(2)",
  },
  {
    name: "wp.referralsPinned",
    signature: "wp.referralsPinned()",
    returns: "bool",
    description: "Planned — every internal referral's resolvedDigest matches the referenced bundle or definition digest.",
    example: "wp.referralsPinned()",
  },
  {
    name: "wp.imageAllowlisted",
    signature: "wp.imageAllowlisted(prefixes)",
    returns: "bool",
    description: "Planned — MCP source image repository matches an allowlist prefix and is digest-pinned.",
    example: "wp.imageAllowlisted(['ghcr.io/weftplane/'])",
  },
  {
    name: "wp.declaredBudgetWithin",
    signature: "wp.declaredBudgetWithin(maxTokens)",
    returns: "bool",
    description: "Planned — declared token budget is at or below the cap; workspace default applies when absent.",
    example: "wp.declaredBudgetWithin(100000)",
  },
  {
    name: "wp.channel",
    signature: "wp.channel()",
    returns: "string",
    description: "Planned — value of the agents.weftplane.io/channel lineage annotation (informational; never re-resolved).",
    example: "wp.channel() == 'stable'",
  },
  {
    name: "wp.inWorkspaces",
    signature: "wp.inWorkspaces(list)",
    returns: "bool",
    description: "Planned — scope helper: identity workspace (or target CR workspace label) is in the list.",
    example: "wp.inWorkspaces(['acme'])",
  },
  {
    name: "wp.licenseIn",
    signature: "wp.licenseIn(spdxIds)",
    returns: "bool",
    description: "Planned — artifact descriptor license is in the SPDX identifier list (publish-point rule).",
    example: "wp.licenseIn(['Apache-2.0', 'MIT'])",
  },
];

export interface BaselineRule {
  id: string;
  summary: string;
}

export const BASELINE_RULES: BaselineRule[] = [
  {
    id: "gate.baseline.digest-pinned",
    summary: "Digest pin annotation is present and equals the spec digest on artifact-bearing resources.",
  },
  {
    id: "gate.baseline.publish-committed",
    summary: "Registry publish state for the digest is committed; unknown or pending digests are denied.",
  },
  {
    id: "gate.baseline.not-tombstoned",
    summary: "The digest is not tombstoned in the Registry catalog.",
  },
  {
    id: "gate.baseline.deploy-visible",
    summary: "Caller workspace may deploy the artifact through ownership, share grant, or verified/featured curation.",
  },
  {
    id: "gate.baseline.quota-within",
    summary: "Workspace quota snapshot is within bounds and fail-closed on staleness.",
  },
  {
    id: "gate.baseline.referrals-verified",
    summary: "Internal referrals (skill, prompt, mcp) pass Gate-local cosign verification at admission.",
  },
  {
    id: "gate.baseline.identity-mapped",
    summary: "Admission identity resolves through the Core identity mapping.",
  },
  {
    id: "gate.baseline.default-deny",
    summary: "No matching allow rule for the mutating action denies by default.",
  },
];

export const PACK_SCOPE_KINDS = ["publish", "promotion", "deploy", "runtime"] as const;
export type PackScopeKind = (typeof PACK_SCOPE_KINDS)[number];

export const PACK_ACTIONS = ["allow", "deny", "require-approval"] as const;
export type PackAction = (typeof PACK_ACTIONS)[number];

export const PACK_MODES = ["hard", "audit"] as const;
export type PackMode = (typeof PACK_MODES)[number];

export interface PackRuleDraft {
  id: string;
  expression: string;
  action: PackAction;
  message: string;
}

export interface PackDraft {
  name: string;
  namespace: string;
  workspaces: string;
  kinds: PackScopeKind[];
  selector: string;
  mode: PackMode;
  rules: PackRuleDraft[];
}

export function defaultPackDraft(): PackDraft {
  return {
    name: "acme-deploy-guard",
    namespace: "wp-acme",
    workspaces: "acme",
    kinds: ["deploy"],
    selector: "{}",
    mode: "hard",
    rules: [
      {
        id: "acme.deploy.require-cosign",
        expression: "wp.signatureVerified()",
        action: "deny",
        message: "Artifact must be cosign-verified before deploy",
      },
      {
        id: "gate.sbom.required",
        expression: "wp.sbomPresent()",
        action: "deny",
        message: "SPDX 2.3 SBOM attestation required for agent/mcp deploys",
      },
      {
        id: "gate.scan.fresh-no-critical",
        expression: "wp.scanFresh('168h') && wp.vulnsBelow('critical', 0)",
        action: "deny",
        message: "Scan older than 7 days or critical CVEs present",
      },
    ],
  };
}

export function buildPackDocument(draft: PackDraft): Record<string, unknown> {
  const selector = (() => {
    try {
      const parsed: unknown = JSON.parse(draft.selector || "{}");
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  })();
  return {
    apiVersion: "agents.weftplane.io/v1alpha1",
    kind: "AgentPolicy",
    metadata: {
      name: draft.name,
      namespace: draft.namespace,
    },
    spec: {
      scope: {
        workspaces: draft.workspaces
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        kinds: draft.kinds,
        selector,
      },
      rules: draft.rules.map((rule) => {
        const out: Record<string, unknown> = {
          id: rule.id,
          type: "cel",
          cel: { expression: rule.expression },
          action: rule.action,
        };
        if (rule.message.trim()) out.message = rule.message;
        return out;
      }),
      enforcement: { mode: draft.mode },
    },
  };
}
