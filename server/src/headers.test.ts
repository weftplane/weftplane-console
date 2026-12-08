import { afterEach, describe, expect, it, vi } from "vitest";
import { contentSecurityPolicy, upgradeInsecureRequestsEnabled } from "./headers.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("CSP upgrade-insecure-requests gate", () => {
  it("defaults on when the env is unset", () => {
    expect(upgradeInsecureRequestsEnabled({})).toBe(true);
    expect(contentSecurityPolicy(["core.test"])).toContain("upgrade-insecure-requests");
  });

  it("stays on for values outside the off set", () => {
    expect(upgradeInsecureRequestsEnabled({ WFP_CSP_UPGRADE_INSECURE_REQUESTS: "1" })).toBe(true);
    expect(upgradeInsecureRequestsEnabled({ WFP_CSP_UPGRADE_INSECURE_REQUESTS: "yes" })).toBe(true);
  });

  it("omits the directive for 0/false so plain-HTTP deployments work", () => {
    expect(upgradeInsecureRequestsEnabled({ WFP_CSP_UPGRADE_INSECURE_REQUESTS: "0" })).toBe(false);
    expect(upgradeInsecureRequestsEnabled({ WFP_CSP_UPGRADE_INSECURE_REQUESTS: "false" })).toBe(false);
    vi.stubEnv("WFP_CSP_UPGRADE_INSECURE_REQUESTS", "0");
    const csp = contentSecurityPolicy(["core.test"]);
    expect(csp).not.toContain("upgrade-insecure-requests");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'self' https://core.test wss://core.test");
    expect(csp).toContain("report-uri /csp-report");
  });
});
