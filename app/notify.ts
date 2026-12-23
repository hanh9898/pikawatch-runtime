import { appendFileSync } from "node:fs";

export interface NotifyChannel {
	kind: "slack" | "teams" | "webhook" | "file";
	url?: string;
	path?: string;
}

export interface NotifyMessage {
	title: string;
	text: string;
}

/** Sends a message to each channel. Slack gets { text }, Teams an Adaptive Card, file appends JSONL. */
export async function notify(channels: NotifyChannel[], message: NotifyMessage, fetcher: typeof fetch = fetch): Promise<void> {
	for (const channel of channels) {
		if (channel.kind === "slack" && channel.url) {
			await fetcher(channel.url, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ text: `*${message.title}*\n${message.text}` }),
			});
		} else if (channel.kind === "teams" && channel.url) {
			await fetcher(channel.url, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					type: "message",
					attachments: [
						{
							contentType: "application/vnd.microsoft.card.adaptive",
							content: {
								$type: "AdaptiveCard",
								version: "1.4",
								body: [
									{ type: "TextBlock", text: message.title, weight: "Bolder" },
									{ type: "TextBlock", text: message.text, wrap: true },
								],
							},
						},
					],
				}),
			});
		} else if (channel.kind === "webhook" && channel.url) {
			await fetcher(channel.url, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(message),
			});
		} else if (channel.kind === "file" && channel.path) {
			appendFileSync(channel.path, `${JSON.stringify({ ...message, ts: new Date().toISOString() })}\n`);
		}
	}
}
