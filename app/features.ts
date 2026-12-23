export type Stage = "experimental" | "stable" | "deprecated";

export interface Feature {
	stage: Stage;
	adr: number;
	/** `pikawatch init` writes this key as true. */
	initOn?: boolean;
}

/** Every feature key behind `features.<name>`. All start experimental and off by default. */
export const FEATURES: Record<string, Feature> = {
	commands: { stage: "experimental", adr: 42, initOn: true },
	tickets: { stage: "experimental", adr: 42, initOn: true },
	sections: { stage: "experimental", adr: 42, initOn: true },
	risk: { stage: "experimental", adr: 42, initOn: true },
	summary: { stage: "experimental", adr: 42, initOn: true },
	ciEvidence: { stage: "experimental", adr: 42, initOn: true },
	feedback: { stage: "experimental", adr: 42, initOn: true },
	transcript: { stage: "experimental", adr: 42, initOn: true },
	steward: { stage: "experimental", adr: 42 },
	describe: { stage: "experimental", adr: 42 },
	gate: { stage: "experimental", adr: 42 },
	refute: { stage: "experimental", adr: 42 },
	sinceLast: { stage: "experimental", adr: 42 },
	lineChanged: { stage: "experimental", adr: 42 },
	perCommit: { stage: "experimental", adr: 42 },
	backlog: { stage: "experimental", adr: 42 },
	schedules: { stage: "experimental", adr: 42 },
	orgSettings: { stage: "experimental", adr: 42 },
	directorySettings: { stage: "experimental", adr: 42 },
	contextRepos: { stage: "experimental", adr: 42 },
	secretProviders: { stage: "experimental", adr: 42 },
	triage: { stage: "experimental", adr: 42 },
	reproduce: { stage: "experimental", adr: 42 },
	mutation: { stage: "experimental", adr: 42 },
	calibration: { stage: "experimental", adr: 42 },
	rulesPreview: { stage: "experimental", adr: 42 },
	rulesMine: { stage: "experimental", adr: 42 },
	recurrence: { stage: "experimental", adr: 42 },
	conflicts: { stage: "experimental", adr: 42 },
	attest: { stage: "experimental", adr: 42 },
	labels: { stage: "experimental", adr: 42 },
	telemetry: { stage: "experimental", adr: 42 },
	stewardDocs: { stage: "experimental", adr: 42 },
	stewardRules: { stage: "experimental", adr: 42 },
	autonomy: { stage: "experimental", adr: 42 },
};

export function featureEnabled(config: Record<string, unknown>, name: string): boolean {
	const feature = FEATURES[name];
	if (!feature) return false;
	if (feature.stage === "stable") return config[`features.${name}`] !== false;
	return config[`features.${name}`] === true;
}

export function enabledFeatures(config: Record<string, unknown>): { name: string; stage: Stage }[] {
	return Object.keys(FEATURES)
		.filter((name) => featureEnabled(config, name))
		.map((name) => ({ name, stage: FEATURES[name].stage }));
}

export function initDefaults(): Record<string, boolean> {
	const out: Record<string, boolean> = {};
	for (const [name, feature] of Object.entries(FEATURES)) out[`features.${name}`] = feature.initOn === true;
	return out;
}
