import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { configDir, type LoadedConfig, stateDir } from "./config.ts";
import { FEATURES } from "./features.ts";
import { AuditLog, type LogEntry } from "./log.ts";

export interface DoctorReport {
	engine: string;
	engineVersion: string;
	verified: boolean;
	sandbox: string;
	tokenPermissions: string;
	falsePositiveRate: number;
	suggestedMinConfidence: number | null;
	totalTokens: number;
	deprecatedFeatures: string[];
	unverifiedEngineDraft: boolean;
}

/** Reads verified.json shipped with the engine adapters. */
export function verifiedEngines(): Record<string, string[]> {
	const file = join(import.meta.dir, "..", "adapters", "engine", "verified.json");
	if (!existsSync(file)) return {};
	const parsed = JSON.parse(readFileSync(file, "utf8")) as { engines?: Record<string, string[]> };
	return parsed.engines ?? {};
}

export function doctorReport(options: {
	config: LoadedConfig;
	engine: string;
	engineVersion: string;
	sandbox: string;
	logDir?: string;
}): DoctorReport {
	const verified = verifiedEngines();
	const versions = verified[options.engine] ?? [];
	const isVerified = versions.includes(options.engineVersion);
	const authPath = join(configDir(), "auth.json");
	let tokenPermissions = "missing";
	if (existsSync(authPath)) {
		const mode = statSync(authPath).mode & 0o777;
		tokenPermissions = (mode & 0o077) === 0 ? "0600 ok" : `too open (${mode.toString(8)})`;
	}
	const audit = new AuditLog(options.logDir ?? join(stateDir(), "logs"));
	const entries = audit.readAll();
	let tokens = 0;
	let negative = 0;
	let total = 0;
	for (const entry of entries as (LogEntry & { feedback?: { negative: boolean }[] })[]) {
		if (entry.usage) tokens += entry.usage.input + entry.usage.output;
		for (const item of entry.feedback ?? []) {
			total++;
			if (item.negative) negative++;
		}
	}
	const cfg = options.config.values as Record<string, unknown>;
	const deprecatedFeatures = Object.entries(FEATURES)
		.filter(([name, f]) => f.stage === "deprecated" && cfg[`features.${name}`] === true)
		.map(([name]) => name);
	return {
		engine: options.engine,
		engineVersion: options.engineVersion,
		verified: isVerified,
		sandbox: options.sandbox,
		tokenPermissions,
		falsePositiveRate: total ? negative / total : 0,
		suggestedMinConfidence: total ? suggestThreshold(negative, total) : null,
		totalTokens: tokens,
		deprecatedFeatures,
		unverifiedEngineDraft: !isVerified,
	};
}

/** Lowest confidence threshold whose false positive rate stays at or below 25%. */
export function suggestThreshold(negative: number, total: number): number {
	if (total === 0) return 0;
	const rate = negative / total;
	if (rate <= 0.25) return 0;
	return Math.min(0.95, Number((rate - 0.25).toFixed(2)));
}

export function formatDoctor(report: DoctorReport): string {
	return [
		`engine: ${report.engine} ${report.engineVersion} (${report.verified ? "verified" : "unverified, draft mode"})`,
		`sandbox: ${report.sandbox}`,
		`auth.json: ${report.tokenPermissions}`,
		`real false positive rate: ${(report.falsePositiveRate * 100).toFixed(1)}%`,
		`total tokens: ${report.totalTokens}`,
		...(report.deprecatedFeatures.length ? [`deprecated features on: ${report.deprecatedFeatures.join(", ")}`] : []),
	].join("\n");
}
