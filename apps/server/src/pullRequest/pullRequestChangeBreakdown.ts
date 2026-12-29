import type { PullRequestChangeBreakdown } from "@lecturn/contracts";
import { summarizeChangedFiles } from "@lecturn/shared/changedFileKind";
import type { ProviderFileStats } from "@lecturn/source-control-core/server/PullRequestProvider";

export function toChangeBreakdown(stats: ProviderFileStats): PullRequestChangeBreakdown {
  if (stats.truncated) return null;
  return summarizeChangedFiles(stats.files);
}
