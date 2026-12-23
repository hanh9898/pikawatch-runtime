import type { ForgeReader, MrEvent } from "../core/types.ts";
import { type MergeInput, parseJsonc } from "./config.ts";

/** Loads organization settings and rules from orgSettingsRepo when the feature is on. */
export async function loadOrgSettings(
	reader: Pick<ForgeReader, "orgSettings">,
	ev: MrEvent,
	enabled: boolean,
	log: (line: string) => void,
): Promise<{ layer?: MergeInput; rules: string | null }> {
	if (!enabled) return { rules: null };
	try {
		const data = await reader.orgSettings(ev.repo);
		if (!data.settings) return { rules: data.rules };
		const values = parseJsonc(data.settings) as Record<string, unknown>;
		return { layer: { name: "org", source: "org settings", values }, rules: data.rules };
	} catch (error) {
		log(`organization settings unavailable: ${String(error)}`);
		return { rules: null };
	}
}
