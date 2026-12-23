// Unified diff parser shared by core, extensions and adapters.
export interface DiffLine {
	kind: "add" | "del" | "ctx";
	old?: number;
	new?: number;
	text: string;
}
export interface DiffHunk {
	oldStart: number;
	oldLines: number;
	newStart: number;
	newLines: number;
	lines: DiffLine[];
}
export interface DiffFile {
	path: string;
	oldPath?: string;
	binary: boolean;
	newFile: boolean;
	deleted: boolean;
	hunks: DiffHunk[];
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export function parseDiff(diff: string): DiffFile[] {
	const files: DiffFile[] = [];
	let file: DiffFile | null = null;
	let hunk: DiffHunk | null = null;
	let oldLine = 0;
	let newLine = 0;
	for (const raw of diff.split("\n")) {
		if (raw.startsWith("diff --git ")) {
			const m = /^diff --git a\/(.+) b\/(.+)$/.exec(raw);
			file = { path: m?.[2] ?? "", oldPath: m?.[1], binary: false, newFile: false, deleted: false, hunks: [] };
			files.push(file);
			hunk = null;
			continue;
		}
		if (!file) continue;
		if (raw.startsWith("Binary files ") || raw === "GIT binary patch") {
			file.binary = true;
			continue;
		}
		if (raw.startsWith("--- ")) {
			const p = raw.slice(4).trim();
			if (p === "/dev/null") file.newFile = true;
			else file.oldPath = p.replace(/^a\//, "");
			continue;
		}
		if (raw.startsWith("+++ ")) {
			const p = raw.slice(4).trim();
			if (p === "/dev/null") file.deleted = true;
			else file.path = p.replace(/^b\//, "");
			continue;
		}
		const h = HUNK.exec(raw);
		if (h) {
			oldLine = Number(h[1]);
			newLine = Number(h[3]);
			hunk = { oldStart: oldLine, oldLines: Number(h[2] ?? 1), newStart: newLine, newLines: Number(h[4] ?? 1), lines: [] };
			file.hunks.push(hunk);
			continue;
		}
		if (!hunk) continue;
		if (raw.startsWith("\\")) continue;
		if (raw.startsWith("+")) {
			hunk.lines.push({ kind: "add", new: newLine++, text: raw.slice(1) });
		} else if (raw.startsWith("-")) {
			hunk.lines.push({ kind: "del", old: oldLine++, text: raw.slice(1) });
		} else if (raw.startsWith(" ") || raw === "") {
			hunk.lines.push({ kind: "ctx", old: oldLine++, new: newLine++, text: raw.slice(1) });
		}
	}
	return files;
}

/** The raw diff text of one file, including its `diff --git` header. */
export function diffSectionOf(diff: string, path: string): string {
	const parts = diff.split(/(?=^diff --git )/m);
	for (const part of parts) {
		const m = /^diff --git a\/(.+) b\/(.+)$/m.exec(part);
		if (m && (m[2] === path || m[1] === path)) return part;
	}
	// A diff without `diff --git` headers: fall back to the `+++ b/<path>` block.
	const sections = diff.split(/(?=^--- )/m);
	for (const part of sections) {
		const m = /^\+\+\+ (?:b\/)?(.+)$/m.exec(part);
		if (m && m[1] === path) return part;
	}
	return "";
}

/** Added lines with their new-file line numbers. */
export function addedLines(diff: string): { path: string; line: number; text: string }[] {
	const out: { path: string; line: number; text: string }[] = [];
	for (const file of parseDiff(diff)) {
		for (const hunk of file.hunks) {
			for (const line of hunk.lines) {
				if (line.kind === "add" && line.new !== undefined) out.push({ path: file.path, line: line.new, text: line.text });
			}
		}
	}
	return out;
}

/** All new-file line numbers touched by the diff, with their text. */
export function newLines(diff: string): Map<string, Map<number, string>> {
	const out = new Map<string, Map<number, string>>();
	for (const file of parseDiff(diff)) {
		const lines = new Map<number, string>();
		for (const hunk of file.hunks) {
			for (const line of hunk.lines) {
				if (line.new !== undefined && line.kind !== "del") lines.set(line.new, line.text);
			}
		}
		out.set(file.path, lines);
	}
	return out;
}

/** True when every path in the diff is matched by one of the ignore globs. */
export function dropIgnoredPaths(diff: string, globs: string[]): string {
	if (globs.length === 0) return diff;
	const parts = diff.split(/(?=^diff --git )/m);
	const kept = parts.filter((part) => {
		const m = /^diff --git a\/(.+) b\/(.+)$/m.exec(part);
		const path = m?.[2] ?? "";
		return !globs.some((g) => globMatch(g, path));
	});
	return kept.join("");
}

export function globMatch(glob: string, path: string): boolean {
	let re = "";
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i];
		if (c === "*") {
			if (glob[i + 1] === "*") {
				re += ".*";
				i++;
				if (glob[i + 1] === "/") i++;
			} else {
				re += "[^/]*";
			}
		} else if (c === "?") {
			re += "[^/]";
		} else if ("\\^$.|+()[]{}".includes(c)) {
			re += `\\${c}`;
		} else {
			re += c;
		}
	}
	return new RegExp(`^${re}$`).test(path);
}
