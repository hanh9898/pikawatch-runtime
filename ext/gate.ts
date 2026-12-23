import { globMatch } from "../core/diff.ts";
import type { Hooks } from "../core/types.ts";

export interface GateVerdict {
	block: boolean;
	/** Indexes of findings that passed the evidence rule. */
	findings: number[];
}

/**
 * Policy gate as a hook on context `pikawatch/gate`.
 * Red on open findings in protected paths, on a red verdict backed by an evidence-passed finding,
 * or below gate.minScore. Green only when verify and CI are both green. Otherwise pending.
 */
export const gate: Hooks = {
	name: "gate",
	beforePublish(plan, ctx) {
		const protectedPaths = (ctx.resources.protectedPaths as string[] | undefined) ?? [];
		const verdict = ctx.resources.verdict as GateVerdict | undefined;
		const score = ctx.resources.score as number | undefined;
		const minScore = ctx.resources.minScore as number | undefined;
		const verifyOk = ctx.resources.verifyOk as boolean | undefined;
		const ciOk = ctx.resources.ciOk as boolean | undefined;

		const openFindings = [
			...ctx.published.filter((p) => p.open && p.finding).map((p) => p.finding as NonNullable<typeof p.finding>),
			...plan.post,
		];
		const protectedHit = openFindings.filter((f) => protectedPaths.some((glob) => globMatch(glob, f.path) || f.path.startsWith(glob)));
		const verdictRed = verdict?.block === true && verdict.findings.length > 0;
		const scoreRed = minScore !== undefined && minScore !== null && score !== undefined && score < minScore;

		if (protectedHit.length > 0) {
			return { ...plan, status: { state: "failure", text: `${protectedHit.length} finding(s) in protected paths` } };
		}
		if (verdictRed) return { ...plan, status: { state: "failure", text: "engine verdict blocks with an evidence-backed finding" } };
		if (scoreRed) return { ...plan, status: { state: "failure", text: `score ${score} is below gate.minScore ${minScore}` } };
		if (verifyOk === true && ciOk === true) {
			return { ...plan, status: { state: "success", text: "deterministic checks pass" } };
		}
		return plan;
	},
};
