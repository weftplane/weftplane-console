import { useState } from "react";

export function TokenReveal({
  token,
  prefix,
  label = "API token",
  onDismiss,
}: {
  token: string;
  prefix?: string;
  label?: string;
  onDismiss: () => void;
}) {
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(token);
      setCopied("copied");
    } catch {
      setCopied("failed");
    }
  }

  return (
    <div className="token-reveal" role="status" aria-label={`${label} revealed`}>
      <p>
        <strong>{label} created.</strong> This value is revealed exactly once and won't be shown again. Copy it now;
        after dismissing, only the prefix is shown.
      </p>
      {prefix ? (
        <p className="muted">
          Prefix: <code>{prefix}</code>
        </p>
      ) : null}
      <div className="token-value-row">
        <code className="token-value">{token}</code>
        <button type="button" onClick={() => void copy()}>
          Copy token
        </button>
        <button type="button" onClick={onDismiss}>
          I have saved this token
        </button>
      </div>
      {copied === "copied" ? <p className="muted">Token copied to clipboard.</p> : null}
      {copied === "failed" ? <p className="muted">Clipboard unavailable — select and copy the token manually.</p> : null}
    </div>
  );
}
