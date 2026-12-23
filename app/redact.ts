const PATTERNS: RegExp[] = [
	/gh[pousr]_[A-Za-z0-9]{20,}/g,
	/glpat-[A-Za-z0-9_-]{20,}/g,
	/sk-[A-Za-z0-9_-]{20,}/g,
	/Bearer\s+[A-Za-z0-9._-]{10,}/g,
];

/** Replaces every known secret and common token shape with [REDACTED]. */
export function redact(text: string, secrets: string[] = []): string {
	let out = text;
	for (const secret of secrets) {
		if (!secret || secret.length < 4) continue;
		out = out.split(secret).join("[REDACTED]");
	}
	for (const pattern of PATTERNS) out = out.replace(pattern, "[REDACTED]");
	return out;
}

export function redactObject(value: unknown, secrets: string[] = []): unknown {
	if (typeof value === "string") return redact(value, secrets);
	if (Array.isArray(value)) return value.map((v) => redactObject(v, secrets));
	if (value && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = redactObject(v, secrets);
		return out;
	}
	return value;
}
