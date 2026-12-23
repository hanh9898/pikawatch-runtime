import { createHash } from "node:crypto";
import type { Finding, Hooks } from "../core/types.ts";

/** Calibration: drops findings whose ext.confidence is below review.minConfidence. */
export function calibrationHook(minConfidence: number | null | undefined): Hooks {
	return {
		name: "calibration",
		afterEngine(findings) {
			if (minConfidence === null || minConfidence === undefined) return findings;
			return findings.filter((f) => {
				const confidence = f.ext?.confidence;
				return typeof confidence !== "number" || confidence >= minConfidence;
			});
		},
	};
}

/** Fingerprint for recurrence: rule id plus the normalized code line. */
export function recurrenceFingerprint(f: Finding): string {
	const rule = String(f.ext?.rule ?? "");
	const normalized = f.evidence
		.split("\n")
		.map((line) => line.trim().replace(/\s+/g, " "))
		.join("\n");
	return createHash("sha256").update(`${rule}\0${normalized}`).digest("hex").slice(0, 16);
}

export interface FixedRecord {
	fingerprint: string;
	mr: number;
}

/** Annotates findings that match a previously fixed issue recorded in the audit log. */
export function annotateRecurrence(findings: Finding[], fixed: FixedRecord[]): Finding[] {
	return findings.map((f) => {
		const fingerprint = recurrenceFingerprint(f);
		const match = fixed.find((r) => r.fingerprint === fingerprint);
		if (!match) return f;
		return { ...f, body: `${f.body}\n\nThis issue was fixed before in !${match.mr}.` };
	});
}
