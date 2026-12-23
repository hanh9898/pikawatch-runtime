import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Finding } from "../core/types.ts";

export type ReproduceStatus = "reproduced" | "pre-existing" | "not-reproduced" | "skipped";

export interface ReproduceOutcome {
	finding: Finding;
	status: ReproduceStatus;
	output?: string;
}

/** Runs the test an engine attached to a finding in the verify worktree. */
export async function reproduceFinding(
	finding: Finding,
	command: string,
	worktree: string,
	log: (line: string) => void,
): Promise<ReproduceOutcome> {
	const test = finding.ext?.test;
	if (typeof test !== "string" || !test.trim()) return { finding, status: "skipped" };
	const file = join(worktree, ".pikawatch-reproduce-test");
	writeFileSync(file, test);
	const proc = Bun.spawn(["sh", "-c", command], {
		cwd: worktree,
		env: { PATH: "/usr/bin:/bin:/usr/local/bin", HOME: worktree, TMPDIR: "/tmp", PIKAWATCH_TEST: file },
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
	const code = await proc.exited;
	log(`reproduce ${finding.path}: exit ${code}`);
	return { finding, status: code !== 0 ? "reproduced" : "not-reproduced", output: `${stdout}${stderr}` };
}

/** Decides which findings stay under review.reproduce: off | label | require. */
export function applyReproduce(findings: Finding[], outcomes: ReproduceOutcome[], mode: "off" | "label" | "require"): Finding[] {
	if (mode === "off") return findings;
	const byKey = new Map(outcomes.map((o) => [`${o.finding.path}:${o.finding.range.start}`, o]));
	const kept: Finding[] = [];
	for (const finding of findings) {
		const outcome = byKey.get(`${finding.path}:${finding.range.start}`);
		const kind = finding.ext?.kind;
		if (mode === "require" && kind === "defect" && outcome?.status !== "reproduced" && outcome?.status !== "pre-existing") {
			continue;
		}
		if (outcome?.status === "reproduced") {
			kept.push({ ...finding, body: `${finding.body}\n\nReproduced by the attached test.` });
		} else if (outcome?.status === "pre-existing") {
			kept.push({ ...finding, body: `${finding.body}\n\nThis defect exists before the change.` });
		} else {
			kept.push(finding);
		}
	}
	return kept;
}
