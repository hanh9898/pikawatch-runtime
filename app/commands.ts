import { createHash } from "node:crypto";
import type { ForgeReader, MrEvent } from "../core/types.ts";

export interface ParsedCommand {
	name: "review" | "ask" | "describe" | "config" | "help";
	rest: string;
}

/** Parses `<prefix> <command>` at the start of a line. */
export function parseCommand(text: string, prefix: string): ParsedCommand | null {
	const line = text
		.split("\n")
		.map((l) => l.trim())
		.find((l) => l.startsWith(prefix));
	if (!line) return null;
	const rest = line.slice(prefix.length).trim();
	const [name, ...tail] = rest.split(/\s+/);
	if (!name) return null;
	if (!["review", "ask", "describe", "config", "help"].includes(name)) return null;
	return { name: name as ParsedCommand["name"], rest: tail.join(" ") };
}

export interface CallerContext {
	callers: string | string[];
	author: string;
	canPush: boolean;
	operator: boolean;
}

/** Decides whether a comment author may run a command. */
export async function callerAllowed(context: CallerContext, canPush: (user: string) => Promise<boolean>): Promise<boolean> {
	const { callers } = context;
	if (Array.isArray(callers)) return callers.includes(context.author);
	if (callers === "anyone") return context.operator || context.author.length > 0;
	if (callers === "operator") return context.operator;
	if (callers === "push") return context.canPush || (await canPush(context.author));
	return false;
}

/** Stable reply key from the command comment id, so a duplicate event never answers twice. */
export function replyKey(commentId: string): string {
	return `reply-${createHash("sha256").update(commentId).digest("hex").slice(0, 12)}`;
}

/** Counts how many commands have been answered on one merge request (reads the forge markers). */
export async function commandsUsed(reader: ForgeReader, ev: MrEvent): Promise<number> {
	const own = await reader.ownComments(ev);
	return own.filter((p) => p.key.startsWith("reply-")).length;
}

/** Builds the text history for `ask` when there is no engine session to resume. */
export async function askHistory(reader: ForgeReader, ev: MrEvent, thread: string): Promise<string> {
	const comments = await reader.comments(ev);
	return comments
		.filter((c) => c.thread === thread)
		.map((c) => `${c.author}: ${c.body}`)
		.join("\n");
}
