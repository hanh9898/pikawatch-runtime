import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { reviewerEngine } from "../../adapters/engine/fake/reviewer.ts";
import { FakeForge } from "../../adapters/forge/fake.ts";
import { FileStore } from "../../adapters/store/file-cache.ts";
import { reconcile } from "../../core/reconcile.ts";
import type { Deps, MrEvent } from "../../core/types.ts";
import { dedupe } from "../../ext/dedupe.ts";
import { stale } from "../../ext/stale.ts";
import { verify } from "../../ext/verify.ts";

const TOKEN = "tok";
const POOL = ["const a = 1000;", "pad: 12px;", "// TODO later", "console.log(x)", "ok()", "fine()", "const b = 250;", "width: 40px;"];
const diffOf = (lines: number[]) =>
	`diff --git a/f.ts b/f.ts\n--- a/f.ts\n+++ b/f.ts\n@@ -1,0 +1,${lines.length} @@\n${lines.map((i) => `+${POOL[i]}`).join("\n")}\n`;

function makeDeps(forge: FakeForge, store: FileStore, paraphrase = false): Deps {
	return {
		reader: forge.reader(),
		writer: forge.writer(TOKEN),
		store,
		engine: reviewerEngine({ paraphrase }),
		hooks: [verify, dedupe, stale],
		context: { commits: [] },
		headFile: async () => null,
	};
}

const step = fc.record({
	lines: fc.uniqueArray(fc.integer({ min: 0, max: POOL.length - 1 }), { maxLength: 6 }),
	deliverAgo: fc.integer({ min: 0, max: 2 }),
	twice: fc.boolean(),
});

test("idempotent, no duplicates and no stale comments under duplicate and late events", async () => {
	await fc.assert(
		fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 6 }), async (steps) => {
			const forge = new FakeForge(TOKEN);
			const deps = makeDeps(forge, new FileStore(mkdtempSync(join(tmpdir(), "pikawatch-"))));
			const heads: MrEvent[] = [];
			for (const [i, s] of steps.entries()) {
				const ev: MrEvent = { repo: "r", mr: 1, head: `h${i}`, base: "b" };
				forge.diffs.set(ev.head, diffOf(s.lines));
				forge.setHead(ev, ev.head);
				heads.push(ev);
				const target = heads[Math.max(0, heads.length - 1 - s.deliverAgo)];
				await reconcile(target, deps);
				const before = forge.comments.length;
				if (s.twice) {
					await reconcile(target, deps);
					if (forge.comments.length !== before) return false;
				}
			}
			await reconcile(heads.at(-1) as MrEvent, deps);
			const diff = forge.diffs.get((heads.at(-1) as MrEvent).head) as string;
			const state = await deps.store.load(heads[0]);
			const open = state.published.filter((p) => p.open);
			const fps = open.map((p) => `${p.finding?.path}\0${p.finding?.evidence.trim()}`);
			if (new Set(fps).size !== fps.length) return false;
			if (open.some((p) => !diff.includes(p.finding?.evidence ?? ""))) return false;
			return true;
		}),
		{ numRuns: 40 },
	);
}, 120_000);

test("crash at any forge write then retry with an empty cache and a different paraphrase posts no duplicate", async () => {
	let duplicates = 0;
	let runs = 0;
	await fc.assert(
		fc.asyncProperty(fc.integer({ min: 1, max: 3 }), async (crashAt) => {
			runs++;
			const forge = new FakeForge(TOKEN);
			const ev: MrEvent = { repo: "r", mr: 1, head: "h0", base: "b" };
			forge.diffs.set(ev.head, diffOf([0, 1, 2, 3]));
			forge.setHead(ev, ev.head);
			try {
				await reconcile(ev, {
					...makeDeps(forge, new FileStore(mkdtempSync(join(tmpdir(), "pikawatch-"))), false),
					writer: forge.writer(TOKEN, { n: crashAt }),
				});
			} catch {
				// crash before the state save
			}
			await reconcile(ev, makeDeps(forge, new FileStore(mkdtempSync(join(tmpdir(), "pikawatch-"))), true));
			const open = forge.comments.filter((c) => c.open);
			const keys = open.map((c) => /<!-- pikawatch:(\w+) -->/.exec(c.body)?.[1] ?? c.id);
			duplicates += keys.length - new Set(keys).size;
			return true;
		}),
		{ numRuns: 9 },
	);
	console.log(JSON.stringify({ crashRuns: runs, duplicateCommentsAfterRetry: duplicates }));
	expect(duplicates).toBe(0);
}, 120_000);

test("an empty cache does not repost a comment a person closed, and reposts one the bot closed", async () => {
	const forge = new FakeForge(TOKEN);
	const ev: MrEvent = { repo: "r", mr: 1, head: "h0", base: "b" };
	forge.diffs.set(ev.head, diffOf([0, 1, 2]));
	forge.setHead(ev, ev.head);
	await reconcile(ev, makeDeps(forge, new FileStore(mkdtempSync(join(tmpdir(), "pikawatch-")))));
	const first = forge.comments.length;
	expect(first).toBeGreaterThan(0);

	// A person closes the first comment; a new head arrives on an empty cache.
	const humanClosed = forge.comments[0];
	humanClosed.open = false;
	humanClosed.resolvedBy = "alice";
	const ev2: MrEvent = { repo: "r", mr: 1, head: "h1", base: "b" };
	forge.diffs.set(ev2.head, diffOf([0, 1, 2]));
	forge.setHead(ev2, ev2.head);
	await reconcile(ev2, makeDeps(forge, new FileStore(mkdtempSync(join(tmpdir(), "pikawatch-")))));
	expect(forge.comments.filter((c) => c.body === humanClosed.body).length).toBe(1);

	// The bot closes a comment itself; when the same finding returns it is posted again.
	const botClosed = forge.comments.find((c) => c.open) as (typeof forge.comments)[number];
	botClosed.open = false;
	botClosed.resolvedBy = "bot";
	const ev3: MrEvent = { repo: "r", mr: 1, head: "h2", base: "b" };
	forge.diffs.set(ev3.head, diffOf([0, 1, 2]));
	forge.setHead(ev3, ev3.head);
	const before = forge.comments.length;
	await reconcile(ev3, makeDeps(forge, new FileStore(mkdtempSync(join(tmpdir(), "pikawatch-")))));
	expect(forge.comments.length).toBeGreaterThan(before);
});
