import { createHmac, timingSafeEqual } from "node:crypto";
import type { ForgeReader } from "../../core/types.ts";
import type { TriggerEvent } from "../types.ts";

export interface TargetRef {
	forge: "github" | "gitlab";
	host?: string;
	repo: string;
	mr: number;
}

/** Parses a forge link, `owner/repo#n`, or `group/project!n`. */
export function parseTarget(text: string): TargetRef | null {
	const github = /^https?:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(text);
	if (github) return { forge: "github", repo: github[1], mr: Number(github[2]) };
	const gitlab = /^https?:\/\/([^/]+)\/(.+?)\/-\/merge_requests\/(\d+)/.exec(text);
	if (gitlab) return { forge: "gitlab", host: gitlab[1], repo: gitlab[2], mr: Number(gitlab[3]) };
	const hash = /^([^/\s]+\/[^#\s]+)#(\d+)$/.exec(text);
	if (hash) return { forge: "github", repo: hash[1], mr: Number(hash[2]) };
	const bang = /^([^!\s]+\/[^!\s]+)!(\d+)$/.exec(text);
	if (bang) return { forge: "gitlab", repo: bang[1], mr: Number(bang[2]) };
	return null;
}

/** Builds a trigger event for a manual review. Head and base are re-read from the forge later. */
export function cliTrigger(target: TargetRef, head = "", base = "", actor = "operator"): TriggerEvent {
	return { kind: "mr", event: { repo: target.repo, mr: target.mr, head, base }, action: "push", actor };
}

export interface CiEnv {
	[key: string]: string | undefined;
}

/** Maps CI environment variables to a trigger event. Unsupported sources return `{ unsupported }`. */
export function ciTrigger(env: CiEnv, readFile: (path: string) => string): TriggerEvent | { unsupported: string } {
	if (env.GITHUB_EVENT_NAME && env.GITHUB_EVENT_PATH) {
		const payload = JSON.parse(readFile(env.GITHUB_EVENT_PATH)) as {
			pull_request?: { number: number; head: { sha: string }; base: { sha: string } };
			repository?: { full_name: string };
			issue?: { number: number; pull_request?: unknown };
			comment?: { id: number; body: string; user: { login: string } };
		};
		const repo = payload.repository?.full_name ?? env.GITHUB_REPOSITORY ?? "";
		if (env.GITHUB_EVENT_NAME === "pull_request" && payload.pull_request) {
			const pr = payload.pull_request;
			const action = env.GITHUB_EVENT_ACTION === "opened" ? "opened" : env.GITHUB_EVENT_ACTION === "reopened" ? "reopened" : "push";
			return {
				kind: "mr",
				event: { repo, mr: pr.number, head: pr.head.sha, base: pr.base.sha },
				action,
				actor: env.GITHUB_ACTOR ?? "ci",
			};
		}
		if (env.GITHUB_EVENT_NAME === "issue_comment" && payload.issue?.pull_request && payload.comment) {
			return {
				kind: "command",
				event: { repo, mr: payload.issue.number, head: "", base: "" },
				commentId: String(payload.comment.id),
				thread: String(payload.comment.id),
				author: payload.comment.user.login,
				text: payload.comment.body,
			};
		}
		if (env.GITHUB_EVENT_NAME === "issues" && payload.issue) {
			return { kind: "issue", repo, issue: payload.issue.number, actor: env.GITHUB_ACTOR ?? "ci" };
		}
		if (env.GITHUB_EVENT_NAME === "schedule") return { kind: "schedule", task: "remind" };
		return { unsupported: env.GITHUB_EVENT_NAME };
	}
	if (env.GITLAB_CI) {
		const source = env.CI_PIPELINE_SOURCE ?? "";
		const repo = env.CI_PROJECT_PATH ?? "";
		const mr = Number(env.CI_MERGE_REQUEST_IID ?? 0);
		if (source === "merge_request_event" && mr) {
			return {
				kind: "mr",
				event: { repo, mr, head: env.CI_COMMIT_SHA ?? "", base: env.CI_MERGE_REQUEST_TARGET_BRANCH_SHA ?? "" },
				action: "push",
				actor: env.GITLAB_USER_LOGIN ?? "ci",
			};
		}
		if (source === "schedule") return { kind: "schedule", task: "remind" };
		return { unsupported: source || "gitlab" };
	}
	return { unsupported: "unknown" };
}

export function signGithub(body: string, secret: string): string {
	return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

export function verifyGithub(body: string, signature: string | null, secret: string): boolean {
	if (!signature || !signature.startsWith("sha256=")) return false;
	const expected = Buffer.from(signGithub(body, secret));
	const given = Buffer.from(signature);
	return expected.length === given.length && timingSafeEqual(expected, given);
}

export function verifyGitlab(token: string | null, secret: string): boolean {
	if (!token) return false;
	const expected = Buffer.from(secret);
	const given = Buffer.from(token);
	return expected.length === given.length && timingSafeEqual(expected, given);
}

export interface WebhookPayload {
	event: string;
	body: string;
	headers: Record<string, string | null>;
}

/** Parses a verified GitHub webhook body into a trigger event. */
export function githubWebhook(event: string, payload: unknown, actorFallback = "github"): TriggerEvent | null {
	const data = payload as {
		action?: string;
		repository?: { full_name: string };
		pull_request?: { number: number; head: { sha: string }; base: { sha: string }; user: { login: string } };
		issue?: { number: number; pull_request?: unknown };
		comment?: { id: number; body: string; user: { login: string } };
	};
	const repo = data.repository?.full_name ?? "";
	if (event === "pull_request" && data.pull_request) {
		const action =
			data.action === "opened"
				? "opened"
				: data.action === "reopened"
					? "reopened"
					: data.action === "ready_for_review"
						? "readyForReview"
						: "push";
		return {
			kind: "mr",
			event: { repo, mr: data.pull_request.number, head: data.pull_request.head.sha, base: data.pull_request.base.sha },
			action,
			actor: data.pull_request.user.login,
		};
	}
	if (event === "issue_comment" && data.issue?.pull_request && data.comment) {
		return {
			kind: "command",
			event: { repo, mr: data.issue.number, head: "", base: "" },
			commentId: String(data.comment.id),
			thread: String(data.comment.id),
			author: data.comment.user.login,
			text: data.comment.body,
		};
	}
	if (event === "issues" && data.issue) {
		return { kind: "issue", repo, issue: data.issue.number, actor: actorFallback };
	}
	return null;
}

/** Parses a verified GitLab webhook body. An update without oldrev is not a push and is ignored. */
export function gitlabWebhook(event: string, payload: unknown): TriggerEvent | null {
	const data = payload as {
		object_kind?: string;
		project?: { path_with_namespace: string };
		object_attributes?: {
			iid?: number;
			action?: string;
			oldrev?: string;
			last_commit?: { id: string };
			target_branch?: string;
			note?: string;
			author_id?: number;
		};
		user?: { username: string };
		merge_request?: { iid: number; last_commit?: { id: string } };
	};
	const repo = data.project?.path_with_namespace ?? "";
	if (event === "merge_request" || data.object_kind === "merge_request") {
		const attrs = data.object_attributes;
		if (!attrs?.iid) return null;
		const action =
			attrs.action === "open"
				? "opened"
				: attrs.action === "reopen"
					? "reopened"
					: attrs.action === "update" && attrs.oldrev
						? "push"
						: null;
		if (!action) return null;
		return {
			kind: "mr",
			event: { repo, mr: attrs.iid, head: attrs.last_commit?.id ?? "", base: "" },
			action,
			actor: data.user?.username ?? "gitlab",
		};
	}
	if (event === "note" || data.object_kind === "note") {
		const mr = data.merge_request?.iid;
		const attrs = data.object_attributes;
		if (!mr || !attrs?.note) return null;
		return {
			kind: "command",
			event: { repo, mr, head: "", base: "" },
			commentId: `${mr}-${attrs.note.length}`,
			thread: String(mr),
			author: data.user?.username ?? "gitlab",
			text: attrs.note,
		};
	}
	return null;
}

export interface WatchState {
	heads: Record<string, string>;
	comments: Record<string, string>;
}

/** Polls assigned merge requests and emits an event when a head or a comment is new. */
export async function pollWatch(reader: ForgeReader, state: WatchState): Promise<{ events: TriggerEvent[]; next: WatchState }> {
	const next: WatchState = { heads: { ...state.heads }, comments: { ...state.comments } };
	const events: TriggerEvent[] = [];
	for (const ev of await reader.assignedMrs()) {
		const key = `${ev.repo}#${ev.mr}`;
		const head = await reader.headOf(ev);
		if (head && state.heads[key] !== head) {
			next.heads[key] = head;
			events.push({ kind: "mr", event: { ...ev, head }, action: "push", actor: "watch" });
		}
		const comments = await reader.comments({ ...ev, head });
		const seen = new Set((state.comments[key] ?? "").split(",").filter(Boolean));
		const fresh = comments.filter((c) => !seen.has(c.id));
		if (fresh.length) {
			next.comments[key] = [...seen, ...fresh.map((c) => c.id)].join(",");
			for (const c of fresh) {
				events.push({
					kind: "command",
					event: { ...ev, head },
					commentId: c.id,
					thread: c.thread,
					author: c.author,
					text: c.body,
					path: c.path,
					line: c.line,
				});
			}
		}
	}
	return { events, next };
}
