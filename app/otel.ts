import type { LogEntry } from "./log.ts";

export type OtelExporter = "none" | "console" | "otlp" | "prometheus";

export interface Span {
	name: string;
	startTimeUnixNano: string;
	endTimeUnixNano: string;
	attributes: { key: string; value: { stringValue?: string; intValue?: string } }[];
}

/** Builds one span per logged run. The merge request URL is attached only when includeMrUrl is true. */
export function spansFromLog(entries: LogEntry[], includeMrUrl: boolean): Span[] {
	return entries.map((entry, index) => {
		const ts = Date.parse(entry.ts ?? new Date().toISOString());
		const event = entry.event as { event?: { repo?: string; mr?: number } } | undefined;
		const attributes: Span["attributes"] = [
			{ key: "engine", value: { stringValue: String(entry.engine ?? "unknown") } },
			{ key: "sandbox", value: { stringValue: String(entry.sandbox ?? "unknown") } },
			{ key: "posted", value: { intValue: String((entry.decisions as { posted?: number }[] | undefined)?.[0]?.posted ?? 0) } },
		];
		if (includeMrUrl && event?.event?.repo && event.event.mr !== undefined) {
			attributes.push({ key: "mr.url", value: { stringValue: `https://forge/${event.event.repo}/${event.event.mr}` } });
		}
		return {
			name: `pikawatch.run.${entry.engine ?? "run"}`,
			startTimeUnixNano: String(ts * 1_000_000),
			endTimeUnixNano: String((ts + 1) * 1_000_000),
			attributes,
			traceId: String(index + 1).padStart(32, "0"),
		};
	});
}

/** OTLP JSON payload for /v1/traces. */
export function otlpPayload(spans: Span[]): object {
	return {
		resourceSpans: [
			{
				resource: { attributes: [{ key: "service.name", value: { stringValue: "pikawatch" } }] },
				scopeSpans: [{ scope: { name: "pikawatch" }, spans }],
			},
		],
	};
}

export async function exportOtel(
	exporter: OtelExporter,
	entries: LogEntry[],
	options: { includeMrUrl: boolean; endpoint?: string | null; fetcher?: typeof fetch; log?: (line: string) => void },
): Promise<void> {
	if (exporter === "none") return;
	const spans = spansFromLog(entries, options.includeMrUrl);
	if (exporter === "console") {
		(options.log ?? (() => {}))(JSON.stringify(otlpPayload(spans)));
		return;
	}
	if (exporter === "otlp" && options.endpoint) {
		const fetcher = options.fetcher ?? fetch;
		await fetcher(`${options.endpoint.replace(/\/$/, "")}/v1/traces`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(otlpPayload(spans)),
		});
	}
}

/** Prometheus text exposition of run counts per engine. */
export function prometheusMetrics(entries: LogEntry[]): string {
	const counts = new Map<string, number>();
	for (const entry of entries) {
		const engine = String(entry.engine ?? "unknown");
		counts.set(engine, (counts.get(engine) ?? 0) + 1);
	}
	const lines = ["# HELP pikawatch_runs_total Runs per engine", "# TYPE pikawatch_runs_total counter"];
	for (const [engine, count] of counts) lines.push(`pikawatch_runs_total{engine="${engine}"} ${count}`);
	return `${lines.join("\n")}\n`;
}
