import type { Finding, Hooks } from "../core/types.ts";

export interface LabelChange {
	add: string[];
	remove: string[];
}

/** Labels the extension may add: only those in the operator allowlist, never more than allowed. */
export function labelsToAdd(suggested: string[], allowed: string[]): string[] {
	return [...new Set(suggested)].filter((label) => allowed.includes(label));
}

/** Labels the bot may remove: only ones the bot itself added, per forge history. */
export function labelsToRemove(current: string[], botAdded: string[]): string[] {
	return current.filter((label) => botAdded.includes(label));
}

/** Labels extension: suggests labels from the allowed list; the shell applies them through the label verb. */
export function labelsHook(allowed: string[]): Hooks {
	return {
		name: "labels",
		afterEngine(findings, ctx) {
			const kinds = (ctx.resources.labelKinds as string[] | undefined) ?? ["effort", "security", "custom"];
			const suggested = findings.flatMap((f) => {
				const family = f.ext?.section as string | undefined;
				const label = f.ext?.rule as string | undefined;
				return family && label && kinds.includes(family) ? [label] : [];
			});
			labelsToAdd(suggested, allowed);
			return findings;
		},
	};
}

export function findingsForLabels(findings: Finding[]): string[] {
	return findings.map((f) => String(f.ext?.rule ?? "")).filter(Boolean);
}
