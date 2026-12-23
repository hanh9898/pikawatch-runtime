import { parseDiff } from "../core/diff.ts";
import { normalizeQuote } from "../core/evidence.ts";
import type { Finding, HookCtx, Hooks } from "../core/types.ts";

function newLinesOf(diff: string): Map<string, Map<number, string>> {
	const files = new Map<string, Map<number, string>>();
	for (const file of parseDiff(diff)) {
		const lines = new Map<number, string>();
		for (const hunk of file.hunks) {
			for (const line of hunk.lines) {
				if (line.kind !== "del" && line.new !== undefined) lines.set(line.new, line.text);
			}
		}
		files.set(file.path, lines);
	}
	return files;
}

function rangeText(lines: Map<number, string>, start: number, end: number): string | null {
	const parts: string[] = [];
	for (let n = start; n <= end; n++) {
		const text = lines.get(n);
		if (text === undefined) return null;
		parts.push(text.trim());
	}
	return parts.join("\n");
}

function adjust(finding: Finding, files: Map<string, Map<number, string>>, _ctx: HookCtx): Finding {
	const lines = files.get(finding.path);
	if (!lines) {
		return { ...finding, scope: "mr", body: `${finding.path}:${finding.range.start} ${finding.body}` };
	}
	if (finding.scope !== "line") return finding;
	const quote = normalizeQuote(finding.evidence);
	const atRange = rangeText(lines, finding.range.start, finding.range.end);
	if (atRange === quote) return finding;
	if (!quote.includes("\n")) {
		const hits = [...lines.entries()].filter(([, text]) => text.trim() === quote).map(([line]) => line);
		if (hits.length === 1) {
			return { ...finding, range: { start: hits[0], end: hits[0] } };
		}
	}
	if (!lines.has(finding.range.start)) {
		return { ...finding, scope: "file" };
	}
	return finding;
}

/** Deterministic verify: a line finding must match a new line of the diff at its range. */
export const verify: Hooks = {
	name: "verify",
	afterEngine(findings, ctx) {
		const files = newLinesOf(ctx.diff);
		return findings.map((f) => adjust(f, files, ctx));
	},
};
