import { publishedFromMarker } from "../../core/marker.ts";
import type { ForgeComment, ForgeReader, ForgeWriter, MergeRequest, MrEvent, Published, Target } from "../../core/types.ts";
import type { ForgeCapabilities } from "../types.ts";
import { type GitOptions, GitWorkspace } from "./git.ts";

export interface GitHubOptions {
	token: string;
	apiUrl?: string;
	graphqlUrl?: string;
	git?: Omit<GitOptions, "remoteUrl" | "token" | "refPrefix">;
	/** Publish as draft review comments (pending review) instead of direct comments. */
	draft?: boolean;
	login?: string;
}

export class ForgeLimitError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "forge-limit";
	}
}

interface ReviewComment {
	id: number;
	node_id?: string;
	body: string;
	path?: string;
	line?: number;
	commit_id?: string;
	author?: string;
	user?: { login: string };
	pull_request_review_id?: number;
	in_reply_to_id?: number;
	html_url?: string;
	created_at?: string;
	position?: number;
}

const CAPABILITIES: ForgeCapabilities = {
	draft: true,
	suggestion: true,
	status: true,
	description: true,
	label: true,
	threadSummary: false,
	issue: true,
	push: true,
	approve: true,
	autoMerge: true,
};

/** GitHub REST + GraphQL forge. All reads and writes go through the token held here. */
export class GitHubForge {
	readonly name = "github";
	readonly capabilities = CAPABILITIES;
	private readonly token: string;
	private readonly apiUrl: string;
	private readonly graphqlUrl: string;
	private readonly draft: boolean;
	private loginCache?: string;
	private pendingReviewId?: number;
	private pendingReviewNodeId?: string;

	constructor(options: GitHubOptions) {
		this.token = options.token;
		this.apiUrl = (options.apiUrl ?? "https://api.github.com").replace(/\/$/, "");
		this.graphqlUrl = options.graphqlUrl ?? "https://api.github.com/graphql";
		this.draft = options.draft === true;
		this.loginCache = options.login;
	}

	private async request(method: string, path: string, body?: unknown): Promise<unknown> {
		const response = await fetch(`${this.apiUrl}${path}`, {
			method,
			headers: {
				Authorization: `Bearer ${this.token}`,
				Accept: "application/vnd.github+json",
				"X-GitHub-Api-Version": "2026-03-10",
				...(body === undefined ? {} : { "Content-Type": "application/json" }),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		if (response.status === 429 || (response.status === 403 && response.headers.get("retry-after"))) {
			throw new ForgeLimitError(`forge-limit: ${method} ${path} returned ${response.status}`);
		}
		if (!response.ok) {
			const text = await response.text();
			throw new Error(`github ${method} ${path} failed: ${response.status} ${text.slice(0, 200)}`);
		}
		const contentType = response.headers.get("content-type") ?? "";
		if (contentType.includes("application/json")) return response.json();
		return response.text();
	}

	private async graphql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
		const response = await fetch(this.graphqlUrl, {
			method: "POST",
			headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ query, variables }),
		});
		if (!response.ok) throw new Error(`github graphql failed: ${response.status}`);
		const data = (await response.json()) as { data?: T; errors?: { message: string }[] };
		if (data.errors?.length) throw new Error(`github graphql: ${data.errors.map((e) => e.message).join("; ")}`);
		return data.data as T;
	}

	async login(): Promise<string> {
		if (this.loginCache) return this.loginCache;
		const data = await this.graphql<{ viewer: { login: string } }>("query { viewer { login } }");
		this.loginCache = data.viewer.login;
		return this.loginCache;
	}

	private gitOptionsFor(repo: string): GitOptions {
		return { remoteUrl: `https://github.com/${repo}.git`, token: this.token, refPrefix: "pull" };
	}

	reader(): ForgeReader {
		return {
			headOf: async (ev) => (await this.pull(ev)).head.sha,
			diff: async (ev) => {
				const ws = new GitWorkspace(this.gitOptionsFor(ev.repo));
				return ws.diff(ev);
			},
			defaultBranchFile: async (repo, path) => {
				try {
					const data = (await this.request(
						"GET",
						`/repos/${repo}/contents/${encodeURIComponent(path)}?ref=${await this.defaultBranch(repo)}`,
					)) as {
						content?: string;
						encoding?: string;
					};
					if (!data.content) return null;
					return Buffer.from(data.content.replace(/\n/g, ""), (data.encoding as BufferEncoding) ?? "base64").toString("utf8");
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
			assignedMrs: async () => this.searchMrs(["author:@me", "assignee:@me", "review-requested:@me"]),
			openMrs: async (repo, q) => this.searchMrs([`repo:${repo}`, "is:pr", q?.state === "all" ? "" : "is:open"].filter(Boolean)),
			newIssues: async (repo, since) => this.newIssues(repo, since),
			orgSettings: async () => ({ settings: null, rules: null }),
			canPush: async (repo, user) => this.canPush(repo, user),
			authorCanPush: async (ev) => this.authorCanPush(ev),
		};
	}

	private async defaultBranch(repo: string): Promise<string> {
		const data = (await this.request("GET", `/repos/${repo}`)) as { default_branch: string };
		return data.default_branch;
	}

	private async pull(ev: MrEvent): Promise<{
		number: number;
		title: string;
		body: string | null;
		html_url: string;
		draft: boolean;
		head: { sha: string; ref: string; repo: { id: number } | null };
		base: { ref: string; repo: { id: number } };
		user: { login: string; type?: string };
		labels: { name: string }[];
		assignees: { login: string }[];
		requested_reviewers: { login: string }[];
		updated_at: string;
	}> {
		return (await this.request("GET", `/repos/${ev.repo}/pulls/${ev.mr}`)) as never;
	}

	async mergeRequest(ev: MrEvent): Promise<MergeRequest> {
		const pr = await this.pull(ev);
		const author = pr.user.login;
		return {
			title: pr.title,
			description: pr.body ?? "",
			url: pr.html_url,
			author,
			authorIsBot: pr.user.type === "Bot" || author.endsWith("[bot]"),
			draft: pr.draft,
			labels: pr.labels.map((l) => l.name),
			assignees: pr.assignees.map((a) => a.login),
			reviewers: pr.requested_reviewers.map((r) => r.login),
			sourceBranch: pr.head.ref,
			targetBranch: pr.base.ref,
			isFork: pr.head.repo?.id !== pr.base.repo.id,
			updatedAt: pr.updated_at,
		};
	}

	async ownComments(ev: MrEvent): Promise<Published[]> {
		const out: Published[] = [];
		const pr = await this.pull(ev);
		const query = `query($owner:String!,$name:String!,$number:Int!){
			repository(owner:$owner,name:$name){
				pullRequest(number:$number){
					reviewThreads(first:100){ nodes { isResolved resolvedBy { login } comments(first:100){ nodes { databaseId body author { login } state path line } } } }
				}
			}
		}`;
		const [owner, name] = ev.repo.split("/");
		try {
			const data = await this.graphql<{
				repository: {
					pullRequest: {
						reviewThreads: {
							nodes: {
								isResolved: boolean;
								resolvedBy: { login: string } | null;
								comments: { nodes: { databaseId: number; body: string; author: { login: string } | null; state?: string }[] };
							}[];
						};
					};
				};
			}>(query, { owner, name, number: ev.mr });
			const login = await this.login();
			for (const thread of data.repository.pullRequest.reviewThreads.nodes) {
				for (const c of thread.comments.nodes) {
					if (!c.author || c.author.login !== login) continue;
					const closedBy = thread.isResolved ? (thread.resolvedBy?.login === login ? "bot" : "human") : undefined;
					const p = publishedFromMarker(String(c.databaseId), c.body, !thread.isResolved, closedBy);
					if (p) out.push(p);
				}
			}
		} catch {
			// GraphQL reviewThreads may be unavailable; REST below still covers issue comments.
		}
		const issueComments = (await this.request("GET", `/repos/${ev.repo}/issues/${ev.mr}/comments?per_page=100`)) as {
			id: number;
			body: string;
			user: { login: string };
		}[];
		const login = await this.login();
		for (const c of issueComments) {
			if (c.user.login !== login) continue;
			const p = publishedFromMarker(String(c.id), c.body, true);
			if (p) out.push(p);
		}
		const pending = (await this.request("GET", `/repos/${ev.repo}/pulls/${ev.mr}/comments?per_page=100`)) as ReviewComment[];
		for (const c of pending) {
			const author = c.user?.login ?? "";
			if (author !== login) continue;
			const p = publishedFromMarker(String(c.id), c.body, true);
			if (p) out.push(p);
		}
		void pr;
		return out;
	}

	async comments(ev: MrEvent): Promise<ForgeComment[]> {
		const out: ForgeComment[] = [];
		const issueComments = (await this.request("GET", `/repos/${ev.repo}/issues/${ev.mr}/comments?per_page=100`)) as {
			id: number;
			body: string;
			user: { login: string };
			created_at: string;
			html_url: string;
		}[];
		for (const c of issueComments) {
			out.push({
				id: String(c.id),
				thread: String(c.id),
				author: c.user.login,
				body: c.body,
				createdAt: c.created_at,
				url: c.html_url,
			});
		}
		const review = (await this.request("GET", `/repos/${ev.repo}/pulls/${ev.mr}/comments?per_page=100`)) as ReviewComment[];
		for (const c of review) {
			out.push({
				id: String(c.id),
				thread: String(c.in_reply_to_id ?? c.id),
				author: c.user?.login ?? c.author ?? "",
				body: c.body,
				createdAt: c.created_at ?? "",
				url: c.html_url ?? "",
				path: c.path,
				line: c.line,
			});
		}
		return out;
	}

	async checks(ev: MrEvent): Promise<{ name: string; required: boolean; state: "pending" | "success" | "failure" }[]> {
		const pr = await this.pull(ev);
		const sha = pr.head.sha;
		const runs = (await this.request("GET", `/repos/${ev.repo}/commits/${sha}/check-runs?per_page=100`)) as {
			check_runs: { name: string; status: string; conclusion: string | null }[];
		};
		const statuses = (await this.request("GET", `/repos/${ev.repo}/commits/${sha}/status`)) as {
			statuses: { context: string; state: string }[];
		};
		const protectedNames = new Set<string>();
		try {
			const rules = (await this.request("GET", `/repos/${ev.repo}/rules/branches/${pr.base.ref}`)) as {
				type: string;
				parameters?: { required_status_checks?: { context: string }[] };
			}[];
			for (const rule of rules) {
				for (const check of rule.parameters?.required_status_checks ?? []) protectedNames.add(check.context);
			}
		} catch {
			// no rules
		}
		const out: { name: string; required: boolean; state: "pending" | "success" | "failure" }[] = [];
		for (const run of runs.check_runs) {
			const state = run.status !== "completed" ? "pending" : run.conclusion === "success" ? "success" : "failure";
			out.push({ name: run.name, required: protectedNames.has(run.name), state });
		}
		for (const s of statuses.statuses) {
			const state = s.state === "pending" ? "pending" : s.state === "success" ? "success" : "failure";
			out.push({ name: s.context, required: protectedNames.has(s.context), state });
		}
		return out;
	}

	async isProtected(repo: string, branch: string): Promise<boolean> {
		try {
			const rules = (await this.request("GET", `/repos/${repo}/rules/branches/${branch}`)) as unknown[];
			if (Array.isArray(rules) && rules.length > 0) return true;
		} catch {
			// fall through to the older protection endpoint
		}
		try {
			await this.request("GET", `/repos/${repo}/branches/${branch}/protection`);
			return true;
		} catch {
			return false;
		}
	}

	async ciLog(ev: MrEvent): Promise<string | null> {
		const pr = await this.pull(ev);
		const runs = (await this.request("GET", `/repos/${ev.repo}/actions/runs?head_sha=${pr.head.sha}`)) as {
			workflow_runs: { id: number; status: string; conclusion: string | null }[];
		};
		const failed = runs.workflow_runs.filter((r) => r.status === "completed" && r.conclusion === "failure");
		if (failed.length === 0) return null;
		const chunks: string[] = [];
		for (const run of failed) {
			const jobs = (await this.request("GET", `/repos/${ev.repo}/actions/runs/${run.id}/jobs`)) as {
				jobs: { id: number; name: string; conclusion: string | null }[];
			};
			for (const job of jobs.jobs.filter((j) => j.conclusion === "failure")) {
				try {
					const text = (await this.request("GET", `/repos/${ev.repo}/actions/jobs/${job.id}/logs`)) as string;
					const lines = text.split("\n");
					chunks.push(`## ${job.name}\n${lines.slice(-2000).join("\n")}`);
				} catch {
					// logs may be gone
				}
			}
		}
		return chunks.length ? chunks.join("\n\n") : null;
	}

	async ciArtifacts(ev: MrEvent, globs: string[]): Promise<Record<string, string>> {
		const pr = await this.pull(ev);
		const runs = (await this.request("GET", `/repos/${ev.repo}/actions/runs?head_sha=${pr.head.sha}`)) as {
			workflow_runs: { id: number }[];
		};
		const out: Record<string, string> = {};
		for (const run of runs.workflow_runs) {
			const artifacts = (await this.request("GET", `/repos/${ev.repo}/actions/runs/${run.id}/artifacts`)) as {
				artifacts: { name: string; archive_download_url: string }[];
			};
			for (const artifact of artifacts.artifacts) {
				if (globs.length && !globs.some((g) => artifact.name.includes(g.replace(/\*/g, "")))) continue;
				out[artifact.name] = `artifact:${artifact.name}`;
			}
		}
		return out;
	}

	async linkedIssues(ev: MrEvent): Promise<{ key: string; title: string; body: string; status: string; comments: string[] }[]> {
		const [owner, name] = ev.repo.split("/");
		const data = await this.graphql<{
			repository: {
				pullRequest: {
					closingIssuesReferences: {
						nodes: { number: number; title: string; body: string; state: string; comments: { nodes: { body: string }[] } }[];
					};
				};
			};
		}>(
			`query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){closingIssuesReferences(first:20){nodes{number title body state comments(first:50){nodes{body}}}}}}}`,
			{ owner, name, number: ev.mr },
		);
		return data.repository.pullRequest.closingIssuesReferences.nodes.map((issue) => ({
			key: `#${issue.number}`,
			title: issue.title,
			body: issue.body,
			status: issue.state,
			comments: issue.comments.nodes.map((c) => c.body),
		}));
	}

	async feedback(ev: MrEvent): Promise<{ key: string; up: number; down: number; replies: string[]; open: boolean }[]> {
		const out: { key: string; up: number; down: number; replies: string[]; open: boolean }[] = [];
		const own = await this.ownComments(ev);
		for (const p of own) {
			const reactions = (await this.request("GET", `/repos/${ev.repo}/issues/comments/${p.commentId}/reactions`).catch(() => [])) as {
				content: string;
			}[];
			const up = reactions.filter((r) => r.content === "+1").length;
			const down = reactions.filter((r) => r.content === "-1").length;
			const all = await this.comments(ev);
			const replies = all.filter((c) => c.thread === p.commentId).map((c) => c.body);
			out.push({ key: p.key, up, down, replies, open: p.open });
		}
		return out;
	}

	private async searchMrs(qualifiers: string[]): Promise<MrEvent[]> {
		const q = encodeURIComponent([...qualifiers, "is:pr"].join(" "));
		const data = (await this.request("GET", `/search/issues?q=${q}&per_page=50`)) as {
			items: { repository_url: string; number: number; title: string; body: string }[];
		};
		const out: MrEvent[] = [];
		for (const item of data.items) {
			const repo = item.repository_url.split("/repos/")[1];
			const pr = (await this.request("GET", `/repos/${repo}/pulls/${item.number}`)) as { head: { sha: string }; base: { sha: string } };
			out.push({ repo, mr: item.number, head: pr.head.sha, base: pr.base.sha });
		}
		return out;
	}

	async newIssues(
		repo: string,
		since: string,
	): Promise<{ issue: number; title: string; body: string; labels: string[]; updatedAt: string }[]> {
		const data = (await this.request("GET", `/repos/${repo}/issues?since=${encodeURIComponent(since)}&state=all&per_page=100`)) as {
			number: number;
			title: string;
			body: string | null;
			labels: { name: string }[];
			updated_at: string;
			pull_request?: unknown;
		}[];
		return data
			.filter((i) => !i.pull_request)
			.map((i) => ({ issue: i.number, title: i.title, body: i.body ?? "", labels: i.labels.map((l) => l.name), updatedAt: i.updated_at }));
	}

	async canPush(repo: string, user: string): Promise<boolean> {
		try {
			const data = (await this.request("GET", `/repos/${repo}/collaborators/${user}/permission`)) as {
				permission: string;
				user?: { permissions?: { push?: boolean } };
			};
			if (data.user?.permissions?.push !== undefined) return data.user.permissions.push;
			return ["admin", "write", "maintain"].includes(data.permission);
		} catch {
			return false;
		}
	}

	async authorCanPush(ev: MrEvent): Promise<boolean> {
		const pr = await this.mergeRequest(ev);
		if (pr.isFork) return false;
		return this.canPush(ev.repo, pr.author);
	}

	writer(): ForgeWriter {
		return {
			comment: async (ev, c) => this.writeComment(ev, c),
			resolve: async (ev, id) => this.resolve(ev, id),
			status: async (ev, s) => {
				const pr = await this.pull(ev);
				await this.request("POST", `/repos/${ev.repo}/statuses/${pr.head.sha}`, {
					state: s.state,
					context: s.context,
					description: s.text.slice(0, 140),
				});
			},
			description: async (ev, text) => {
				await this.request("PATCH", `/repos/${ev.repo}/pulls/${ev.mr}`, { body: text });
			},
			label: async (ev, at, change) => {
				const issue = at.kind === "issue" ? at.issue : ev.mr;
				if (change.add.length) await this.request("POST", `/repos/${ev.repo}/issues/${issue}/labels`, { labels: change.add });
				const login = await this.login();
				const events = (await this.request("GET", `/repos/${ev.repo}/issues/${issue}/events?per_page=100`).catch(() => [])) as {
					event: string;
					label?: { name: string };
					actor?: { login: string };
				}[];
				for (const label of change.remove) {
					const last = [...events].reverse().find((e) => e.event === "labeled" && e.label?.name === label);
					if (!last || last.actor?.login !== login) continue;
					await this.request("DELETE", `/repos/${ev.repo}/issues/${issue}/labels/${encodeURIComponent(label)}`);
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
					const pr = (await this.request("POST", `/repos/${ev.repo}/pulls`, {
						title: p.openMr.title,
						body: p.openMr.body,
						head: p.branch,
						base: p.branch === "main" ? "main" : "main",
					})) as { html_url: string };
					return pr.html_url;
				}
				return `refs/heads/${p.branch}`;
			},
			approve: async (ev) => {
				await this.request("POST", `/repos/${ev.repo}/pulls/${ev.mr}/reviews`, { event: "APPROVE" });
			},
			merge: async (ev) => {
				const pr = await this.pull(ev);
				await this.graphql(
					`mutation($id:ID!,$oid:GitObjectID!){enablePullRequestAutoMerge(input:{pullRequestId:$id,expectedHeadOid:$oid}){pullRequest{id}}}`,
					{ id: await this.pullNodeId(ev), oid: pr.head.sha },
				);
			},
		};
	}

	private async pullNodeId(ev: MrEvent): Promise<string> {
		const data = await this.graphql<{ repository: { pullRequest: { id: string } } }>(
			"query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){id}}}",
			{ owner: ev.repo.split("/")[0], name: ev.repo.split("/")[1], number: ev.mr },
		);
		return data.repository.pullRequest.id;
	}

	private async ensurePendingReview(ev: MrEvent): Promise<number> {
		if (this.pendingReviewId) return this.pendingReviewId;
		const reviews = (await this.request("GET", `/repos/${ev.repo}/pulls/${ev.mr}/reviews`)) as {
			id: number;
			node_id?: string;
			state: string;
			user: { login: string };
		}[];
		const login = await this.login();
		const existing = reviews.find((r) => r.state === "PENDING" && r.user.login === login);
		if (existing) {
			this.pendingReviewId = existing.id;
			this.pendingReviewNodeId = existing.node_id;
			return existing.id;
		}
		const created = (await this.request("POST", `/repos/${ev.repo}/pulls/${ev.mr}/reviews`, {})) as { id: number; node_id?: string };
		this.pendingReviewId = created.id;
		this.pendingReviewNodeId = created.node_id;
		return created.id;
	}

	private async writeComment(ev: MrEvent, c: { body: string; at: Target; edit?: string }): Promise<string> {
		if (c.edit) {
			const updated = (await this.request("PATCH", `/repos/${ev.repo}/pulls/comments/${c.edit}`, { body: c.body }).catch(() =>
				this.request("PATCH", `/repos/${ev.repo}/issues/comments/${c.edit}`, { body: c.body }),
			)) as { id: number };
			return String(updated.id);
		}
		if (c.at.kind === "issue") {
			const created = (await this.request("POST", `/repos/${ev.repo}/issues/${c.at.issue}/comments`, { body: c.body })) as { id: number };
			return String(created.id);
		}
		if (c.at.kind === "thread") {
			const created = (await this.request("POST", `/repos/${ev.repo}/pulls/${ev.mr}/comments`, {
				body: c.body,
				in_reply_to: Number(c.at.thread),
			})) as { id: number };
			return String(created.id);
		}
		if (c.at.kind === "mr" || this.draft) {
			if (!this.draft) {
				const created = (await this.request("POST", `/repos/${ev.repo}/issues/${ev.mr}/comments`, { body: c.body })) as { id: number };
				return String(created.id);
			}
			const reviewId = await this.ensurePendingReview(ev);
			const reviewNode = this.pendingReviewNodeId ?? String(reviewId);
			const finding = c.at.kind === "finding" ? c.at.finding : undefined;
			const files = (await this.request("GET", `/repos/${ev.repo}/pulls/${ev.mr}/files?per_page=1`).catch(() => [])) as {
				filename: string;
			}[];
			const path = finding?.path ?? files[0]?.filename ?? "README.md";
			const line = finding?.scope === "line" ? finding.range.end : 1;
			const startLine = finding?.scope === "line" && finding.range.end !== finding.range.start ? finding.range.start : null;
			const graphql = await this.graphql<{ addPullRequestReviewThread: { thread: { comments: { nodes: { databaseId: number }[] } } } }>(
				`mutation($id:ID!,$body:String!,$path:String!,$line:Int!,$startLine:Int){addPullRequestReviewThread(input:{pullRequestReviewId:$id,body:$body,path:$path,line:$line,startLine:$startLine,side:RIGHT,startSide:RIGHT}){thread{comments(first:1){nodes{databaseId}}}}}`,
				{ id: reviewNode, body: c.body, path, line, startLine },
			);
			return String(graphql.addPullRequestReviewThread.thread.comments.nodes[0].databaseId);
		}
		const pr = await this.pull(ev);
		const finding = c.at.finding;
		const body: Record<string, unknown> = {
			body: c.body,
			commit_id: pr.head.sha,
			path: finding.path,
			side: "RIGHT",
		};
		if (finding.scope === "line") {
			body.line = finding.range.end;
			if (finding.range.end !== finding.range.start) {
				body.start_line = finding.range.start;
				body.start_side = "RIGHT";
			}
		} else {
			body.subject_type = "file";
		}
		const created = (await this.request("POST", `/repos/${ev.repo}/pulls/${ev.mr}/comments`, body)) as { id: number };
		return String(created.id);
	}

	private async resolve(ev: MrEvent, commentId: string): Promise<void> {
		const comment = (await this.request("GET", `/repos/${ev.repo}/pulls/comments/${commentId}`).catch(() => null)) as ReviewComment | null;
		if (!comment) {
			const issueComment = (await this.request("GET", `/repos/${ev.repo}/issues/comments/${commentId}`).catch(() => null)) as {
				node_id?: string;
			} | null;
			if (issueComment?.node_id) {
				await this.graphql(`mutation($id:ID!){minimizeComment(input:{subjectId:$id,classifier:RESOLVED}){clientMutationId}}`, {
					id: issueComment.node_id,
				}).catch(() => {});
			}
			return;
		}
		const [owner, name] = ev.repo.split("/");
		const data = await this.graphql<{
			repository: { pullRequest: { reviewThreads: { nodes: { id: string; comments: { nodes: { databaseId: number }[] } }[] } } };
		}>(
			`query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100){nodes{id comments(first:100){nodes{databaseId}}}}}}}`,
			{ owner, name, number: ev.mr },
		);
		const thread = data.repository.pullRequest.reviewThreads.nodes.find((t) =>
			t.comments.nodes.some((n) => String(n.databaseId) === commentId),
		);
		if (thread) {
			await this.graphql(`mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{id}}}`, { id: thread.id });
		}
	}
}
