// Frozen 0.1 extension fixture: must keep loading without edits as the runtime grows.
import type { Hooks } from "../../../core/types.ts";

export const verifyV01: Hooks = {
	name: "verify",
	afterEngine(findings, ctx) {
		return findings.filter((f) => ctx.diff.includes(f.evidence));
	},
};
