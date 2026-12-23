import type { ForgeReader, MrEvent } from "../core/types.ts";

export interface Ticket {
	key: string;
	title: string;
	body: string;
	status: string;
	comments: string[];
}

export interface BacklogOptions {
	host: string;
	apiKey: string;
}

/** Reads one Backlog.com issue and its comments. Never prints the API key. */
export async function fetchBacklogTicket(key: string, options: BacklogOptions): Promise<Ticket> {
	const base = `https://${options.host}/api/v2`;
	const headers = { "Backlog-API-Key": options.apiKey };
	const issueRes = await fetch(`${base}/issues/${encodeURIComponent(key)}`, { headers });
	if (!issueRes.ok) throw new Error(`backlog issue ${key} failed: ${issueRes.status}`);
	const issue = (await issueRes.json()) as { summary?: string; description?: string; status?: { name?: string } };
	const commentsRes = await fetch(`${base}/issues/${encodeURIComponent(key)}/comments`, { headers });
	const comments = commentsRes.ok ? ((await commentsRes.json()) as { content?: string }[]).map((c) => c.content ?? "") : [];
	return {
		key,
		title: issue.summary ?? "",
		body: issue.description ?? "",
		status: issue.status?.name ?? "",
		comments,
	};
}

/** Finds ticket keys like PROJ-123 in titles, descriptions, branch names and commit messages. */
export function findTicketKeys(texts: string[], projects: string[]): string[] {
	const keys = new Set<string>();
	const pattern = projects.length ? new RegExp(`\\b(${projects.join("|")})-\\d+\\b`, "g") : /\b[A-Z][A-Z0-9]{1,9}-\d+\b/g;
	for (const text of texts) {
		for (const match of text.matchAll(pattern)) keys.add(match[0]);
	}
	return [...keys];
}

/** Collects tickets from the forge and, when enabled, from Backlog.com. */
export async function loadTickets(
	reader: ForgeReader,
	ev: MrEvent,
	options: { sources: string[]; backlog?: BacklogOptions; texts?: string[]; projects?: string[] },
): Promise<Ticket[]> {
	const out: Ticket[] = [];
	if (options.sources.includes("forge")) {
		for (const issue of await reader.linkedIssues(ev)) {
			out.push({ key: issue.key, title: issue.title, body: issue.body, status: issue.status, comments: issue.comments });
		}
	}
	if (options.sources.includes("backlog") && options.backlog) {
		for (const key of findTicketKeys(options.texts ?? [], options.projects ?? [])) {
			out.push(await fetchBacklogTicket(key, options.backlog));
		}
	}
	return out;
}

export function ticketsAsText(tickets: Ticket[]): string {
	return tickets.map((t) => `## ${t.key} ${t.title} (${t.status})\n${t.body}\n${t.comments.join("\n")}`).join("\n\n");
}
