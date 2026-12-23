import type { ForgeReader, MrEvent } from "../core/types.ts";

export interface FeedbackRecord {
	key: string;
	up: number;
	down: number;
	negative: boolean;
	replies: string[];
	open: boolean;
}

/** Measures real feedback on bot comments: reactions, negative replies, and closed without a line change. */
export async function collectFeedback(
	reader: ForgeReader,
	ev: MrEvent,
	negativeWords: string[],
	changedLines: string[],
): Promise<FeedbackRecord[]> {
	const out: FeedbackRecord[] = [];
	for (const item of await reader.feedback(ev)) {
		const negativeReply = item.replies.some((reply) =>
			negativeWords.some((word) => reply.trim().toLowerCase().startsWith(word.toLowerCase())),
		);
		out.push({
			key: item.key,
			up: item.up,
			down: item.down,
			negative: negativeReply || item.down > item.up || (!item.open && changedLines.length === 0),
			replies: item.replies,
			open: item.open,
		});
	}
	return out;
}
