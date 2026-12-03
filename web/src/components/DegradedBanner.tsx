import { useSyncExternalStore } from "react";
import { signals, type DegradedState } from "../api/client.js";

function fmtRetry(at: number): string {
  const s = Math.max(0, Math.ceil((at - Date.now()) / 1000));
  return `retrying in ${s}s`;
}

export function DegradedBanner() {
  const state: DegradedState = useSyncExternalStore(
    signals.subscribe,
    () => signals.snapshot,
    () => signals.snapshot,
  );
  if (!state.message && !state.retryAt) return null;
  return (
    <div role="status" className="banner banner-degraded">
      <span aria-hidden="true" className="banner-icon">
        ⚠
      </span>
      <div>
        {state.message ? <div>{state.message}</div> : null}
        {state.retryAt ? (
          <div aria-live="polite">
            rate limited — {fmtRetry(state.retryAt)} (writes are not auto-retried)
          </div>
        ) : null}
      </div>
    </div>
  );
}
