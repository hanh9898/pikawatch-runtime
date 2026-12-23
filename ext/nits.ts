import type { Hooks } from "../core/types.ts";

/** Drops info and minor findings when posting directly to the merge request; keeps them in draft and terminal output. */
export const nits: Hooks = {
	name: "nits",
	beforePublish(plan, ctx) {
		if (ctx.resources.publishMode !== "direct") return plan;
		const post = plan.post.filter((f) => {
			const severity = f.ext?.severity;
			return severity !== "info" && severity !== "minor";
		});
		return { ...plan, post };
	},
};
