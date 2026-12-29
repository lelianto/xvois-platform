import type { ResultCounts, ResultSource } from "@xvois/onboarding";
import { platformIfReady } from "./platform";

/** Counts for the owner of a published site. A seller from files has no account that could read it, so it has no `siteId`. */
export type CountResult = (siteId: string, source: ResultSource, kinds: ReadonlyArray<keyof ResultCounts>) => Promise<void>;

export const countResult: CountResult = async (siteId, source, kinds) => platformIfReady()?.siteTools.results.add(siteId, source, kinds);
