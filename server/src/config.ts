export const DEFAULT_LINK_ISSUER = "https://core.weftplane.internal";

export interface Config {
  port: number;
  coreUrl: string;
  webDist: string;
  cookieSecure: boolean;
  devProxy: boolean;
  pickupEnabled: boolean;
  idp: {
    authorizeUrl?: string;
    tokenUrl?: string;
    clientId?: string;
    redirectUrl?: string;
  };
  cspReportOnly: boolean;
  lens: { queryUrl: string; queryToken: string } | null;
  linkIssuer?: string;
}

function intEnv(name: string, dflt: number): number {
  const v = process.env[name];
  if (!v) return dflt;
  const n = Number(v);
  return Number.isFinite(n) ? n : dflt;
}

function boolEnv(name: string, dflt: boolean): boolean {
  const v = process.env[name];
  if (v === undefined) return dflt;
  return v !== "0" && v !== "false";
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: intEnv("PORT", 8090),
    coreUrl: (env.WFP_CORE_URL ?? "http://localhost:8081").replace(/\/$/, ""),
    webDist: env.WFP_WEB_DIST ?? new URL("../../web/dist", `file://${process.cwd()}/`).pathname,
    cookieSecure: boolEnv("WFP_COOKIE_SECURE", true),
    devProxy: boolEnv("WFP_DEV_PROXY", false),
    pickupEnabled: !boolEnv("WFP_DISABLE_PICKUP", false),
    idp: {
      authorizeUrl: env.WFP_IDP_AUTHORIZE_URL,
      tokenUrl: env.WFP_IDP_TOKEN_URL,
      clientId: env.WFP_IDP_CLIENT_ID,
      redirectUrl: env.WFP_CONSOLE_URL ? `${env.WFP_CONSOLE_URL.replace(/\/$/, "")}/auth/callback` : undefined,
    },
    cspReportOnly: boolEnv("WFP_CSP_REPORT_ONLY", false),
    lens:
      env.WFP_LENS_QUERY_URL && env.WFP_LENS_QUERY_TOKEN
        ? { queryUrl: env.WFP_LENS_QUERY_URL.replace(/\/$/, ""), queryToken: env.WFP_LENS_QUERY_TOKEN }
        : null,
    linkIssuer: (env.WFP_LINK_ISSUER || env.WFP_CORE_ISSUER || "").trim() || DEFAULT_LINK_ISSUER,
  };
}
