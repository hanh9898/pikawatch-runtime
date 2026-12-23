import type { Hooks } from "../core/types.ts";

/** Per-run speech budget: at most cap.perHead new comments per head (default 15). */
export const cap: Hooks = {
	name: "cap",
	beforePublish(plan, ctx) {
		const max = (ctx.resources.capPerHead as number | undefined) ?? 15;
		return { ...plan, post: plan.post.slice(0, max) };
	},
};
