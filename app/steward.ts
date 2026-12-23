import { globMatch, parseDiff } from "../core/diff.ts";
import type { MrEvent } from "../core/types.ts";

export type StewardScope = "own" | "assigned" | "all";
export type StewardTask = "fix" | "changelog" | "docs" | "rules" | "docsSync";

export interface StewardConfig {
	scope: StewardScope;
	tasks: StewardTask[];
	sensitivePaths: string[];
	docsSyncApi: string[];
	docsSyncDocs: string[];
}

export interface StewardGate {
	authorCanPush: boolean;
	login: string;
	mrAuthor: string;
	assignees: string[];
	features: { stewardDocs: boolean; stewardRules: boolean };
}

/** Steward runs only when the scope matches and the author can push (never on forks). */
export function stewardAllowed(config: StewardConfig, gate: StewardGate): boolean {
	if (!gate.authorCanPush) return false;
	if (config.scope === "own") return gate.mrAuthor === gate.login;
	if (config.scope === "assigned") return gate.assignees.includes(gate.login);
	return true;
}

/** True when the patch changes any file outside the allowed paths. */
export function patchOutsideScope(patch: string, allowed: string[], sensitive: string[]): string[] {
	const bad: string[] = [];
	for (const file of parseDiff(patch)) {
		if (sensitive.some((glob) => globMatch(glob, file.path))) bad.push(file.path);
		if (allowed.length && !allowed.some((glob) => globMatch(glob, file.path))) bad.push(file.path);
	}
	return [...new Set(bad)];
}

export interface Suggestion {
	path: string;
	line: number;
	body: string;
}

/**
 * Turns a patch into per-line suggestions where the forge allows them.
 * Each suggestion replaces a contiguous added block; the rest stays as a plain patch comment.
 */
export function patchToSuggestions(patch: string): { suggestions: Suggestion[]; remaining: string } {
	const suggestions: Suggestion[] = [];
	const remainingParts: string[] = [];
	for (const file of parseDiff(patch)) {
		let currentStart = 0;
		let currentLines: string[] = [];
		let currentDeleted: string[] = [];
		let handled = false;
		for (const hunk of file.hunks) {
			for (const line of hunk.lines) {
				if (line.kind === "del") {
					currentDeleted.push(line.text);
					continue;
				}
				if (line.kind === "add") {
					if (!currentStart && line.new) currentStart = line.new;
					currentLines.push(line.text);
					continue;
				}
				if (currentStart && line.new) {
					if (currentDeleted.length === 0) {
						const oldLines = currentLines.length;
						const suggestion = ["```suggestion", ...currentLines, "```"].join("\n");
						suggestions.push({
							path: file.path,
							line: currentStart,
							body: `${suggestion}\n<!-- replaces ${oldLines} line(s) -->`,
						});
						handled = true;
					}
					currentStart = 0;
					currentLines = [];
					currentDeleted = [];
				}
			}
			if (currentStart && currentDeleted.length === 0 && currentLines.length) {
				const suggestion = ["```suggestion", ...currentLines, "```"].join("\n");
				suggestions.push({ path: file.path, line: currentStart, body: suggestion });
				handled = true;
				currentStart = 0;
				currentLines = [];
				currentDeleted = [];
			}
		}
		if (!handled) remainingParts.push(`diff --git a/${file.path} b/${file.path}`);
	}
	return { suggestions, remaining: remainingParts.join("\n") };
}

/** Patch touches the docsSync API globs without touching the docs globs. */
export function docsSyncNeeded(diff: string, config: StewardConfig): boolean {
	const files = parseDiff(diff).map((f) => f.path);
	const touchedApi = files.some((p) => config.docsSyncApi.some((glob) => globMatch(glob, p)));
	const touchedDocs = files.some((p) => config.docsSyncDocs.some((glob) => globMatch(glob, p)));
	return touchedApi && !touchedDocs;
}

/** Rules patch applies when a rule gathered enough negative feedback. */
export function rulesPatchTarget(ev: MrEvent): string {
	return `pikawatch/rules-${ev.mr}`;
}
