import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { publishedFromMarker, withMarker } from "../../core/marker.ts";
import type { ForgeReader, ForgeWriter, MergeRequest, MrEvent, Published } from "../../core/types.ts";
import type { ForgeCapabilities } from "../types.ts";
import { runGit } from "./git.ts";

interface LocalComment {
	id: string;
	thread: string;
	author: string;
	body: string;
	open: boolean;
	resolvedBy?: string;
	path?: string;
	line?: number;
	createdAt: string;
}

const CAPABILITIES: ForgeCapabilities = {
	draft: false,
	suggestion: false,
	status: false,
	description: false,
	label: false,
	threadSummary: false,
	issue: false,
	push: false,
	approve: false,
	autoMerge: false,
};

/** Local forge: the merge request is the current branch against origin/HEAD; comments live in git-dir. */
export class LocalGitForge {
	readonly name = "local-git";
	readonly capabilities = CAPABILITIES;
	private readonly dir: string;
	private readonly logFile: string;

	constructor(
		private readonly repoDir: string,
		private readonly login = "local",
	) {
		this.dir = join(repoDir, ".git", "pikawatch");
		this.logFile = join(this.dir, "comments.jsonl");
		mkdirSync(this.dir, { recursive: true });
	}

	private git(args: string[]): Promise<{ stdout: string; stderr: string; code: number }> {
		return runGit(args, { cwd: this.repoDir });
	}

	private readComments(): LocalComment[] {
		if (!existsSync(this.logFile)) return [];
		return readFileSync(this.logFile, "utf8")
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line) as LocalComment);
	}

	private writeComments(comments: LocalComment[]): void {
		writeFileSync(this.logFile, `${comments.map((c) => JSON.stringify(c)).join("\n")}\n`);
	}

	reader(): ForgeReader {
		return {
			headOf: async () => (await this.git(["rev-parse", "HEAD"])).stdout.trim(),
			diff: async () => {
				const base = (await this.git(["merge-base", "origin/HEAD", "HEAD"])).stdout.trim();
				return (await this.git(["-c", "core.quotePath=false", "diff", "--no-color", "-M", "-U3", base, "HEAD"])).stdout;
			},
			defaultBranchFile: async (_repo, path) => {
				const r = await this.git(["show", `origin/HEAD:${path}`]);
				return r.code === 0 ? r.stdout : null;
			},
			ownComments: async () => {
				const out: Published[] = [];
				for (const c of this.readComments()) {
					const closedBy = c.open ? undefined : c.resolvedBy === "bot" ? "bot" : "human";
					const p = publishedFromMarker(c.id, c.body, c.open, closedBy);
					if (p) out.push(p);
				}
				return out;
			},
			mergeRequest: async (ev) => this.mergeRequest(ev),
			comments: async () => this.readComments().map((c) => ({ ...c, url: `local:${c.id}` })),
			checks: async () => [],
			isProtected: async () => false,
			ciLog: async () => null,
			ciArtifacts: async () => ({}),
			linkedIssues: async () => [],
			feedback: async () => [],
			assignedMrs: async () => [],
			openMrs: async () => [],
			newIssues: async () => [],
			orgSettings: async () => ({ settings: null, rules: null }),
			canPush: async () => true,
			authorCanPush: async () => true,
		};
	}

	private async mergeRequest(ev: MrEvent): Promise<MergeRequest> {
		const branch = (await this.git(["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
		const author = (await this.git(["config", "user.name"])).stdout.trim() || this.login;
		return {
			title: branch,
			description: "",
			url: `local:${this.repoDir}`,
			author,
			authorIsBot: false,
			draft: false,
			labels: [],
			assignees: [],
			reviewers: [],
			sourceBranch: branch,
			targetBranch: "origin/HEAD",
			isFork: false,
			updatedAt: new Date().toISOString(),
		};
	}

	writer(): ForgeWriter {
		const append = (comment: LocalComment): string => {
			appendFileSync(this.logFile, `${JSON.stringify(comment)}\n`);
			return comment.id;
		};
		const unsupported = (verb: string): never => {
			throw new Error(`local-git does not support ${verb}`);
		};
		return {
			comment: async (_ev, c) => {
				const id = `l${Date.now()}-${this.readComments().length + 1}`;
				const at = c.at.kind === "finding" ? c.at.finding : undefined;
				return append({
					id,
					thread: c.at.kind === "thread" ? c.at.thread : id,
					author: this.login,
					body: c.body,
					open: true,
					path: at?.path,
					line: at?.range.start,
					createdAt: new Date().toISOString(),
				});
			},
			resolve: async (_ev, id) => {
				const comments = this.readComments();
				const found = comments.find((c) => c.id === id);
				if (found) {
					found.open = false;
					found.resolvedBy = "bot";
					this.writeComments(comments);
				}
			},
			status: async () => {},
			description: async () => {},
			label: async () => unsupported("label"),
			push: async () => unsupported("push"),
			approve: async () => unsupported("approve"),
			merge: async () => unsupported("merge"),
		};
	}

	/** Builds a marker-bearing comment for tests. */
	static mark(body: string, key: string): string {
		return withMarker(body, key);
	}
}
