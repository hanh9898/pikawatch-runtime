import { normalizeQuote } from "../core/evidence.ts";
import type { Finding, Hooks } from "../core/types.ts";

export function fingerprintOf(f: Pick<Finding, "path" | "evidence">): string {
	return `${f.path}\0${normalizeQuote(f.evidence)}`;
}

/** Drops findings already open or already closed by a person, and duplicates inside one plan. */
export const dedupe: Hooks = {
	name: "dedupe",
	beforePublish(plan, ctx) {
		const blocked = new Set<string>();
		for (const p of ctx.published) {
			if (!p.finding) continue;
			if (p.open || p.closedBy === "human") blocked.add(fingerprintOf(p.finding));
		}
		const seen = new Set<string>();
		const post = plan.post.filter((f) => {
			const fp = fingerprintOf(f);
			if (blocked.has(fp) || seen.has(fp)) return false;
			seen.add(fp);
			return true;
		});
		return { ...plan, post };
	},
};
