// Narrow waist: the only shapes shared by engines, hooks and forges.
export interface Range {
	start: number;
	end: number;
}
export type Scope = "line" | "file" | "mr";
export interface Finding {
	path: string;
	range: Range;
	scope: Scope;
	body: string;
	evidence: string;
	ext?: Record<string, unknown>;
}
export interface MrEvent {
	repo: string;
	mr: number;
	head: string;
	base: string;
}
export interface CommandOutput {
	name: string;
	exitCode: number;
	output: string;
}
export interface Job {
	mr: MrEvent;
	diff: string;
	commits: { sha: string; message: string }[];
	rules: string;
	ciLog?: string;
	ciArtifacts?: Record<string, string>;
	verify?: CommandOutput[];
}
export type EngineResult = ({ findings: Finding[] } | { patch: string }) & { session?: string };
export type Engine = (job: Job) => Promise<EngineResult>;
export type CommentKind = "finding" | "summary" | "failure" | "reply" | "suggestion" | "remind" | "preview";
export interface Published {
	key: string;
	kind: CommentKind;
	commentId: string;
	head: string;
	open: boolean;
	closedBy?: "bot" | "human";
	finding?: Pick<Finding, "path" | "range" | "scope" | "evidence">;
}
export interface Plan {
	post: Finding[];
	resolve: string[];
	status?: { state: "success" | "failure"; text: string };
	replies?: { thread: string; body: string }[];
	description?: string;
}
export interface HookCtx {
	event: MrEvent;
	diff: string;
	rules: string;
	published: readonly Published[];
	resources: Readonly<Record<string, unknown>>;
}
export interface Hooks {
	name: string;
	afterEngine?(findings: Finding[], ctx: HookCtx): Finding[] | Promise<Finding[]>;
	beforePublish?(plan: Plan, ctx: HookCtx): Plan | Promise<Plan>;
}
export type Target =
	| { kind: "finding"; finding: Pick<Finding, "path" | "range" | "scope"> }
	| { kind: "mr" }
	| { kind: "thread"; thread: string }
	| { kind: "issue"; issue: number };
export interface ForgeWriter {
	comment(ev: MrEvent, c: { body: string; at: Target; edit?: string }): Promise<string>;
	resolve(ev: MrEvent, commentId: string): Promise<void>;
	status(ev: MrEvent, s: { state: "pending" | "success" | "failure"; text: string; context: string }): Promise<void>;
	description(ev: MrEvent, text: string): Promise<void>;
	label(ev: MrEvent, at: { kind: "mr" } | { kind: "issue"; issue: number }, change: { add: string[]; remove: string[] }): Promise<void>;
	push(ev: MrEvent, p: { patch: string; branch: string; message: string; openMr?: { title: string; body: string } }): Promise<string>;
	approve(ev: MrEvent): Promise<void>;
	merge(ev: MrEvent): Promise<void>;
}
export const VERBS = [
	"comment",
	"resolve",
	"status",
	"description",
	"label",
	"push",
	"approve",
	"merge",
] as const satisfies readonly (keyof ForgeWriter)[];
export interface MergeRequest {
	title: string;
	description: string;
	url: string;
	author: string;
	authorIsBot: boolean;
	draft: boolean;
	labels: string[];
	assignees: string[];
	reviewers: string[];
	sourceBranch: string;
	targetBranch: string;
	isFork: boolean;
	updatedAt: string;
}
export interface ForgeComment {
	id: string;
	thread: string;
	author: string;
	body: string;
	createdAt: string;
	url: string;
	path?: string;
	line?: number;
}
export interface ForgeReader {
	headOf(ev: MrEvent): Promise<string>;
	diff(ev: MrEvent): Promise<string>;
	defaultBranchFile(repo: string, path: string): Promise<string | null>;
	ownComments(ev: MrEvent): Promise<Published[]>;
	mergeRequest(ev: MrEvent): Promise<MergeRequest>;
	comments(ev: MrEvent): Promise<ForgeComment[]>;
	checks(ev: MrEvent): Promise<{ name: string; required: boolean; state: "pending" | "success" | "failure" }[]>;
	isProtected(repo: string, branch: string): Promise<boolean>;
	ciLog(ev: MrEvent): Promise<string | null>;
	ciArtifacts(ev: MrEvent, globs: string[]): Promise<Record<string, string>>;
	linkedIssues(ev: MrEvent): Promise<{ key: string; title: string; body: string; status: string; comments: string[] }[]>;
	feedback(ev: MrEvent): Promise<{ key: string; up: number; down: number; replies: string[]; open: boolean }[]>;
	assignedMrs(): Promise<MrEvent[]>;
	openMrs(repo: string, q?: { state?: "open" | "all"; since?: string; limit?: number }): Promise<MrEvent[]>;
	newIssues(repo: string, since: string): Promise<{ issue: number; title: string; body: string; labels: string[]; updatedAt: string }[]>;
	orgSettings(repo: string): Promise<{ settings: string | null; rules: string | null }>;
	canPush(repo: string, user: string): Promise<boolean>;
	authorCanPush(ev: MrEvent): Promise<boolean>;
}
export interface StateStore {
	load(ev: MrEvent): Promise<{ lastHead?: string; published: Published[] }>;
	save(ev: MrEvent, s: { lastHead?: string; published: Published[] }): Promise<void>;
}
export interface Deps {
	reader: Pick<ForgeReader, "headOf" | "diff" | "defaultBranchFile" | "ownComments">;
	writer: Pick<ForgeWriter, "comment" | "resolve" | "status" | "description">;
	store: StateStore;
	engine: Engine;
	hooks: Hooks[];
	context: Omit<Job, "mr" | "diff" | "rules">;
	headFile(path: string): Promise<string | null>;
	rulePacks?: { source: string; text: string }[];
	orgRules?: string;
	rulesPath?: string;
	resources?: Record<string, unknown>;
	marker?: boolean;
	force?: boolean;
}
export type Outcome =
	| { skipped: "not-current-head" | "already-done" }
	| {
			posted: Published[];
			resolved: string[];
			dropped: { finding: Finding; reason: "no-evidence" | "known" }[];
	  };
