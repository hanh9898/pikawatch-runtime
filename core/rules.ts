import type { ForgeReader, MrEvent } from "./types.ts";

export interface RuleOptions {
	packs?: { source: string; text: string }[];
	org?: string | null;
	rulesPath?: string;
}

/** Directory ancestors of a path, shallowest first, excluding the root itself. */
function directoriesOf(path: string): string[] {
	const parts = path.split("/");
	parts.pop();
	const out: string[] = [];
	let current = "";
	for (const part of parts) {
		current = current ? `${current}/${part}` : part;
		out.push(current);
	}
	return out;
}

/**
 * Merges rules from the default branch: shared packs, organization rules, the root rules
 * file, then rules files in each file's directories from shallow to deep.
 * Later parts override earlier parts.
 */
export async function loadRules(
	reader: Pick<ForgeReader, "defaultBranchFile">,
	ev: MrEvent,
	paths: string[],
	options: RuleOptions = {},
): Promise<string> {
	const rulesPath = options.rulesPath ?? "AGENTS.md";
	const parts: { source: string; text: string }[] = [];
	for (const pack of options.packs ?? []) {
		if (pack.text.trim()) parts.push({ source: pack.source, text: pack.text });
	}
	if (options.org?.trim()) parts.push({ source: "org AGENTS.md", text: options.org });
	const root = await reader.defaultBranchFile(ev.repo, rulesPath);
	if (root?.trim()) parts.push({ source: rulesPath, text: root });

	const dirs = new Set<string>();
	for (const path of paths) {
		for (const dir of directoriesOf(path)) dirs.add(dir);
	}
	const ordered = [...dirs].sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
	for (const dir of ordered) {
		const source = `${dir}/${rulesPath}`;
		const text = await reader.defaultBranchFile(ev.repo, source);
		if (text?.trim()) parts.push({ source, text });
	}

	if (parts.length === 0) return "";
	const header = "Later parts override earlier parts.";
	return [header, ...parts.map((p) => `## ${p.source}\n\n${p.text.trim()}`)].join("\n\n");
}
