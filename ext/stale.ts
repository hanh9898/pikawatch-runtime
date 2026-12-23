import { normalizeDiffText, normalizeQuote } from "../core/evidence.ts";
import type { Hooks } from "../core/types.ts";

/**
 * Resolves bot comments that no longer apply.
 * `rerun`: the quote is gone from the diff. `lineChanged`: the line changed since the last reviewed head.
 */
export const stale: Hooks = {
	name: "stale",
	beforePublish(plan, ctx) {
		const mode = (ctx.resources.staleMode as string | undefined) ?? "rerun";
		const changed = new Set((ctx.resources.changedLines as string[] | undefined) ?? []);
		const normalizedDiff = normalizeDiffText(ctx.diff);
		const extra: string[] = [];
		for (const p of ctx.published) {
			if (!p.open || p.kind !== "finding" || !p.finding) continue;
			const quote = normalizeQuote(p.finding.evidence);
			const gone = mode !== "lineChanged" && !normalizedDiff.includes(quote);
			const lineKey = `${p.finding.path}:${p.finding.range.start}`;
			const lineMoved = mode !== "rerun" && changed.has(lineKey);
			if (gone || lineMoved) extra.push(p.key);
		}
		return { ...plan, resolve: [...new Set([...plan.resolve, ...extra])] };
	},
};
