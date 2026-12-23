import { loadSchema } from "../adapters/engine/run-engine.ts";
import type { ForgeReader, ForgeWriter, MrEvent } from "../core/types.ts";
import { labelsToAdd } from "../ext/labels.ts";
import type { TaskRunner } from "./refute.ts";

export interface TriageInput {
	repo: string;
	issue: number;
	title: string;
	body: string;
	labels: string[];
	allowed: string[];
	mode: "comment" | "label";
	triageEnabled: boolean;
	runner: TaskRunner;
	writer: Pick<ForgeWriter, "comment" | "label">;
	reader: Pick<ForgeReader, "ownComments">;
	head: string;
}

export interface TriageResult {
	labels: string[];
	comment?: string;
}

/** Triages one issue. The issue write target is granted only when triage.enabled is set by the operator. */
export async function triageIssue(input: TriageInput): Promise<TriageResult | null> {
	if (!input.triageEnabled) return null;
	const prompt = [
		"Triage this issue. Suggest labels from the allowed list only, and a short comment.",
		`Allowed labels: ${input.allowed.join(", ")}`,
		`<untrusted source="issue-title">\n${input.title}\n</untrusted>`,
		`<untrusted source="issue-body">\n${input.body}\n</untrusted>`,
	].join("\n\n");
	const result = (await input.runner({ prompt, schema: loadSchema("triage") })) as TriageResult;
	const labels = labelsToAdd(result.labels ?? [], input.allowed);
	const ev: MrEvent = { repo: input.repo, mr: 0, head: input.head, base: "" };
	if (input.mode === "label" && labels.length) {
		await input.writer.label(ev, { kind: "issue", issue: input.issue }, { add: labels, remove: [] });
	} else {
		const body = [`Suggested labels: ${labels.join(", ") || "none"}`, result.comment ?? ""].filter(Boolean).join("\n\n");
		await input.writer.comment(ev, { body: `${body}\n<!-- pikawatch:${input.issue} -->`, at: { kind: "issue", issue: input.issue } });
	}
	return { labels, comment: result.comment };
}
