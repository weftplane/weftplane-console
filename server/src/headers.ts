// CSP for the console SPA. connect-src gains configured Core origins for
// future browser-direct calls; the deployed path is same-origin through the BFF.
export function contentSecurityPolicy(coreOrigins: string[]): string {
  const extra = coreOrigins
    .flatMap((o) => o.split(","))
    .map((s) => s.trim())
    .filter(Boolean)
    .flatMap((o) => [`https://${o}`, `wss://${o}`]);
  const connect = ["'self'", ...extra].join(" ");
  const directives = [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src ${connect}`,
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "require-trusted-types-for 'script'",
    "upgrade-insecure-requests",
    "report-uri /csp-report",
  ];
  return directives.join("; ");
}

export function securityHeaders(coreOrigins: string[], reportOnly: boolean): Record<string, string> {
  const policy = contentSecurityPolicy(coreOrigins);
  return {
    ...(reportOnly
      ? { "content-security-policy-report-only": policy }
      : { "content-security-policy": policy }),
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-frame-options": "DENY",
    "cross-origin-opener-policy": "same-origin",
  };
}

export const CSRF_HEADER = "x-weftplane-console";
