import { normalizeQuote } from "../core/evidence.ts";
import type { CommandOutput, Hooks } from "../core/types.ts";

/** Notes the source in the comment when the quote came from a verify command or CI output. */
export const source: Hooks = {
	name: "source",
	afterEngine(findings, ctx) {
		const verify = (ctx.resources.verify as CommandOutput[] | undefined) ?? [];
		const ciLog = ctx.resources.ciLog as string | undefined;
		const artifacts = (ctx.resources.ciArtifacts as Record<string, string> | undefined) ?? {};
		return findings.map((f) => {
			const quote = normalizeQuote(f.evidence);
			if (!quote) return f;
			for (const v of verify) {
				if (normalizeQuote(v.output).includes(quote)) {
					return { ...f, body: `${f.body}\n\nSource: verify command \`${v.name}\`` };
				}
			}
			if (ciLog && normalizeQuote(ciLog).includes(quote)) {
				return { ...f, body: `${f.body}\n\nSource: CI log` };
			}
			for (const [name, content] of Object.entries(artifacts)) {
				if (normalizeQuote(content).includes(quote)) {
					return { ...f, body: `${f.body}\n\nSource: CI artifact \`${name}\`` };
				}
			}
			return f;
		});
	},
};
