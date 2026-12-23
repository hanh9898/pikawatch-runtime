import { loadSchema } from "../adapters/engine/run-engine.ts";
import { findEvidence } from "../core/evidence.ts";
import type { Finding } from "../core/types.ts";

/** Runs one engine task with its own schema and returns the validated result. */
export type TaskRunner = (task: { prompt: string; schema: object; write?: boolean; resume?: string }) => Promise<unknown>;

interface RefuteAnswer {
	refuted?: { index: number; reason: string; evidence: string }[];
}

export interface RefuteOutcome {
	kept: Finding[];
	dropped: { finding: Finding; reason: string }[];
}

/**
 * Asks an engine to refute each finding with an exact quote. A finding is dropped only when
 * the refutation quote passes the evidence rule. Refutations with invented quotes do nothing.
 */
export async function refuteFindings(
	findings: Finding[],
	context: { diff: string; headFile: (path: string) => Promise<string | null>; runner: TaskRunner },
): Promise<RefuteOutcome> {
	if (findings.length === 0) return { kept: [], dropped: [] };
	const prompt = [
		"For each finding below, decide whether it is wrong. Refute it only with an exact quote from the diff that contradicts it.",
		JSON.stringify(findings.map((f, index) => ({ index, path: f.path, range: f.range, body: f.body, evidence: f.evidence }))),
	].join("\n\n");
	const answer = (await context.runner({ prompt, schema: loadSchema("refute") })) as RefuteAnswer;
	const dropped: { finding: Finding; reason: string }[] = [];
	const droppedIndexes = new Set<number>();
	for (const refutation of answer.refuted ?? []) {
		const finding = findings[refutation.index];
		if (!finding) continue;
		const origin = await findEvidence(
			{ ...finding, scope: "file", evidence: refutation.evidence },
			{
				diff: context.diff,
				headFile: context.headFile,
			},
		);
		if (!origin) continue;
		droppedIndexes.add(refutation.index);
		dropped.push({ finding, reason: `refuted: ${refutation.reason}` });
	}
	return { kept: findings.filter((_, index) => !droppedIndexes.has(index)), dropped };
}
