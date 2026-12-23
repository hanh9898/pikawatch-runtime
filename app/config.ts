import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SCHEMA_DIR } from "../schema/index.ts";

export class ConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "config";
	}
}

export type RunMode = "local" | "watch" | "ci" | "webhook";
export type TrustLevel = "operator" | "external";
export type ConfigLayerName = "operator" | "org" | "project" | "directory";

export interface OptionSpec {
	description: string;
	default: unknown;
	"x-adr": number;
	"x-layer": "operator" | "repo";
	type?: string;
}

export interface LoadedConfig {
	values: Record<string, unknown>;
	sources: Record<string, string>;
	layers: { name: ConfigLayerName; source: string; keys: string[] }[];
	log: string[];
}

export interface AuthFile {
	forges?: Record<string, { token?: string }>;
	engines?: Record<string, { type: "env" | "login"; env?: Record<string, string> }>;
	tickets?: { backlog?: { apiKey?: string; host?: string } };
	webhook?: { secret?: string };
	notify?: Record<string, unknown>;
	secrets?: Record<string, string>;
}

export function settingsSchema(): Record<string, OptionSpec> {
	const raw = JSON.parse(readFileSync(join(SCHEMA_DIR, "settings.json"), "utf8")) as {
		properties: Record<string, OptionSpec>;
	};
	return raw.properties;
}

export function defaults(): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [key, spec] of Object.entries(settingsSchema())) out[key] = structuredClone(spec.default);
	return out;
}

/** Strips `//` line comments outside strings so settings files may be commented. */
export function parseJsonc(text: string): unknown {
	let out = "";
	let inString = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === '"' && text[i - 1] !== "\\") inString = !inString;
		if (!inString && c === "/" && text[i + 1] === "/") {
			while (i < text.length && text[i] !== "\n") i++;
			out += "\n";
			continue;
		}
		out += c;
	}
	return JSON.parse(out);
}

export function configDir(): string {
	return join(homedir(), ".config", "pikawatch");
}

export function stateDir(): string {
	return join(homedir(), ".local", "state", "pikawatch");
}

export function cacheDir(): string {
	return join(homedir(), ".cache", "pikawatch");
}

export function readSettingsFile(path: string): Record<string, unknown> {
	if (!existsSync(path)) return {};
	try {
		const parsed = parseJsonc(readFileSync(path, "utf8"));
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
		return parsed as Record<string, unknown>;
	} catch (error) {
		throw new ConfigError(`cannot parse ${path}: ${String(error)}`);
	}
}

export interface MergeInput {
	name: ConfigLayerName;
	source: string;
	values: Record<string, unknown>;
}

/**
 * Merges config layers in order. Keys marked operator-only are ignored from repo layers and
 * logged once. `risk.sensitivePaths` accumulates across layers. Unknown keys are an error.
 */
export function mergeLayers(inputs: MergeInput[]): LoadedConfig {
	const schema = settingsSchema();
	const values = defaults();
	const sources: Record<string, string> = {};
	for (const key of Object.keys(schema)) sources[key] = "default";
	const log: string[] = [];
	const layers: LoadedConfig["layers"] = [];

	for (const input of inputs) {
		const accepted: string[] = [];
		for (const [key, value] of Object.entries(input.values)) {
			const spec = schema[key];
			if (!spec) throw new ConfigError(`unknown key ${key} in ${input.source}`);
			if (spec["x-layer"] === "operator" && input.name !== "operator") {
				log.push(`ignored operator-only key ${key} from ${input.source}`);
				continue;
			}
			if (key === "commands.callers" && input.name !== "operator" && value === "anyone") {
				log.push(`ignored commands.callers=anyone from ${input.source}`);
				continue;
			}
			if (key === "risk.sensitivePaths") {
				const previous = (values[key] as string[] | undefined) ?? [];
				values[key] = [...new Set([...previous, ...((value as string[] | undefined) ?? [])])];
			} else {
				values[key] = value;
			}
			sources[key] = input.source;
			accepted.push(key);
		}
		layers.push({ name: input.name, source: input.source, keys: accepted });
	}
	return { values, sources, layers, log };
}

export function loadOperatorConfig(env: Record<string, string | undefined>): MergeInput {
	const path = env.PIKAWATCH_SETTINGS ?? join(configDir(), "settings.json");
	return { name: "operator", source: path, values: readSettingsFile(path) };
}

/** Reads auth.json; refuses a file readable by group or others. */
export function loadAuth(env: Record<string, string | undefined>): AuthFile {
	const path = env.PIKAWATCH_AUTH ?? join(configDir(), "auth.json");
	if (!existsSync(path)) return {};
	const mode = statSync(path).mode & 0o777;
	if (mode & 0o077) throw new ConfigError(`auth.json at ${path} has mode ${mode.toString(8)}; expected 600`);
	return JSON.parse(readFileSync(path, "utf8")) as AuthFile;
}

export function trustLevel(mode: RunMode): TrustLevel {
	return mode === "local" || mode === "watch" ? "operator" : "external";
}

export function forgeToken(auth: AuthFile, host: string): string {
	const token = auth.forges?.[host]?.token ?? auth.forges?.default?.token;
	if (!token) throw new ConfigError(`no forge token for ${host} in auth.json`);
	return token;
}
