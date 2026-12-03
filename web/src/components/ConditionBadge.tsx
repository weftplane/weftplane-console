import type { K8sCondition } from "../api/types.js";

const ICON: Record<K8sCondition["status"], string> = { True: "✓", False: "✗", Unknown: "?" };
const CLASS: Record<K8sCondition["status"], string> = {
  True: "cond cond-true",
  False: "cond cond-false",
  Unknown: "cond cond-unknown",
};

export function ConditionBadge({
  condition,
  generation,
}: {
  condition: K8sCondition | undefined;
  generation?: number;
}) {
  if (!condition) {
    return (
      <span className={CLASS.Unknown}>
        <span aria-hidden="true">{ICON.Unknown}</span> Unknown
      </span>
    );
  }
  const stale =
    generation !== undefined &&
    condition.observedGeneration !== undefined &&
    condition.observedGeneration < generation;
  return (
    <span className={CLASS[condition.status]}>
      <span aria-hidden="true">{ICON[condition.status]}</span> {condition.type}={condition.status}
      {stale ? <span className="cond-stale"> (stale: gen {condition.observedGeneration}/{generation})</span> : null}
    </span>
  );
}
