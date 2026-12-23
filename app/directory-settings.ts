import type { ForgeReader, MrEvent } from "../core/types.ts";
import { parseJsonc } from "./config.ts";

/** Keys a directory settings file may set. Anything else is dropped and logged. */
export const DIRECTORY_KEYS = [
	"ignore.paths",
	"review.instructions",
	"review.pathInstructions",
	"review.sections",
	"risk.sensitivePaths",
] as const;

/** Reads `.pikawatch/settings.json` per changed directory from the default branch. */
export async function loadDirectorySettings(
	reader: Pick<ForgeReader, "defaultBranchFile">,
	ev: MrEvent,
	paths: string[],
	enabled: boolean,
	log: (line: string) => void,
): Promise<Record<string, unknown>> {
	if (!enabled) return {};
	const dirs = new Set<string>();
	for (const path of paths) {
		const parts = path.split("/");
		parts.pop();
		let current = "";
		for (const part of parts) {
			current = current ? `${current}/${part}` : part;
			dirs.add(current);
		}
	}
	const merged: Record<string, unknown> = {};
	for (const dir of [...dirs].sort()) {
		const text = await reader.defaultBranchFile(ev.repo, `${dir}/.pikawatch/settings.json`);
		if (!text) continue;
		let values: Record<string, unknown>;
		try {
			values = parseJsonc(text) as Record<string, unknown>;
		} catch {
			log(`ignored unreadable directory settings in ${dir}`);
			continue;
		}
		for (const [key, value] of Object.entries(values)) {
			if (!(DIRECTORY_KEYS as readonly string[]).includes(key)) {
				log(`ignored key ${key} from ${dir}/.pikawatch/settings.json`);
				continue;
			}
			if (key === "risk.sensitivePaths") {
				merged[key] = [...((merged[key] as string[] | undefined) ?? []), ...((value as string[]) ?? [])];
			} else {
				merged[key] = value;
			}
		}
	}
	return merged;
}
