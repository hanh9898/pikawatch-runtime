import { runGit } from "../adapters/forge/git.ts";
import { parseDiff } from "../core/diff.ts";

export interface OpenMrDiff {
	ev: { repo: string; mr: number; head: string; base: string };
	diff: string;
}

export interface HunkSpan {
	path: string;
	start: number;
	end: number;
}

export function hunkSpans(diff: string): HunkSpan[] {
	const spans: HunkSpan[] = [];
	for (const file of parseDiff(diff)) {
		for (const hunk of file.hunks) {
			spans.push({ path: file.path, start: hunk.newStart, end: hunk.newStart + hunk.newLines });
		}
	}
	return spans;
}

/** Pairs of open merge requests that touch the same file with hunks within `distance` lines. */
export function conflictingPairs(mrs: OpenMrDiff[], distance: number): [number, number][] {
	const pairs: [number, number][] = [];
	for (let i = 0; i < mrs.length; i++) {
		for (let j = i + 1; j < mrs.length; j++) {
			if (mrs[i].ev.mr === mrs[j].ev.mr) continue;
			const a = hunkSpans(mrs[i].diff);
			const b = hunkSpans(mrs[j].diff);
			const close = a.some((left) =>
				b.some((right) => left.path === right.path && left.start - distance <= right.end && right.start - distance <= left.end),
			);
			if (close) pairs.push([i, j]);
		}
	}
	return pairs;
}

/** Runs a trial merge with `git merge-tree --write-tree` and reports whether it conflicts. */
export async function trialMerge(cwd: string, headA: string, headB: string): Promise<{ clean: boolean; output: string }> {
	const r = await runGit(["merge-tree", "--write-tree", headA, headB], { cwd });
	return { clean: r.code === 0, output: r.stdout + r.stderr };
}
