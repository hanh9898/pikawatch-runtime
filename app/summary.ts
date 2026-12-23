import type { Finding, Published } from "../core/types.ts";

export const SUMMARY_KEY = "summary";
export const FAILURE_KEY = "failure";

export interface SummaryInput {
	newFindings: Finding[];
	openComments: Published[];
	fixedKeys: string[];
	returnedFindings: Finding[];
	unreviewedFiles: string[];
	riskFlags: string[];
	notes: { section: string; text: string }[];
}

/** Renders the run summary. Returns null for a clean diff with nothing to say. */
export function renderSummary(input: SummaryInput, options: { sinceLast?: boolean } = {}): string | null {
	const hasContent =
		input.newFindings.length > 0 ||
		input.openComments.length > 0 ||
		input.fixedKeys.length > 0 ||
		input.returnedFindings.length > 0 ||
		input.unreviewedFiles.length > 0;
	if (!hasContent) return null;
	const lines: string[] = ["### pikawatch summary"];
	if (options.sinceLast !== false) {
		lines.push(
			`New: ${input.newFindings.length} · Still open: ${input.openComments.length} · Fixed: ${input.fixedKeys.length} · Returned: ${input.returnedFindings.length}`,
		);
	}
	if (input.unreviewedFiles.length) lines.push(`Not reviewed yet: ${input.unreviewedFiles.join(", ")}`);
	if (input.riskFlags.length) lines.push(`Risk flags: ${input.riskFlags.join("; ")}`);
	for (const note of input.notes) lines.push(`- **${note.section}**: ${note.text}`);
	return lines.join("\n");
}

export function renderFailure(reason: string, detail?: string): string {
	return `### pikawatch run failed\nReason: ${reason}${detail ? `\n${detail}` : ""}`;
}
