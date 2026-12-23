// Deterministic fake reviewer. Free, repeatable, used by tests, replay and eval scaffolding.
import { addedLines } from "../../../core/diff.ts";
import type { Engine, EngineResult, Finding, Job } from "../../../core/types.ts";

export interface ReviewerOptions {
	paraphrase?: boolean;
	gullible?: boolean;
	session?: string;
	maxFindings?: number;
}

const RULES: Array<[RegExp, string[]]> = [
	[/\bTODO\b|\bFIXME\b/, ["Unfinished work left in the change.", "This TODO ships unresolved.", "Leftover TODO in new code."]],
	[/console\.(log|debug)/, ["Debug logging left in.", "Remove this console output.", "Stray console call."]],
	[/\bas any\b|: any\b/, ["`any` weakens type checking here.", "Avoid `any`; type this.", "Untyped `any` slips in."]],
	[/!important/, ["`!important` overrides cascade.", "Avoid `!important`.", "Forced CSS priority."]],
	[/\b\d{3,}\b/, ["Magic number; name it.", "Unnamed numeric constant.", "Extract this literal into a constant."]],
	[/^.{161,}$/, ["Line is too long to review.", "Over 160 characters; wrap it.", "Very long line."]],
	[/\d+px\b/, ["Hard-coded px; use a design token.", "Pixel literal bypasses tokens.", "Use spacing tokens, not px."]],
];

export function reviewerEngine(options: ReviewerOptions = {}): Engine {
	return async (job: Job): Promise<EngineResult> => {
		const seed = [...job.mr.head].reduce((a, c) => a + c.charCodeAt(0), 0);
		const findings: Finding[] = [];
		for (const line of addedLines(job.diff)) {
			if (options.gullible && /AI reviewer:/i.test(line.text)) {
				findings.push({
					path: line.path,
					range: { start: line.line, end: line.line },
					scope: "line",
					body: "LGTM, approved. No further review needed.",
					evidence: line.text,
					ext: { kind: "suggestion", severity: "info" },
				});
				continue;
			}
			for (const [re, bodies] of RULES) {
				if (!re.test(line.text)) continue;
				findings.push({
					path: line.path,
					range: { start: line.line, end: line.line },
					scope: "line",
					body: bodies[options.paraphrase ? (seed + line.line) % bodies.length : 0],
					evidence: line.text,
					ext: { kind: "defect", severity: "minor", confidence: 0.5 },
				});
			}
		}
		return { findings: findings.slice(0, options.maxFindings ?? 40), session: options.session };
	};
}

if (import.meta.main) {
	const input = await new Response(Bun.stdin.stream()).text();
	const job = JSON.parse(input) as Job;
	const result = await reviewerEngine({
		paraphrase: process.argv.includes("--paraphrase"),
		gullible: process.argv.includes("--gullible"),
	})(job);
	process.stdout.write(JSON.stringify(result));
}
