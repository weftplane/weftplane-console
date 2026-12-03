import type { Problem } from "../api/client.js";

export function ProblemBanner({ problem }: { problem: Problem }) {
  return (
    <div role="alert" className="banner banner-problem">
      <span aria-hidden="true" className="banner-icon">
        ⛔
      </span>
      <div>
        <strong>{problem.title}</strong>
        <div className="banner-meta">
          {problem.detail ? <div>{problem.detail}</div> : null}
          {problem.ruleIds && problem.ruleIds.length > 0 ? (
            <div>
              ruleIds: <code>{problem.ruleIds.join(", ")}</code>
            </div>
          ) : null}
          {problem.requestId ? (
            <div>
              requestId: <code>{problem.requestId}</code>
            </div>
          ) : null}
          <div>
            <code>{problem.type}</code> ({problem.status})
          </div>
        </div>
      </div>
    </div>
  );
}
