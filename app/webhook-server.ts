import { githubWebhook, gitlabWebhook, verifyGithub, verifyGitlab } from "../adapters/trigger/index.ts";
import type { TriggerEvent } from "../adapters/types.ts";

export interface WebhookOptions {
	host: string;
	port: number;
	maxBodyBytes: number;
	concurrency: number;
	secrets: { github?: string; gitlab?: string };
	onEvent: (event: TriggerEvent) => Promise<void>;
	log?: (line: string) => void;
}

export interface WebhookServer {
	port: number;
	stop(): void;
}

interface QueueEntry {
	events: TriggerEvent[];
	running: boolean;
}

/** HTTP webhook receiver. Verifies every request, answers 202, then queues per repo#mr. */
export function startWebhookServer(options: WebhookOptions): WebhookServer {
	if (!options.secrets.github && !options.secrets.gitlab) {
		throw new Error("no webhook secret configured; refusing to start");
	}
	const log = options.log ?? (() => {});
	const queues = new Map<string, QueueEntry>();
	let active = 0;

	const keyOf = (event: TriggerEvent): string => {
		if ("event" in event) return `${event.event.repo}#${event.event.mr}`;
		if (event.kind === "issue") return `${event.repo}#issue-${event.issue}`;
		return "schedule";
	};

	const drain = () => {
		if (active >= options.concurrency) return;
		for (const [key, entry] of queues) {
			if (entry.running || entry.events.length === 0) continue;
			const event = entry.events.shift() as TriggerEvent;
			entry.running = true;
			active++;
			void options
				.onEvent(event)
				.catch((error) => log(`webhook run failed for ${key}: ${String(error)}`))
				.finally(() => {
					entry.running = false;
					active--;
					if (entry.events.length === 0) queues.delete(key);
					drain();
				});
			return;
		}
	};

	const enqueue = (event: TriggerEvent) => {
		const key = keyOf(event);
		const entry = queues.get(key) ?? { events: [], running: false };
		entry.events.push(event);
		queues.set(key, entry);
		drain();
	};

	const server = Bun.serve({
		hostname: options.host,
		port: options.port,
		async fetch(req) {
			const url = new URL(req.url);
			if (url.pathname === "/healthz") return new Response("ok");
			if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
			const body = await req.text();
			if (Buffer.byteLength(body, "utf8") > options.maxBodyBytes) return new Response("too large", { status: 413 });

			if (url.pathname === "/webhook/github") {
				const secret = options.secrets.github;
				if (!secret) return new Response("not configured", { status: 404 });
				if (!verifyGithub(body, req.headers.get("x-hub-signature-256"), secret)) {
					return new Response("unauthorized", { status: 401 });
				}
				const event = req.headers.get("x-github-event") ?? "";
				const payload = JSON.parse(body) as unknown;
				const trigger = githubWebhook(event, payload);
				if (!trigger) return new Response("ignored", { status: 202 });
				enqueue(trigger);
				return new Response("accepted", { status: 202 });
			}

			if (url.pathname === "/webhook/gitlab") {
				const secret = options.secrets.gitlab;
				if (!secret) return new Response("not configured", { status: 404 });
				if (!verifyGitlab(req.headers.get("x-gitlab-token"), secret)) {
					return new Response("unauthorized", { status: 401 });
				}
				const event = req.headers.get("x-gitlab-event") ?? "";
				const payload = JSON.parse(body) as unknown;
				const trigger = gitlabWebhook(event, payload);
				if (!trigger) return new Response("ignored", { status: 202 });
				enqueue(trigger);
				return new Response("accepted", { status: 202 });
			}
			return new Response("not found", { status: 404 });
		},
	});

	return {
		port: server.port ?? options.port,
		stop() {
			server.stop(true);
		},
	};
}
