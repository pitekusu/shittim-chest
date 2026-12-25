import costsResponseValidator from "../generated/costs-response-validator.mjs";
import { requestGetWithRetry } from "./retryableGet";
import type { CostPeriod, CostsResponse } from "./types";

// The schema fixes JPY amounts to six decimals. Sum before rounding for display.
export function jpyMicros(amount: string): bigint {
  return BigInt(amount.replace(".", ""));
}

function isCostsResponse(value: unknown): value is CostsResponse {
  if (!costsResponseValidator(value)) return false;
  const costs = value as CostsResponse;
  const breakdownTotal = Object.values(costs.breakdown).reduce(
    (sum, amount) => sum + jpyMicros(amount),
    0n,
  );
  if (breakdownTotal !== jpyMicros(costs.total)) return false;
  if (!costs.openaiBreakdown) return true;
  const seen = new Set<string>();
  let total = 0n;
  for (const line of costs.openaiBreakdown) {
    const key = line.model + ":" + line.tokenType;
    if (seen.has(key) || (line.tokenType === "legacy" && line.model !== "other")) return false;
    seen.add(key);
    total += jpyMicros(line.amount);
  }
  return (
    total ===
    jpyMicros(costs.breakdown.openai) + jpyMicros(costs.openaiSubscriptionCredit ?? "0.000000")
  );
}

export async function getCosts(period: CostPeriod, signal?: AbortSignal): Promise<CostsResponse> {
  const query = new URLSearchParams({ period, contract: "aws-breakdown-v1" });
  return requestGetWithRetry(`/api/v1/insights/costs?${query.toString()}`, isCostsResponse, signal);
}
