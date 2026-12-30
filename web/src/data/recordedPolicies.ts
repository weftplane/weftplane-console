// RECORDED SNAPSHOT: packs copied verbatim from the live
// gate-policies ConfigMap (ns weftplane, key policies.json) on 2026-11-25.
// Gate policy APIs are mTLS sa/gateway-only and Core has no policy CRUD proxy
// (OQ-console-01), so this fixture is display data, never a source of
// enforcement truth; local pack authoring in Policies.tsx cannot persist.
export interface RecordedRule {
  id: string;
  expression: string;
  action: "allow" | "deny" | "require-approval";
  severity: "low" | "medium" | "high";
  message: string;
  approval?: {
    approvers: Array<{ type: string; id: string }>;
    approvalsRequired: number;
    expiry: string;
  };
}

export interface RecordedPack {
  name: string;
  mode: string;
  rules: RecordedRule[];
}

export const RECORDED_AT = "2026-11-25";

export const recordedPacks: RecordedPack[] = [
  {
    name: "bringup-demo",
    mode: "hard",
    rules: [
      {
        id: "bringup.demo.allow-e2e",
        expression: 'request.kind in ["AgentRelease", "AgentDefinition", "MCPArtifact"]',
        action: "allow",
        severity: "low",
        message: "bringup e2e: allow agents.weftplane.io admissions",
      },
    ],
  },
  {
    name: "s3-signing",
    mode: "hard",
    rules: [
      {
        id: "gate.signing.require-cosign",
        expression: "request.kind == 'AgentRelease' && !wp.signatureVerified()",
        action: "deny",
        severity: "high",
        message:
          "unsigned artifact deploy denied (S3 exit 2): agent deploys require passing cosign verification",
      },
    ],
  },
  {
    name: "s42-demo",
    mode: "hard",
    rules: [
      {
        id: "s42.demo.require-approval",
        expression: "request.kind == 'AgentRelease' && artifact.name == 'hello-sre'",
        action: "require-approval",
        severity: "medium",
        message:
          "S4-2 demo: AgentRelease deploys of hello-sre park until one approval (S4-2 exit-2 prereq)",
        approval: {
          approvers: [{ type: "user", id: "platform-admin" }],
          approvalsRequired: 1,
          expiry: "1h",
        },
      },
    ],
  },
];
