import { publishedFromMarker } from "../../core/marker.ts";
import type { ForgeComment, ForgeReader, ForgeWriter, MergeRequest, MrEvent, Published, Target } from "../../core/types.ts";
import type { ForgeCapabilities } from "../types.ts";
import { type GitOptions, GitWorkspace } from "./git.ts";
import { ForgeLimitError } from "./github.ts";

export interface GitLabOptions {
	token: string;
	host?: string;
	apiUrl?: string;
	git?: Omit<GitOptions, "remoteUrl" | "token" | "refPrefix">;
	draft?: boolean;
	login?: string;
	/** Treat the account as a bot identity when deciding closedBy. */
	identity?: "bot" | "personal";
}

interface GitLabMr {
	iid: number;
	title: string;
	description: string | null;
	web_url: string;
	draft?: boolean;
	work_in_progress?: boolean;
	author: { username: string; bot?: boolean };
	labels: string[];
	assignees: { username: string }[];
	reviewers: { username: string }[];
	source_branch: string;
	target_branch: string;
	source_project_id: number;
	target_project_id: number;
	updated_at: string;
	sha: string;
	diff_refs: { base_sha: string; head_sha: string; start_sha: string } | null;
}

interface GitLabNote {
	id: number;
	body?: string;
	note?: string;
	author: { id: number; username: string };
	resolvable?: boolean;
	resolved?: boolean;
	resolved_by?: { username: string } | null;
	position?: { new_path?: string; new_line?: number; old_line?: number; position_type?: string };
	created_at?: string;
	noteable_iid?: number;
}

interface GitLabDiscussion {
	id: string;
	individual_note?: boolean;
	notes: GitLabNote[];
}

const CAPABILITIES: ForgeCapabilities = {
	draft: true,
	suggestion: true,
	status: true,
	description: true,
	label: true,
	threadSummary: true,
	issue: true,
	push: true,
	approve: true,
	autoMerge: true,
};

export class GitLabForge {
	readonly name = "gitlab";
	readonly capabilities = CAPABILITIES;
	private readonly token: string;
	private readonly host: string;
	private readonly apiUrl: string;
	private readonly draft: boolean;
	private readonly identity: "bot" | "personal";
	private loginCache?: string;
	private userIdCache?: number;
	private readonly gitBase: Omit<GitOptions, "remoteUrl" | "token" | "refPrefix">;

	constructor(options: GitLabOptions) {
		this.token = options.token;
		this.host = options.host ?? "gitlab.com";
		this.apiUrl = (options.apiUrl ?? `https://${this.host}/api/v4`).replace(/\/$/, "");
		this.draft = options.draft === true;
		this.identity = options.identity ?? "personal";
		this.loginCache = options.login;
		this.gitBase = options.git ?? {};
	}

	private async request(method: string, path: string, body?: unknown): Promise<unknown> {
		const response = await fetch(`${this.apiUrl}${path}`, {
			method,
			headers: {
				Authorization: `Bearer ${this.token}`,
				...(body === undefined ? {} : { "Content-Type": "application/json" }),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		if (response.status === 429 || (response.status === 403 && response.headers.get("retry-after"))) {
			throw new ForgeLimitError(`forge-limit: ${method} ${path} returned ${response.status}`);
		}
		if (!response.ok) {
			const text = await response.text();
			throw new Error(`gitlab ${method} ${path} failed: ${response.status} ${text.slice(0, 200)}`);
		}
		const contentType = response.headers.get("content-type") ?? "";
		if (contentType.includes("application/json")) return response.json();
		return response.text();
	}

	private async paged<T>(path: string): Promise<T[]> {
		const out: T[] = [];
		for (let page = 1; page <= 20; page++) {
			const sep = path.includes("?") ? "&" : "?";
			const chunk = (await this.request("GET", `${path}${sep}per_page=100&page=${page}`)) as T[];
			if (!Array.isArray(chunk) || chunk.length === 0) break;
			out.push(...chunk);
			if (chunk.length < 100) break;
		}
		return out;
	}

	private project(ev: Pick<MrEvent, "repo">): string {
		return encodeURIComponent(ev.repo);
	}

	private gitOptionsFor(repo: string): GitOptions {
		return {
			...this.gitBase,
			remoteUrl: `https://${this.host}/${repo}.git`,
			token: this.token,
			refPrefix: "merge-requests",
		};
	}

	async login(): Promise<string> {
		if (this.loginCache) return this.loginCache;
		const user = (await this.request("GET", "/user")) as { username: string; id: number };
		this.loginCache = user.username;
		this.userIdCache = user.id;
		return this.loginCache;
	}

	private async userId(): Promise<number> {
		if (this.userIdCache) return this.userIdCache;
		await this.login();
		return this.userIdCache as number;
	}

	private async mr(ev: MrEvent): Promise<GitLabMr> {
		const mr = (await this.request("GET", `/projects/${this.project(ev)}/merge_requests/${ev.mr}`)) as GitLabMr;
		if (!mr.diff_refs) throw new Error("MR chưa sẵn sàng");
		return mr;
	}

	reader(): ForgeReader {
		return {
			headOf: async (ev) => (await this.mr(ev)).sha,
			diff: async (ev) => {
				const ws = new GitWorkspace(this.gitOptionsFor(ev.repo));
				return ws.diff(ev);
			},
			defaultBranchFile: async (repo, path) => {
				try {
					const project = (await this.request("GET", `/projects/${encodeURIComponent(repo)}`)) as { default_branch: string };
					const data = (await this.request(
						"GET",
						`/projects/${encodeURIComponent(repo)}/repository/files/${encodeURIComponent(path)}/raw?ref=${project.default_branch}`,
					)) as string;
					return typeof data === "string" ? data : null;
				} catch {
					return null;
				}
			},
			ownComments: async (ev) => this.ownComments(ev),
			mergeRequest: async (ev) => this.mergeRequest(ev),
			comments: async (ev) => this.comments(ev),
			checks: async (ev) => this.checks(ev),
			isProtected: async (repo, branch) => this.isProtected(repo, branch),
			ciLog: async (ev) => this.ciLog(ev),
			ciArtifacts: async (ev, globs) => this.ciArtifacts(ev, globs),
			linkedIssues: async (ev) => this.linkedIssues(ev),
			feedback: async (ev) => this.feedback(ev),
			assignedMrs: async () => this.assignedMrs(),
			openMrs: async (repo, q) => this.openMrs(repo, q),
			newIssues: async (repo, since) => this.newIssues(repo, since),
			orgSettings: async () => ({ settings: null, rules: null }),
			canPush: async (repo, user) => this.canPush(repo, user),
			authorCanPush: async (ev) => this.authorCanPush(ev),
		};
	}

	async mergeRequest(ev: MrEvent): Promise<MergeRequest> {
		const mr = await this.mr(ev);
		return {
			title: mr.title,
			description: mr.description ?? "",
			url: mr.web_url,
			author: mr.author.username,
			authorIsBot: mr.author.bot === true || mr.author.username.endsWith("_bot") || mr.author.username.includes("_bot_"),
			draft: mr.draft === true || mr.work_in_progress === true,
			labels: mr.labels,
			assignees: mr.assignees.map((a) => a.username),
			reviewers: mr.reviewers.map((r) => r.username),
			sourceBranch: mr.source_branch,
			targetBranch: mr.target_branch,
			isFork: mr.source_project_id !== mr.target_project_id,
			updatedAt: mr.updated_at,
		};
	}

	async ownComments(ev: MrEvent): Promise<Published[]> {
		const out: Published[] = [];
		const me = await this.userId();
		const login = await this.login();
		const discussions = await this.paged<GitLabDiscussion>(`/projects/${this.project(ev)}/merge_requests/${ev.mr}/discussions`);
		for (const discussion of discussions) {
			const first = discussion.notes[0];
			const resolved = first?.resolvable ? first.resolved === true : false;
			const resolvedBy = first?.resolved_by?.username;
			for (const note of discussion.notes) {
				if (note.author.id !== me) continue;
				// Discussion notes always carry body.
				const closedBy = resolved ? (resolvedBy === login && this.identity === "bot" ? "bot" : "human") : undefined;
				const p = publishedFromMarker(String(note.id), note.body ?? note.note ?? "", !resolved, closedBy);
				if (p) out.push(p);
			}
		}
		const drafts = (await this.request("GET", `/projects/${this.project(ev)}/merge_requests/${ev.mr}/draft_notes`)) as GitLabNote[];
		for (const note of drafts) {
			// Draft notes belong to the token account; the API omits the author field and calls the text "note".
			if (note.author && note.author.id !== me) continue;
			const p = publishedFromMarker(String(note.id), note.body ?? note.note ?? "", true);
			if (p) out.push(p);
		}
		return out;
	}

	async comments(ev: MrEvent): Promise<ForgeComment[]> {
		const out: ForgeComment[] = [];
		const discussions = await this.paged<GitLabDiscussion>(`/projects/${this.project(ev)}/merge_requests/${ev.mr}/discussions`);
		for (const discussion of discussions) {
			for (const note of discussion.notes) {
				out.push({
					id: String(note.id),
					thread: discussion.id,
					author: note.author.username,
					body: note.body ?? note.note ?? "",
					createdAt: note.created_at ?? "",
					url: `${this.apiUrl}/projects/${this.project(ev)}/merge_requests/${ev.mr}#note_${note.id}`,
					path: note.position?.new_path,
					line: note.position?.new_line,
				});
			}
		}
		return out;
	}

	async checks(ev: MrEvent): Promise<{ name: string; required: boolean; state: "pending" | "success" | "failure" }[]> {
		const pipelines = (await this.request(
			"GET",
			`/projects/${this.project(ev)}/pipelines?sha=${encodeURIComponent((await this.mr(ev)).sha)}&per_page=5`,
		)) as { id: number; status: string }[];
		const protectedBranches = await this.protectedBranchPatterns(ev.repo);
		return pipelines.map((p) => ({
			name: "pipeline",
			required: protectedBranches.length > 0,
			state: p.status === "success" ? "success" : ["failed", "canceled"].includes(p.status) ? "failure" : "pending",
		}));
	}

	private async protectedBranchPatterns(repo: string): Promise<string[]> {
		try {
			const branches = (await this.paged<{ name: string }>(`/projects/${encodeURIComponent(repo)}/protected_branches`)) as {
				name: string;
			}[];
			return branches.map((b) => b.name);
		} catch {
			return [];
		}
	}

	async isProtected(repo: string, branch: string): Promise<boolean> {
		const patterns = await this.protectedBranchPatterns(repo);
		return patterns.some((pattern) => {
			const re = new RegExp(
				`^${pattern
					.replace(/[.+^${}()|[\]\\]/g, "\\$&")
					.replace(/\*/g, ".*")
					.replace(/\?/g, ".")}$`,
			);
			return re.test(branch);
		});
	}

	private async latestPipeline(ev: MrEvent): Promise<{ id: number; status: string; sha: string } | null> {
		const mr = await this.mr(ev);
		const pipelines = (await this.request(
			"GET",
			`/projects/${this.project(ev)}/pipelines?sha=${encodeURIComponent(mr.sha)}&per_page=5`,
		)) as {
			id: number;
			status: string;
			sha: string;
		}[];
		const done = pipelines.find((p) => !["running", "pending", "created"].includes(p.status));
		return done ?? null;
	}

	async ciLog(ev: MrEvent): Promise<string | null> {
		const pipeline = await this.latestPipeline(ev);
		if (!pipeline) return null;
		const jobs = (await this.request("GET", `/projects/${this.project(ev)}/pipelines/${pipeline.id}/jobs?per_page=100`)) as {
			id: number;
			name: string;
			status: string;
		}[];
		const chunks: string[] = [];
		for (const job of jobs.filter((j) => j.status === "failed")) {
			const trace = (await this.request("GET", `/projects/${this.project(ev)}/jobs/${job.id}/trace`).catch(() => "")) as string;
			chunks.push(`## ${job.name}\n${trace.split("\n").slice(-2000).join("\n")}`);
		}
		return chunks.length ? chunks.join("\n\n") : null;
	}

	async ciArtifacts(ev: MrEvent, globs: string[]): Promise<Record<string, string>> {
		const pipeline = await this.latestPipeline(ev);
		if (!pipeline) return {};
		const jobs = (await this.request("GET", `/projects/${this.project(ev)}/pipelines/${pipeline.id}/jobs?per_page=100`)) as {
			id: number;
			name: string;
		}[];
		const out: Record<string, string> = {};
		for (const job of jobs) {
			if (globs.length && !globs.some((g) => job.name.includes(g.replace(/\*/g, "")))) continue;
			out[job.name] = `artifact:${job.name}`;
		}
		return out;
	}

	async linkedIssues(ev: MrEvent): Promise<{ key: string; title: string; body: string; status: string; comments: string[] }[]> {
		const issues = (await this.request("GET", `/projects/${this.project(ev)}/merge_requests/${ev.mr}/closes_issues`)) as {
			iid: number;
			title: string;
			description: string | null;
			state: string;
		}[];
		return issues.map((issue) => ({
			key: `#${issue.iid}`,
			title: issue.title,
			body: issue.description ?? "",
			status: issue.state,
			comments: [],
		}));
	}

	async feedback(ev: MrEvent): Promise<{ key: string; up: number; down: number; replies: string[]; open: boolean }[]> {
		const own = await this.ownComments(ev);
		const all = await this.comments(ev);
		return own.map((p) => ({
			key: p.key,
			up: 0,
			down: 0,
			replies: all.filter((c) => c.thread === p.commentId).map((c) => c.body),
			open: p.open,
		}));
	}

	private async assignedMrs(): Promise<MrEvent[]> {
		const scopes = ["created_by_me", "assigned_to_me", "reviews_for_me"];
		const out: MrEvent[] = [];
		for (const scope of scopes) {
			const mrs = (await this.request("GET", `/merge_requests?state=opened&scope=${scope}&per_page=50`)) as GitLabMr[];
			for (const mr of mrs) {
				const projectId = mr.target_project_id;
				out.push({
					repo: String(projectId),
					mr: mr.iid,
					head: mr.sha,
					base: mr.diff_refs?.base_sha ?? "",
				});
			}
		}
		return out;
	}

	private async openMrs(repo: string, q?: { state?: "open" | "all"; since?: string; limit?: number }): Promise<MrEvent[]> {
		const state = q?.state === "all" ? "all" : "opened";
		const mrs = (await this.request(
			"GET",
			`/projects/${encodeURIComponent(repo)}/merge_requests?state=${state}&per_page=${q?.limit ?? 50}`,
		)) as GitLabMr[];
		return mrs
			.filter((mr) => !q?.since || mr.updated_at > q.since)
			.map((mr) => ({ repo, mr: mr.iid, head: mr.sha, base: mr.diff_refs?.base_sha ?? "" }));
	}

	async newIssues(
		repo: string,
		since: string,
	): Promise<{ issue: number; title: string; body: string; labels: string[]; updatedAt: string }[]> {
		const issues = (await this.request(
			"GET",
			`/projects/${encodeURIComponent(repo)}/issues?updated_after=${encodeURIComponent(since)}&per_page=100`,
		)) as { iid: number; title: string; description: string | null; labels: string[]; updated_at: string }[];
		return issues.map((i) => ({ issue: i.iid, title: i.title, body: i.description ?? "", labels: i.labels, updatedAt: i.updated_at }));
	}

	async canPush(repo: string, user: string): Promise<boolean> {
		try {
			const users = (await this.request("GET", `/users?username=${encodeURIComponent(user)}`)) as { id: number }[];
			if (!users.length) return false;
			const members = (await this.request("GET", `/projects/${encodeURIComponent(repo)}/members/all?user_ids[]=${users[0].id}`)) as {
				access_level: number;
			}[];
			return members.some((m) => m.access_level >= 30);
		} catch {
			return false;
		}
	}

	async authorCanPush(ev: MrEvent): Promise<boolean> {
		const mr = await this.mergeRequest(ev);
		if (mr.isFork) return false;
		return this.canPush(ev.repo, mr.author);
	}

	writer(): ForgeWriter {
		return {
			comment: async (ev, c) => this.writeComment(ev, c),
			resolve: async (ev, id) => this.resolve(ev, id),
			status: async (ev, s) => {
				const mr = await this.mr(ev);
				await this.request("POST", `/projects/${this.project(ev)}/statuses/${mr.sha}`, {
					state: s.state === "pending" ? "pending" : s.state === "success" ? "success" : "failed",
					name: s.context,
					description: s.text.slice(0, 255),
				});
			},
			description: async (ev, text) => {
				await this.request("PUT", `/projects/${this.project(ev)}/merge_requests/${ev.mr}`, { description: text });
			},
			label: async (ev, at, change) => {
				const login = await this.login();
				const path =
					at.kind === "issue"
						? `/projects/${this.project(ev)}/issues/${at.issue}`
						: `/projects/${this.project(ev)}/merge_requests/${ev.mr}`;
				const eventsPath = at.kind === "issue" ? `${path}/resource_label_events` : `${path}/resource_label_events`;
				const events = (await this.request("GET", `${eventsPath}?per_page=100`).catch(() => [])) as {
					action: string;
					label?: { name: string };
					user?: { username: string };
				}[];
				const removable = change.remove.filter((label) => {
					const last = [...events].reverse().find((e) => e.label?.name === label);
					return last?.action === "add" && last.user?.username === login;
				});
				if (change.add.length || removable.length) {
					await this.request("PUT", path, {
						add_labels: change.add.join(","),
						remove_labels: removable.join(","),
					});
				}
			},
			push: async (ev, p) => {
				const ws = new GitWorkspace(this.gitOptionsFor(ev.repo));
				const dirs = await ws.createWorktrees(ev, `push-${Date.now()}`);
				try {
					await ws.applyPatch(dirs.wtWrite, p.patch);
					await ws.commitWorktree(dirs.wtWrite, p.message, []);
					await ws.pushBranch(dirs.wtWrite, p.branch);
				} finally {
					await ws.removeWorktrees(dirs);
				}
				if (p.openMr) {
					const created = (await this.request("POST", `/projects/${this.project(ev)}/merge_requests`, {
						source_branch: p.branch,
						target_branch: ev.repo ? "main" : "main",
						title: p.openMr.title,
						description: p.openMr.body,
					})) as { web_url: string };
					return created.web_url;
				}
				return `refs/heads/${p.branch}`;
			},
			approve: async (ev) => {
				const mr = await this.mr(ev);
				await this.request("POST", `/projects/${this.project(ev)}/merge_requests/${ev.mr}/approve`, { sha: mr.sha });
			},
			merge: async (ev) => {
				const mr = await this.mr(ev);
				await this.request("PUT", `/projects/${this.project(ev)}/merge_requests/${ev.mr}/merge`, {
					sha: mr.sha,
					auto_merge: true,
				});
			},
		};
	}

	private positionOf(ev: MrEvent, mr: GitLabMr, at: Target): Record<string, unknown> | undefined {
		if (at.kind !== "finding") return undefined;
		const refs = mr.diff_refs as NonNullable<GitLabMr["diff_refs"]>;
		const base = { base_sha: refs.base_sha, start_sha: refs.start_sha, head_sha: refs.head_sha };
		if (at.finding.scope !== "line") {
			return { ...base, position_type: "file", new_path: at.finding.path, old_path: at.finding.path };
		}
		const start = at.finding.range.start;
		const end = at.finding.range.end;
		const lineCode = `${refs.head_sha}_${start}_${end}`;
		return {
			...base,
			position_type: "text",
			new_path: at.finding.path,
			old_path: at.finding.path,
			new_line: end,
			line_range: {
				start: { new_line: start, line_code: `${refs.head_sha}_${start}_${start}` },
				end: { new_line: end, line_code: lineCode },
			},
		};
	}

	private async writeComment(ev: MrEvent, c: { body: string; at: Target; edit?: string }): Promise<string> {
		const mr = await this.mr(ev);
		if (c.edit) {
			const note = (await this.request("PUT", `/projects/${this.project(ev)}/merge_requests/${ev.mr}/notes/${c.edit}`, {
				body: c.body,
			})) as GitLabNote;
			return String(note.id);
		}
		if (c.at.kind === "issue") {
			const note = (await this.request("POST", `/projects/${this.project(ev)}/issues/${c.at.issue}/notes`, { body: c.body })) as GitLabNote;
			return String(note.id);
		}
		if (c.at.kind === "thread") {
			const note = (await this.request("POST", `/projects/${this.project(ev)}/merge_requests/${ev.mr}/discussions/${c.at.thread}/notes`, {
				body: c.body,
			})) as GitLabNote;
			return String(note.id);
		}
		if (c.at.kind === "mr") {
			const note = (await this.request("POST", `/projects/${this.project(ev)}/merge_requests/${ev.mr}/notes`, {
				body: c.body,
			})) as GitLabNote;
			return String(note.id);
		}
		const position = this.positionOf(ev, mr, c.at);
		if (this.draft) {
			const draft = (await this.request("POST", `/projects/${this.project(ev)}/merge_requests/${ev.mr}/draft_notes`, {
				note: c.body,
				...(position ? { position } : {}),
			})) as GitLabNote;
			return String(draft.id);
		}
		const discussion = (await this.request("POST", `/projects/${this.project(ev)}/merge_requests/${ev.mr}/discussions`, {
			body: c.body,
			...(position ? { position } : {}),
		})) as GitLabDiscussion;
		return String(discussion.notes[0]?.id ?? discussion.id);
	}

	private async resolve(ev: MrEvent, commentId: string): Promise<void> {
		const discussions = await this.paged<GitLabDiscussion>(`/projects/${this.project(ev)}/merge_requests/${ev.mr}/discussions`);
		for (const discussion of discussions) {
			if (discussion.notes.some((n) => String(n.id) === commentId)) {
				await this.request("PUT", `/projects/${this.project(ev)}/merge_requests/${ev.mr}/discussions/${discussion.id}?resolved=true`);
				return;
			}
		}
		const drafts = (await this.request("GET", `/projects/${this.project(ev)}/merge_requests/${ev.mr}/draft_notes`)) as GitLabNote[];
		if (drafts.some((d) => String(d.id) === commentId)) {
			await this.request("DELETE", `/projects/${this.project(ev)}/merge_requests/${ev.mr}/draft_notes/${commentId}`);
		}
	}
}
