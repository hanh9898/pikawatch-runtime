import { globMatch, parseDiff } from "../core/diff.ts";
import type { Finding, ForgeWriter, MrEvent } from "../core/types.ts";

export type AutonomyLevel = "off" | "push" | "approve" | "merge";
export type SandboxIsolation = "isolated" | "user" | "shared-login" | "none";

export interface GateInput {
	ev: MrEvent;
	diff: string;
	level: AutonomyLevel;
	config: Record<string, unknown>;
	authorCanPush: boolean;
	isFork: boolean;
	checks: { name: string; required: boolean; state: "pending" | "success" | "failure" }[];
	verifyOk: boolean;
	patchKeepsVerify: boolean;
	openFindings: Finding[];
	secondEngineOk: boolean | null;
	/** risk.sensitivePaths merged across every config layer. */
	sensitivePaths: string[];
	/** risk.sensitivePaths from the operator config only. */
	operatorSensitivePaths: string[];
	evalSetOk?: boolean;
	defaultBranchPipelineRed?: boolean;
}

export interface Gate {
	name: string;
	ok: boolean;
	detail: string;
}

export interface GateResult {
	gates: Gate[];
	ok: boolean;
}

const SEVERITY_ORDER = ["info", "minor", "major", "critical", "blocker"];

/** Autonomy runs only with the feature on, a level other than off, a bot identity and an isolated sandbox. */
export function autonomyActive(config: Record<string, unknown>, identity: "bot" | "personal", sandbox: SandboxIsolation): boolean {
	if (config["features.autonomy"] !== true) return false;
	if (((config["autonomy.level"] as string) ?? "off") === "off") return false;
	if (identity !== "bot") return false;
	return sandbox === "isolated";
}

/** The six gates of ADR-43. Missing data is red; every gate must pass. */
export function gates(input: GateInput): GateResult {
	const level = input.level;
	const blockSeverity = (input.config["autonomy.blockSeverity"] as string) ?? "major";
	const threshold = SEVERITY_ORDER.indexOf(blockSeverity);
	const blocking = input.openFindings.filter((f) => {
		const severity = String(f.ext?.severity ?? "major");
		return SEVERITY_ORDER.indexOf(severity) >= threshold;
	});
	const requiredChecks = input.checks.filter((c) => c.required);
	const checksOk = requiredChecks.length > 0 && requiredChecks.every((c) => c.state === "success");
	const sensitivePolicy = (input.config["autonomy.sensitivePaths"] as string) ?? "block";
	const touchedSensitive = parseDiff(input.diff).some((file) => input.sensitivePaths.some((glob) => globMatch(glob, file.path)));
	const operatorSensitiveEmpty = input.operatorSensitivePaths.length === 0;
	const secondEngineNeeded = input.config["autonomy.secondEngine"] !== false;
	const rulesMode = (input.config["autonomy.rules"] as string) ?? "human";
	const rulesOk = rulesMode === "human" || (Boolean(input.config["autonomy.evalSet"]) && input.evalSetOk === true);

	const list: Gate[] = [
		{
			name: "author",
			ok: input.authorCanPush && !input.isFork,
			detail: input.authorCanPush && !input.isFork ? "author can push and not a fork" : "author cannot push or fork",
		},
		{
			name: "checks",
			ok: checksOk,
			detail: checksOk ? "required checks green" : "required checks missing or not green",
		},
		{
			name: "verify",
			ok: input.verifyOk && input.patchKeepsVerify,
			detail: input.verifyOk && input.patchKeepsVerify ? "verify green" : "verify failed or patch breaks it",
		},
		{
			name: "findings",
			ok: blocking.length === 0,
			detail: blocking.length === 0 ? "no blocking finding" : `${blocking.length} finding(s) at ${blockSeverity} or above`,
		},
		{
			name: "secondEngine",
			ok: secondEngineNeeded ? input.secondEngineOk === true : true,
			detail: secondEngineNeeded
				? input.secondEngineOk === true
					? "second engine agrees"
					: "second engine missing or disagrees"
				: "second engine off",
		},
		{
			name: "sensitive",
			ok: !operatorSensitiveEmpty && !(touchedSensitive && sensitivePolicy === "block"),
			detail: operatorSensitiveEmpty
				? "operator risk.sensitivePaths is empty"
				: touchedSensitive && sensitivePolicy === "block"
					? "diff touches a sensitive path"
					: "sensitive paths clear",
		},
		{
			name: "rules",
			ok: rulesOk,
			detail: rulesOk ? "rules mode allowed" : "gated rules need autonomy.evalSet and a passing eval",
		},
	];
	if (level === "off") {
		list.push({ name: "level", ok: false, detail: "autonomy level is off" });
	}
	return { gates: list, ok: list.every((g) => g.ok) };
}

export interface WriterGrant {
	ev: MrEvent;
	head: string;
	level: AutonomyLevel;
	result: GateResult;
	defaultBranch: string;
	isProtected(branch: string): Promise<boolean>;
}

/**
 * Wraps the base writer so push, approve and merge exist only on a writer granted by gates,
 * for exactly one head. The base writer itself never exposes those verbs to extensions.
 */
export function gatedWriter(
	base: Pick<ForgeWriter, "push" | "approve" | "merge">,
	grant: WriterGrant,
): Pick<ForgeWriter, "push" | "approve" | "merge"> {
	const refuse = (verb: string, ev: MrEvent): void => {
		if (ev.head !== grant.head) throw new Error(`autonomy refused ${verb}: head changed`);
		if (!grant.result.ok) throw new Error(`autonomy refused ${verb}: gates are red`);
	};
	return {
		push: async (ev, p) => {
			refuse("push", ev);
			if (grant.level === "off") throw new Error("autonomy refused push: level off");
			if (p.branch === grant.defaultBranch) throw new Error("autonomy refused push: default branch");
			if (await grant.isProtected(p.branch)) throw new Error("autonomy refused push: protected branch");
			return base.push(ev, p);
		},
		approve: async (ev) => {
			refuse("approve", ev);
			if (grant.level !== "approve" && grant.level !== "merge") throw new Error("autonomy refused approve: level too low");
			return base.approve(ev);
		},
		merge: async (ev) => {
			refuse("merge", ev);
			if (grant.level !== "merge") throw new Error("autonomy refused merge: level too low");
			return base.merge(ev);
		},
	};
}

/** After an automatic merge makes the default branch pipeline red, push a revert commit and open a revert merge request. */
export async function revertAfterMerge(
	writer: Pick<ForgeWriter, "push">,
	ev: MrEvent,
	commit: string,
	_defaultBranch: string,
): Promise<string> {
	const patch = [
		`diff --git a/.pikawatch-revert b/.pikawatch-revert`,
		`--- a/.pikawatch-revert`,
		`+++ b/.pikawatch-revert`,
		`@@ -0,0 +1,1 @@`,
		`+revert ${commit}`,
		"",
	].join("\n");
	const branch = `pikawatch/revert-${ev.mr}-${Date.now()}`;
	return writer.push(ev, {
		patch,
		branch,
		message: `Revert "${commit}"`,
		openMr: { title: `Revert "${commit}"`, body: `Default branch pipeline is red after merging #${ev.mr}.` },
	});
}
