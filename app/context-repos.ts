import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { runGit } from "../adapters/forge/git.ts";
import type { GitSource } from "../adapters/types.ts";
import { parseDiff } from "../core/diff.ts";
import type { MrEvent } from "../core/types.ts";

export interface SubmoduleChange {
	path: string;
	from: string;
	to: string;
}

/** Finds submodule pointer changes in a diff (gitlink entries). */
export function submoduleChanges(diff: string): SubmoduleChange[] {
	const out: SubmoduleChange[] = [];
	for (const file of parseDiff(diff)) {
		for (const hunk of file.hunks) {
			const from = hunk.lines.find((l) => l.kind === "del" && /^Subproject commit [0-9a-f]{7,}/.test(l.text));
			const to = hunk.lines.find((l) => l.kind === "add" && /^Subproject commit [0-9a-f]{7,}/.test(l.text));
			if (from && to) {
				out.push({
					path: file.path,
					from: from.text.replace("Subproject commit ", ""),
					to: to.text.replace("Subproject commit ", ""),
				});
			}
		}
	}
	return out;
}

/** Expands submodule pointer changes into the diff between the two commits. */
export async function expandSubmodules(diff: string, source: Pick<GitSource, "diffBetween">): Promise<string> {
	const changes = submoduleChanges(diff);
	if (changes.length === 0) return diff;
	const parts = [diff];
	for (const change of changes) {
		const inner = await source.diffBetween(change.from, change.to);
		parts.push(inner);
	}
	return parts.join("\n");
}

/** Clones allowlisted context repositories read-only into <runDir>/context/. */
export async function cloneContextRepos(repos: string[], allowed: string[], runDir: string, token?: string): Promise<string[]> {
	const out: string[] = [];
	for (const repo of repos) {
		if (!allowed.includes(repo)) continue;
		const dir = join(runDir, "context", repo.replaceAll("/", "__"));
		mkdirSync(dir, { recursive: true });
		const remote = `https://github.com/${repo}.git`;
		const r = await runGit(["clone", "--depth", "1", "--no-tags", remote, dir], { token });
		if (r.code === 0) out.push(dir);
	}
	return out;
}

export function contextDir(runDir: string, repo: string): string {
	return join(runDir, "context", repo.replaceAll("/", "__"));
}

export function eventKey(ev: MrEvent): string {
	return `${ev.repo}#${ev.mr}`;
}
