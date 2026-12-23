import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Job } from "../core/types.ts";

const PROMPTS = join(import.meta.dir, "..", "prompts");

function readPrompt(name: string): string {
	return readFileSync(join(PROMPTS, name), "utf8").trim();
}

export interface PromptOptions {
	language?: string;
	sections?: string[];
	instructions?: string;
	pathInstructions?: { paths: string[]; instructions: string }[];
	command?: string;
	commandInstructions?: string;
	question?: string;
	history?: string;
	diffPaths?: string[];
}

function untrusted(label: string, text: string): string {
	return `<untrusted source="${label}">\n${text}\n</untrusted>`;
}

/**
 * Builds the prompt in a fixed order: task, language, rules, instructions, review sections,
 * untrusted blocks (title, description, commits, tickets, logs, diff), then the output request.
 */
export function buildReviewPrompt(
	job: Job,
	options: PromptOptions & { title?: string; description?: string; tickets?: string } = {},
): string {
	const language = options.language ?? "en";
	const sections = options.sections ?? ["security", "tests", "effort", "ticket"];
	const parts: string[] = [readPrompt("review.md")];
	parts.push(`Write the review in this language: ${language}.`);
	if (job.rules.trim()) parts.push(`<rules>\n${job.rules.trim()}\n</rules>`);
	if (options.instructions?.trim()) parts.push(`<instructions>\n${options.instructions.trim()}\n</instructions>`);
	for (const rule of options.pathInstructions ?? []) {
		const hit = (options.diffPaths ?? []).some((p) => rule.paths.some((glob) => matchGlob(glob, p)));
		if (hit && rule.instructions.trim()) parts.push(`<path-instructions>\n${rule.instructions.trim()}\n</path-instructions>`);
	}
	for (const section of sections) {
		try {
			parts.push(`<section name="${section}">\n${readPrompt(`sections/${section}.md`)}\n</section>`);
		} catch {
			// unknown section names are skipped
		}
	}
	if (options.title !== undefined) parts.push(untrusted("title", options.title));
	if (options.description !== undefined && options.description.trim()) parts.push(untrusted("description", options.description));
	if (job.commits.length) parts.push(untrusted("commits", job.commits.map((c) => `${c.sha} ${c.message}`).join("\n")));
	if (options.tickets?.trim()) parts.push(untrusted("tickets", options.tickets));
	if (job.verify?.length)
		parts.push(untrusted("verify", job.verify.map((v) => `$ ${v.name} (exit ${v.exitCode})\n${v.output}`).join("\n\n")));
	if (job.ciLog?.trim()) parts.push(untrusted("ci-log", job.ciLog));
	if (job.ciArtifacts && Object.keys(job.ciArtifacts).length) {
		parts.push(
			untrusted(
				"ci-artifacts",
				Object.entries(job.ciArtifacts)
					.map(([k, v]) => `${k}:\n${v}`)
					.join("\n\n"),
			),
		);
	}
	parts.push(untrusted("diff", job.diff));
	parts.push(readPrompt("output-review.md"));
	return parts.join("\n\n");
}

export function buildCommandPrompt(job: Job, options: PromptOptions & { command: string }): string {
	const parts: string[] = [readPrompt("command.md")];
	parts.push(`Command: ${options.command}`);
	if (options.question) parts.push(`Question:\n${options.question}`);
	if (options.history?.trim()) parts.push(untrusted("history", options.history));
	if (job.rules.trim()) parts.push(`<rules>\n${job.rules.trim()}\n</rules>`);
	if (options.commandInstructions?.trim()) parts.push(`<instructions>\n${options.commandInstructions.trim()}\n</instructions>`);
	parts.push(untrusted("diff", job.diff));
	parts.push(readPrompt("output-answer.md"));
	return parts.join("\n\n");
}

function matchGlob(glob: string, path: string): boolean {
	const re = new RegExp(
		`^${glob
			.replace(/[.+^${}()|[\]\\]/g, "\\$&")
			.replace(/\*\*/g, ".*")
			.replace(/\*/g, "[^/]*")
			.replace(/\?/g, ".")}$`,
	);
	return re.test(path);
}
