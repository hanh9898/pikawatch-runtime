import { createHash, createHmac } from "node:crypto";
import type { AuthFile } from "./config.ts";

export type SecretProviderName = "file" | "env" | "vault" | "aws" | "gcp";

export interface SecretOptions {
	provider: SecretProviderName;
	map: Record<string, string>;
	auth: AuthFile;
	fetch?: typeof fetch;
	env?: Record<string, string | undefined>;
}

export class SecretError extends Error {
	constructor(
		readonly provider: string,
		readonly key: string,
		message: string,
	) {
		super(`${provider} secret ${key}: ${message}`);
		this.name = "secret-error";
	}
}

async function vaultSecret(ref: string, env: Record<string, string | undefined>, fetcher: typeof fetch): Promise<string> {
	const [pathPart, key] = ref.split("#");
	if (!pathPart || !key) throw new Error("expected mount/path#key");
	const addr = env.VAULT_ADDR ?? "http://127.0.0.1:8200";
	const token = env.VAULT_TOKEN ?? "";
	const response = await fetcher(`${addr}/v1/${pathPart}`, { headers: { "X-Vault-Token": token } });
	if (!response.ok) throw new Error(`vault returned ${response.status}`);
	const body = (await response.json()) as { data?: { data?: Record<string, unknown> } };
	const value = body.data?.data?.[key];
	if (typeof value !== "string") throw new Error(`key ${key} missing`);
	return value;
}

function hmac(key: Buffer | string, data: string): Buffer {
	return createHmac("sha256", key).update(data).digest();
}

/** AWS SigV4 signed GetSecretValue call, implemented with node:crypto. */
export async function awsSecret(ref: string, env: Record<string, string | undefined>, fetcher: typeof fetch): Promise<string> {
	const region = env.AWS_REGION ?? "us-east-1";
	const accessKey = env.AWS_ACCESS_KEY_ID ?? "";
	const secretKey = env.AWS_SECRET_ACCESS_KEY ?? "";
	const service = "secretsmanager";
	const host = `${service}.${region}.amazonaws.com`;
	const now = new Date();
	const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
	const dateStamp = amzDate.slice(0, 8);
	const target = JSON.stringify({ SecretId: ref });
	const canonicalRequest = [
		"POST",
		"/",
		"",
		`content-type:application/x-amz-json-1.1\nhost:${host}\nx-amz-date:${amzDate}\nx-amz-target:secretsmanager.GetSecretValue\n`,
		"content-type;host;x-amz-date;x-amz-target",
		createHash("sha256").update(target).digest("hex"),
	].join("\n");
	const scope = `${dateStamp}/${region}/${service}/aws4_request`;
	const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, createHash("sha256").update(canonicalRequest).digest("hex")].join("\n");
	const signingKey = hmac(hmac(hmac(hmac(`AWS4${secretKey}`, dateStamp), region), service), "aws4_request");
	const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");
	const authorization = `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=content-type;host;x-amz-date;x-amz-target, Signature=${signature}`;
	const response = await fetcher(`https://${host}/`, {
		method: "POST",
		headers: {
			"content-type": "application/x-amz-json-1.1",
			"x-amz-date": amzDate,
			"x-amz-target": "secretsmanager.GetSecretValue",
			authorization,
		},
		body: target,
	});
	if (!response.ok) throw new Error(`aws returned ${response.status}`);
	const body = (await response.json()) as { SecretString?: string };
	if (!body.SecretString) throw new Error("SecretString missing");
	return body.SecretString;
}

/** GCP Secret Manager access using the metadata server or a service account token. */
export async function gcpSecret(ref: string, env: Record<string, string | undefined>, fetcher: typeof fetch): Promise<string> {
	const token = env.GCP_ACCESS_TOKEN ?? "";
	if (!token) throw new Error("no GCP access token or metadata credentials");
	const response = await fetcher(`https://secretmanager.googleapis.com/v1/${ref}:access`, {
		headers: { Authorization: `Bearer ${token}` },
	});
	if (!response.ok) throw new Error(`gcp returned ${response.status}`);
	const body = (await response.json()) as { payload?: { data?: string } };
	if (!body.payload?.data) throw new Error("payload missing");
	return Buffer.from(body.payload.data, "base64").toString("utf8");
}

/** Resolves every mapped secret. A missing secret stops the run and names provider and key, never the value. */
export async function resolveSecrets(options: SecretOptions): Promise<Record<string, string>> {
	const fetcher = options.fetch ?? fetch;
	const env = options.env ?? {};
	const out: Record<string, string> = {};
	for (const [key, ref] of Object.entries(options.map)) {
		try {
			let value: string | undefined;
			if (options.provider === "file") value = options.auth.secrets?.[ref] ?? options.auth.secrets?.[key];
			else if (options.provider === "env") value = env[ref];
			else if (options.provider === "vault") value = await vaultSecret(ref, env, fetcher);
			else if (options.provider === "aws") value = await awsSecret(ref, env, fetcher);
			else if (options.provider === "gcp") value = await gcpSecret(ref, env, fetcher);
			if (!value) throw new Error("not found");
			out[key] = value;
		} catch (error) {
			throw new SecretError(options.provider, key, (error as Error).message);
		}
	}
	return out;
}
