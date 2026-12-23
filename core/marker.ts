import { createHash } from "node:crypto";
import type { Finding, Published, Scope } from "./types.ts";

export interface MarkerData {
	v: 1;
	k: string;
	h: string;
	p: string;
	s: number;
	e: number;
	c: Scope;
	q: string;
}

/** Stable key: first 16 hex characters of sha256(path, line range, body). */
export function keyOf(f: Pick<Finding, "path" | "range" | "body">): string {
	return createHash("sha256").update(`${f.path}\0${f.range.start}-${f.range.end}\0${f.body}`).digest("hex").slice(0, 16);
}

export function markerDataOf(key: string, head: string, f: Pick<Finding, "path" | "range" | "scope" | "evidence">): MarkerData {
	return {
		v: 1,
		k: key,
		h: head,
		p: f.path,
		s: f.range.start,
		e: f.range.end,
		c: f.scope,
		q: f.evidence.slice(0, 2000),
	};
}

export function withMarker(body: string, key: string, data?: MarkerData): string {
	let out = `${body}\n<!-- pikawatch:${key} -->`;
	if (data) out += `\n<!-- pikawatch-data:${Buffer.from(JSON.stringify(data), "utf8").toString("base64url")} -->`;
	return out;
}

export interface ParsedMarker {
	key: string;
	data?: MarkerData;
}

/** Reads the markers only when they sit at the end of the body. */
export function parseMarker(body: string): ParsedMarker | null {
	let rest = body.replace(/\s+$/, "");
	let data: MarkerData | undefined;
	const dataMatch = /<!-- pikawatch-data:([A-Za-z0-9_-]+) -->$/.exec(rest);
	if (dataMatch) {
		try {
			const parsed = JSON.parse(Buffer.from(dataMatch[1], "base64url").toString("utf8")) as MarkerData;
			if (parsed && parsed.v === 1 && typeof parsed.k === "string") data = parsed;
		} catch {
			data = undefined;
		}
		rest = rest.slice(0, dataMatch.index).replace(/\s+$/, "");
	}
	const keyMatch = /<!-- pikawatch:([A-Za-z0-9_-]+) -->$/.exec(rest);
	if (!keyMatch) return null;
	return { key: keyMatch[1], data };
}

export function publishedFromMarker(commentId: string, body: string, open: boolean, closedBy?: "bot" | "human"): Published | null {
	const parsed = parseMarker(body);
	if (!parsed) return null;
	const data = parsed.data;
	const published: Published = {
		key: parsed.key,
		kind: "finding",
		commentId,
		head: data?.h ?? "",
		open,
		closedBy,
	};
	if (data) {
		published.finding = {
			path: data.p,
			range: { start: data.s, end: data.e },
			scope: data.c,
			evidence: data.q,
		};
	}
	return published;
}

const START = "<!-- pikawatch:description:start -->";
const END = "<!-- pikawatch:description:end -->";

/** Replaces only the region between the description markers; anything outside is untouched. */
export function mergeDescription(current: string, text: string): string {
	const starts = current.split(START).length - 1;
	const ends = current.split(END).length - 1;
	if (starts === 0 && ends === 0) {
		const prefix = current.trimEnd();
		const region = `${START}\n${text}\n${END}`;
		return prefix ? `${prefix}\n\n${region}` : region;
	}
	if (starts !== 1 || ends !== 1) throw new Error("description markers are unbalanced");
	const startAt = current.indexOf(START);
	const endAt = current.indexOf(END);
	if (endAt < startAt) throw new Error("description markers are out of order");
	return `${current.slice(0, startAt + START.length)}\n${text}\n${current.slice(endAt)}`;
}
