import { diffSectionOf } from "./diff.ts";
import type { CommandOutput, Finding } from "./types.ts";

export interface EvidenceSources {
	diff: string;
	headFile?: (path: string) => Promise<string | null>;
	verify?: CommandOutput[];
	ciLog?: string | null;
	ciArtifacts?: Record<string, string>;
}

export type EvidenceOrigin = "diff" | "head" | `verify:${string}` | `ci:${string}`;

export function normalizeQuote(text: string): string {
	return text
		.split("\n")
		.map((line) => line.trim())
		.join("\n");
}

/** Diff text with the leading `+`, `-` or space removed from every line, so multi-line quotes match. */
export function normalizeDiffText(text: string): string {
	return text
		.split("\n")
		.map((line) => line.replace(/^[+\- ]/, "").trim())
		.join("\n");
}

function contains(haystack: string, quote: string): boolean {
	return quote.length > 0 && haystack.includes(quote);
}

/** Returns where the quote was found, or null when the quote is invented. */
export async function findEvidence(f: Finding, sources: EvidenceSources): Promise<EvidenceOrigin | null> {
	const quote = normalizeQuote(f.evidence);
	if (!quote) return null;
	if (f.scope === "mr") {
		const section = diffSectionOf(sources.diff, f.path);
		if (!section) return null;
		return contains(normalizeDiffText(section), quote) ? "diff" : null;
	}
	if (contains(normalizeDiffText(sources.diff), quote)) return "diff";
	if (sources.headFile) {
		const content = await sources.headFile(f.path);
		if (content !== null && contains(normalizeQuote(content), quote)) return "head";
	}
	for (const v of sources.verify ?? []) {
		if (contains(normalizeQuote(v.output), quote)) return `verify:${v.name}`;
	}
	if (sources.ciLog && contains(normalizeQuote(sources.ciLog), quote)) return "ci:log";
	for (const [name, content] of Object.entries(sources.ciArtifacts ?? {})) {
		if (contains(normalizeQuote(content), quote)) return `ci:artifact:${name}`;
	}
	return null;
}
