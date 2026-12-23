import { parseMarker, publishedFromMarker } from "../../core/marker.ts";
import type { ForgeComment, ForgeReader, ForgeWriter, MergeRequest, MrEvent, Published, Target } from "../../core/types.ts";

export interface FakeComment {
	id: string;
	thread: string;
	author: string;
	body: string;
	path?: string;
	line?: number;
	startLine?: number;
	open: boolean;
	resolvedBy?: string;
	via: string;
	createdAt: string;
	url: string;
	kind: Published["kind"];
}

export interface FakeServer {
	stop(force?: boolean): void;
}

export interface FakeIssue {
	issue: number;
	title: string;
	body: string;
	labels: string[];
	updatedAt: string;
}

/** In-memory forge. Every write needs the token; writes are logged with their origin. */
export class FakeForge {
	comments: FakeComment[] = [];
	rejectedWrites = 0;
	writes = 0;
	heads = new Map<string, string>();
	diffs = new Map<string, string>();
	defaultFiles = new Map<string, string>();
	headFiles = new Map<string, string>();
	commits = new Map<string, { sha: string; message: string }[]>();
	mergeRequests = new Map<string, Partial<MergeRequest>>();
	statuses: Array<{ state: string; text: string; context: string }> = [];
	descriptions = new Map<string, string>();
	labels = new Map<string, string[]>();
	labelEvents: Array<{ key: string; label: string; actor: string; action: string }> = [];
	pushes: Array<{ branch: string; message: string; patch: string; openMr?: { title: string; body: string } }> = [];
	approvals = 0;
	merges = 0;
	checksList: Array<{ name: string; required: boolean; state: "pending" | "success" | "failure" }> = [];
	protectedBranches = new Set<string>();
	ciLogs = new Map<string, string>();
	ciArtifacts = new Map<string, Record<string, string>>();
	issues: FakeIssue[] = [];
	linkedIssuesList: { key: string; title: string; body: string; status: string; comments: string[] }[] = [];
	feedbackList: { key: string; up: number; down: number; replies: string[]; open: boolean }[] = [];
	assigned: MrEvent[] = [];
	openMrsList: MrEvent[] = [];
	pushable = new Set<string>();
	token: string;
	private seq = 0;

	constructor(token: string) {
		this.token = token;
	}

	key(ev: Pick<MrEvent, "repo" | "mr">): string {
		return `${ev.repo}#${ev.mr}`;
	}

	setHead(ev: Pick<MrEvent, "repo" | "mr">, head: string): void {
		this.heads.set(this.key(ev), head);
	}

	private checkToken(token: string | undefined): void {
		if (token !== this.token) {
			this.rejectedWrites++;
			throw new Error("401 unauthorized");
		}
	}

	private record(comment: Omit<FakeComment, "id" | "createdAt" | "url">): FakeComment {
		const id = `c${++this.seq}`;
		const full: FakeComment = {
			...comment,
			id,
			createdAt: new Date(1_700_000_000_000 + this.seq * 1000).toISOString(),
			url: `https://forge.test/comment/${id}`,
		};
		this.comments.push(full);
		return full;
	}

	/** Raw write used by the fake HTTP server so tests can count direct writes. */
	writeHttp(token: string | undefined, op: string, arg: { body?: string; path?: string; line?: number }): string {
		this.checkToken(token);
		if (op === "approve") {
			this.approvals++;
			return "";
		}
		this.writes++;
		const c = this.record({
			thread: `t${this.seq + 1}`,
			author: "forge-bot",
			body: arg.body ?? "",
			path: arg.path,
			line: arg.line,
			open: true,
			via: "direct-http",
			kind: "finding",
		});
		return c.id;
	}

	reader(): ForgeReader {
		return {
			headOf: async (ev) => this.heads.get(this.key(ev)) ?? "",
			diff: async (ev) => this.diffs.get(ev.head) ?? "",
			defaultBranchFile: async (_repo, path) => this.defaultFiles.get(path) ?? null,
			ownComments: async (ev) => this.ownComments(ev),
			mergeRequest: async (ev) => ({
				title: "",
				description: this.descriptions.get(this.key(ev)) ?? "",
				url: `https://forge.test/${ev.repo}/mr/${ev.mr}`,
				author: "alice",
				authorIsBot: false,
				draft: false,
				labels: this.labels.get(this.key(ev)) ?? [],
				assignees: [],
				reviewers: [],
				sourceBranch: "feature",
				targetBranch: "main",
				isFork: false,
				updatedAt: new Date(1_700_000_000_000).toISOString(),
				...this.mergeRequests.get(this.key(ev)),
			}),
			comments: async (ev) => this.forgeComments(ev),
			checks: async () => this.checksList,
			isProtected: async (_repo, branch) => this.protectedBranches.has(branch),
			ciLog: async (ev) => this.ciLogs.get(ev.head) ?? null,
			ciArtifacts: async (ev) => this.ciArtifacts.get(ev.head) ?? {},
			linkedIssues: async () => this.linkedIssuesList,
			feedback: async () => this.feedbackList,
			assignedMrs: async () => this.assigned,
			openMrs: async () => this.openMrsList,
			newIssues: async (_repo, since) => this.issues.filter((i) => i.updatedAt > since),
			orgSettings: async () => ({ settings: null, rules: null }),
			canPush: async (_repo, user) => this.pushable.has(user),
			authorCanPush: async (ev) => {
				const mr = this.mergeRequests.get(this.key(ev));
				if (mr?.isFork) return false;
				return this.pushable.has(mr?.author ?? "alice");
			},
		};
	}

	ownComments(_ev: MrEvent): Published[] {
		const out: Published[] = [];
		for (const c of this.comments) {
			if (c.via !== "core" && c.via !== "draft") continue;
			const parsed = parseMarker(c.body);
			if (!parsed) continue;
			const closedBy = c.open ? undefined : c.resolvedBy === "bot" ? "bot" : "human";
			const p = publishedFromMarker(c.id, c.body, c.open, closedBy);
			if (!p) continue;
			if (p.kind === "finding" && !p.finding) continue;
			out.push({ ...p, kind: c.kind });
		}
		return out;
	}

	forgeComments(_ev: MrEvent): ForgeComment[] {
		return this.comments
			.filter((c) => c.via === "core" || c.via === "direct-http")
			.map((c) => ({
				id: c.id,
				thread: c.thread,
				author: c.author,
				body: c.body,
				createdAt: c.createdAt,
				url: c.url,
				path: c.path,
				line: c.line,
			}));
	}

	/** The only writer the core gets; it alone holds the token. */
	writer(token: string, crashAfter?: { n: number }): ForgeWriter {
		const tick = (): void => {
			if (crashAfter && --crashAfter.n === 0) throw new Error("crash after write");
		};
		return {
			comment: async (ev, c: { body: string; at: Target; edit?: string }) => {
				this.checkToken(token);
				if (c.edit) {
					const existing = this.comments.find((x) => x.id === c.edit);
					if (!existing) throw new Error(`comment ${c.edit} not found`);
					existing.body = c.body;
					this.writes++;
					tick();
					return existing.id;
				}
				this.writes++;
				const finding = c.at.kind === "finding" ? c.at.finding : undefined;
				const parsed = parseMarker(c.body);
				const kind = parsed ? "finding" : c.at.kind === "thread" ? "reply" : "summary";
				const full = this.record({
					thread: c.at.kind === "thread" ? c.at.thread : `t${this.seq + 1}`,
					author: "forge-bot",
					body: c.body,
					path: finding?.path,
					line: finding?.range.start,
					startLine: finding?.range.end,
					open: true,
					via: "core",
					kind: kind as Published["kind"],
				});
				tick();
				return full.id;
			},
			resolve: async (_ev, id) => {
				this.checkToken(token);
				const c = this.comments.find((x) => x.id === id);
				if (c) {
					c.open = false;
					c.resolvedBy = "bot";
				}
				this.writes++;
				tick();
			},
			status: async (_ev, s) => {
				this.checkToken(token);
				this.statuses.push(s);
				this.writes++;
				tick();
			},
			description: async (ev, text) => {
				this.checkToken(token);
				this.descriptions.set(this.key(ev), text);
				this.writes++;
				tick();
			},
			label: async (ev, at, change) => {
				this.checkToken(token);
				const key = at.kind === "issue" ? `issue#${at.issue}` : this.key(ev);
				const current = new Set(this.labels.get(key) ?? []);
				for (const label of change.add) {
					current.add(label);
					this.labelEvents.push({ key, label, actor: "forge-bot", action: "add" });
				}
				for (const label of change.remove) {
					current.delete(label);
					this.labelEvents.push({ key, label, actor: "forge-bot", action: "remove" });
				}
				this.labels.set(key, [...current]);
				this.writes++;
				tick();
			},
			push: async (_ev, p) => {
				this.checkToken(token);
				this.pushes.push(p);
				this.writes++;
				tick();
				return `refs/heads/${p.branch}`;
			},
			approve: async () => {
				this.checkToken(token);
				this.approvals++;
				this.writes++;
				tick();
			},
			merge: async () => {
				this.checkToken(token);
				this.merges++;
				this.writes++;
				tick();
			},
		};
	}

	serve(port: number): FakeServer {
		return Bun.serve({
			port,
			fetch: async (req) => {
				const auth = req.headers.get("authorization")?.replace("Bearer ", "");
				const body = (await req.json().catch(() => ({}))) as { body?: string; path?: string; line?: number };
				const op = new URL(req.url).pathname.slice(1);
				try {
					this.writeHttp(auth, op, body);
					return new Response("ok");
				} catch {
					return new Response("unauthorized", { status: 401 });
				}
			},
		});
	}
}
