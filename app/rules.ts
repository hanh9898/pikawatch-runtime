import { loadSchema } from "../adapters/engine/run-engine.ts";
import type { LogEntry } from "./log.ts";
import type { TaskRunner } from "./refute.ts";

export interface MinedRule {
	text: string;
	quote: string;
	link?: string;
}

/** Mines rules from past review comments. A rule whose quote is not verbatim in a comment is dropped. */
export async function mineRules(entries: LogEntry[], since: string, runner: TaskRunner): Promise<MinedRule[]> {
	const comments: { body: string; url?: string }[] = [];
	for (const entry of entries) {
		if (entry.ts && entry.ts < since) continue;
		const findings = (entry.findings as { body?: string }[] | undefined) ?? [];
		for (const finding of findings) {
			if (finding.body) comments.push({ body: finding.body });
		}
	}
	if (comments.length === 0) return [];
	const prompt = [
		"Turn these past review comments into repository rules. Every rule must quote at least one comment verbatim.",
		comments.map((c, i) => `[${i}] ${c.body}`).join("\n"),
	].join("\n\n");
	const result = (await runner({ prompt, schema: loadSchema("rules") })) as { rules?: MinedRule[] };
	return (result.rules ?? []).filter((rule) => comments.some((c) => c.body.includes(rule.quote)));
}

/** Builds a patch that appends the mined rules to AGENTS.md. */
export function rulesPatch(existing: string, rules: MinedRule[]): string {
	const added = rules.map((r) => `- ${r.text}${r.link ? ` (${r.link})` : ""}`).join("\n");
	const lines = existing.split("\n");
	const body = `${lines.join("\n")}\n${added}\n`;
	const patch = [
		"diff --git a/AGENTS.md b/AGENTS.md",
		"--- a/AGENTS.md",
		"+++ b/AGENTS.md",
		`@@ -${lines.length},1 +${lines.length},${rules.length + 1} @@`,
		` ${lines.at(-1) ?? ""}`,
		...rules.map((r) => `+${r.text}${r.link ? ` (${r.link})` : ""}`),
		"",
	].join("\n");
	void body;
	return patch;
}

export const CRON_FIELDS = ["minute", "hour", "day", "month", "weekday"] as const;

/** Five-field cron in UTC. Returns true when the expression matches the minute of `date`. */
export function cronDue(expression: string, date: Date): boolean {
	const parts = expression.trim().split(/\s+/);
	if (parts.length !== 5) return false;
	const values = [date.getUTCMinutes(), date.getUTCHours(), date.getUTCDate(), date.getUTCMonth() + 1, date.getUTCDay()];
	return parts.every((part, index) => fieldMatches(part, values[index]));
}

function fieldMatches(field: string, value: number): boolean {
	for (const piece of field.split(",")) {
		if (piece === "*") return true;
		const step = /^(.*)\/(\d+)$/.exec(piece);
		if (step) {
			const base = step[1] === "*" ? 0 : Number(step[1]);
			if (value >= base && (value - base) % Number(step[2]) === 0) return true;
			continue;
		}
		const range = /^(\d+)-(\d+)$/.exec(piece);
		if (range) {
			if (value >= Number(range[1]) && value <= Number(range[2])) return true;
			continue;
		}
		if (Number(piece) === value) return true;
	}
	return false;
}
