import { createHash } from "node:crypto";
import type { Finding } from "../core/types.ts";

const LEVEL: Record<string, string> = {
	info: "note",
	minor: "note",
	major: "warning",
	critical: "error",
	blocker: "error",
};

/** SARIF 2.1.0 log with partialFingerprints for each finding. */
export function sarifLog(findings: Finding[], toolVersion = "0.1.0-dev.0"): object {
	return {
		$schema: "https://json.schemastore.org/sarif-2.1.0.json",
		version: "2.1.0",
		runs: [
			{
				tool: {
					driver: {
						name: "pikawatch",
						version: toolVersion,
						rules: [...new Set(findings.map((f) => String(f.ext?.rule ?? "pikawatch")))].map((id) => ({ id })),
					},
				},
				results: findings.map((finding) => {
					const rule = String(finding.ext?.rule ?? "pikawatch");
					const fingerprint = createHash("sha256")
						.update(`${finding.path}\0${finding.range.start}\0${finding.evidence.trim()}`)
						.digest("hex");
					return {
						ruleId: rule,
						level: LEVEL[String(finding.ext?.severity ?? "major")] ?? "warning",
						message: { text: finding.body },
						locations: [
							{
								physicalLocation: {
									artifactLocation: { uri: finding.path },
									region: { startLine: finding.range.start, endLine: finding.range.end },
								},
							},
						],
						partialFingerprints: { pikawatchFingerprint: fingerprint },
					};
				}),
			},
		],
	};
}
