import type { Engine, Finding, Job } from "../core/types.ts";

export interface PreviewResult {
	mrs: number;
	findingsWithBase: number;
	findingsWithChange: number;
	newFindings: number;
	delta: string;
}

/** Replays recent merge requests with two rule sets and reports the difference. */
export async function previewRules(
	mrs: { ev: Job["mr"]; diff: string; commits: Job["commits"] }[],
	baseRules: string,
	newRules: string,
	engine: Engine,
): Promise<PreviewResult> {
	let baseCount = 0;
	let newCount = 0;
	let newFindings = 0;
	for (const mr of mrs) {
		const base = await engine({ mr: mr.ev, diff: mr.diff, commits: mr.commits, rules: baseRules });
		const changed = await engine({ mr: mr.ev, diff: mr.diff, commits: mr.commits, rules: newRules });
		const baseFindings = "findings" in base ? base.findings : [];
		const newFindingsList = "findings" in changed ? changed.findings : [];
		baseCount += baseFindings.length;
		newCount += newFindingsList.length;
		const baseKeys = new Set(baseFindings.map(fingerprint));
		newFindings += newFindingsList.filter((f) => !baseKeys.has(fingerprint(f))).length;
	}
	return {
		mrs: mrs.length,
		findingsWithBase: baseCount,
		findingsWithChange: newCount,
		newFindings,
		delta: `base=${baseCount} change=${newCount} new=${newFindings}`,
	};
}

function fingerprint(f: Finding): string {
	return `${f.path}\0${f.range.start}\0${f.body}`;
}
