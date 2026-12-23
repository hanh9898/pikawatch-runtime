import { parseDiff } from "./diff.ts";
import { type EvidenceSources, findEvidence } from "./evidence.ts";
import { keyOf, markerDataOf, withMarker } from "./marker.ts";
import { loadRules } from "./rules.ts";
import type { Deps, Finding, HookCtx, Job, MrEvent, Outcome, Plan, Published } from "./types.ts";

export interface Dropped {
	finding: Finding;
	reason: "no-evidence" | "known";
}

export interface PublishResult {
	posted: Published[];
	resolved: string[];
	dropped: Dropped[];
}

/**
 * Combines the state cache with the forge. A cached key that is no longer on the forge was
 * deleted by a person, so it is never posted again. With markers off, only the cache is used.
 */
export function mergePublished(cached: Published[], onForge: Published[], marker: boolean): Published[] {
	if (!marker) return cached.map((p) => ({ ...p }));
	const byKey = new Map<string, Published>();
	for (const p of cached) byKey.set(p.key, { ...p });
	for (const p of onForge) {
		const cachedEntry = byKey.get(p.key);
		if (cachedEntry && !cachedEntry.open && cachedEntry.closedBy === "human") continue;
		byKey.set(p.key, { ...p, closedBy: p.open ? undefined : (p.closedBy ?? "human") });
	}
	for (const [key, p] of byKey) {
		if (p.open && !onForge.some((f) => f.key === key)) {
			byKey.set(key, { ...p, open: false, closedBy: "human" });
		}
	}
	return [...byKey.values()];
}

function sourcesOf(d: Deps, diff: string): EvidenceSources {
	return {
		diff,
		headFile: d.headFile,
		verify: d.context.verify,
		ciLog: d.context.ciLog,
		ciArtifacts: d.context.ciArtifacts,
	};
}

/**
 * Re-checks the evidence rule, then writes the plan through the forge writer.
 * Exported so ask, describe and lineChanged can publish without running the review engine.
 */
export async function publish(
	ev: MrEvent,
	plan: Plan,
	d: Deps,
	sources: EvidenceSources,
	options: { marker?: boolean; saveHead?: boolean } = {},
): Promise<PublishResult> {
	const marker = options.marker ?? d.marker !== false;
	const st = await d.store.load(ev);
	const onForge = marker ? await d.reader.ownComments(ev) : [];
	const published = mergePublished(st.published, onForge, marker);
	const dropped: Dropped[] = [];
	const posted: Published[] = [];
	const resolved: string[] = [];

	const save = async (head?: string) => {
		await d.store.save(ev, { lastHead: head ?? st.lastHead, published });
	};

	for (const f of plan.post) {
		if (!(await findEvidence(f, sources))) {
			dropped.push({ finding: f, reason: "no-evidence" });
			continue;
		}
		const key = keyOf(f);
		const existing = published.find((p) => p.key === key);
		if (existing && (existing.open || existing.closedBy === "human")) {
			dropped.push({ finding: f, reason: "known" });
			continue;
		}
		if (marker && onForge.some((p) => p.key === key && p.open)) {
			published.push({ ...(onForge.find((p) => p.key === key) as Published) });
			dropped.push({ finding: f, reason: "known" });
			continue;
		}
		const body = marker ? withMarker(f.body, key, markerDataOf(key, ev.head, f)) : f.body;
		const commentId = await d.writer.comment(ev, {
			body,
			at: { kind: "finding", finding: { path: f.path, range: f.range, scope: f.scope } },
		});
		const entry: Published = {
			key,
			kind: "finding",
			commentId,
			head: ev.head,
			open: true,
			finding: { path: f.path, range: f.range, scope: f.scope, evidence: f.evidence },
		};
		published.push(entry);
		posted.push(entry);
		if (!marker) await save();
	}

	for (const key of plan.resolve) {
		for (const p of published) {
			if (p.key !== key || !p.open) continue;
			await d.writer.resolve(ev, p.commentId);
			p.open = false;
			p.closedBy = "bot";
			resolved.push(key);
			if (!marker) await save();
		}
	}

	for (const reply of plan.replies ?? []) {
		await d.writer.comment(ev, { body: reply.body, at: { kind: "thread", thread: reply.thread } });
	}
	if (plan.description !== undefined) await d.writer.description(ev, plan.description);
	if (plan.status) {
		await d.writer.status(ev, { state: plan.status.state, text: plan.status.text, context: "pikawatch/gate" });
	}

	await save(options.saveHead ? ev.head : undefined);
	return { posted, resolved, dropped };
}

export async function reconcile(ev: MrEvent, d: Deps): Promise<Outcome> {
	if ((await d.reader.headOf(ev)) !== ev.head) return { skipped: "not-current-head" };
	const st = await d.store.load(ev);
	if (st.lastHead === ev.head && !d.force) return { skipped: "already-done" };

	const marker = d.marker !== false;
	const onForge = marker ? await d.reader.ownComments(ev) : [];
	const published = mergePublished(st.published, onForge, marker);

	const diff = await d.reader.diff(ev);
	const rulesPath = d.rulesPath ?? "AGENTS.md";
	const rules = await loadRules(
		d.reader,
		ev,
		parseDiff(diff).map((f) => f.path),
		{ packs: d.rulePacks, org: d.orgRules, rulesPath },
	);
	const job: Job = { mr: ev, diff, rules, ...d.context };
	const result = await d.engine(job);
	if (!("findings" in result)) throw new Error("review engine returned a patch, not findings");
	const sources = sourcesOf(d, diff);

	const dropped: Dropped[] = [];
	let findings: Finding[] = [];
	for (const f of result.findings) {
		if (await findEvidence(f, sources)) findings.push(f);
		else dropped.push({ finding: f, reason: "no-evidence" });
	}

	const ctx: HookCtx = { event: ev, diff, rules, published, resources: d.resources ?? {} };
	for (const h of d.hooks) if (h.afterEngine) findings = await h.afterEngine(findings, ctx);

	const openKeys = new Set(published.filter((p) => p.open).map((p) => p.key));
	const humanClosed = new Set(published.filter((p) => !p.open && p.closedBy === "human").map((p) => p.key));
	let plan: Plan = {
		post: findings.filter((f) => !openKeys.has(keyOf(f)) && !humanClosed.has(keyOf(f))),
		resolve: [],
	};
	for (const h of d.hooks) if (h.beforePublish) plan = await h.beforePublish(plan, ctx);

	const out = await publish(ev, plan, d, sources, { marker, saveHead: true });
	return { posted: out.posted, resolved: out.resolved, dropped: [...dropped, ...out.dropped] };
}
