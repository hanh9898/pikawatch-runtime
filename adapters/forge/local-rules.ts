import { readFileSync } from "node:fs";
import type { ForgeReader } from "../../core/types.ts";

/**
 * Wraps a reader so `defaultBranchFile` returns a local file for the rules path.
 * Used only by `pikawatch review --rules <file>` at the operator trust level.
 */
export function withLocalRules(reader: ForgeReader, file: string, rulesPath = "AGENTS.md"): ForgeReader {
	const text = readFileSync(file, "utf8");
	return {
		...reader,
		defaultBranchFile: async (repo, path) => (path === rulesPath ? text : reader.defaultBranchFile(repo, path)),
	};
}
