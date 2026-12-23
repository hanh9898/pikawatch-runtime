export interface AttestationStatement {
	_type: "https://in-toto.io/Statement/v1";
	subject: { name: string; digest: { gitCommit: string } }[];
	predicateType: "https://in-toto.io/attestation/svr/v0.2";
	predicate: {
		verifier: {
			id: string;
			policies: { name: string; digest: { sha256: string } }[];
			version?: string;
		};
		timeCreated: string;
		properties: { name: string; value: string }[];
	};
}

export interface AttestInput {
	repo: string;
	head: string;
	rulesDigest: string;
	configDigest: string;
	engine: string;
	engineVersion: string;
	time?: Date;
}

/** Builds an in-toto Statement v1 with the Simple Verification Result predicate. */
export function buildAttestation(input: AttestInput): AttestationStatement {
	return {
		_type: "https://in-toto.io/Statement/v1",
		subject: [{ name: `${input.repo}@${input.head}`, digest: { gitCommit: input.head } }],
		predicateType: "https://in-toto.io/attestation/svr/v0.2",
		predicate: {
			verifier: {
				id: "https://github.com/hanh9898/pikawatch",
				policies: [
					{ name: "rules", digest: { sha256: input.rulesDigest } },
					{ name: "config", digest: { sha256: input.configDigest } },
				],
				version: "0.1.0",
			},
			timeCreated: (input.time ?? new Date()).toISOString(),
			properties: [
				{ name: "engine", value: input.engine },
				{ name: "engineVersion", value: input.engineVersion },
			],
		},
	};
}
