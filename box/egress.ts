// Allowlisting egress proxy. Speaks HTTP CONNECT and plain HTTP; the forge host is always blocked.
export interface EgressOptions {
	allowlist: string[];
	blockedHosts?: string[];
	port?: number;
	socketPath?: string;
	log?: (line: string) => void;
}

export interface EgressProxy {
	port: number;
	socketPath?: string;
	stop(): void;
}

interface ClientSocket {
	write(data: Uint8Array): number | boolean;
	end(): void;
	close(): void;
}

interface UpstreamSocket {
	write(data: Uint8Array): number | boolean;
	end(): void;
}

interface ClientState {
	buffer: Uint8Array;
	connected: boolean;
}

function headerEnd(buffer: Uint8Array): number {
	for (let i = 0; i + 3 < buffer.length; i++) {
		if (buffer[i] === 13 && buffer[i + 1] === 10 && buffer[i + 2] === 13 && buffer[i + 3] === 10) return i + 4;
	}
	return -1;
}

function parseRequest(buffer: Uint8Array): { host: string; port: number; connect: boolean } | null {
	const text = new TextDecoder().decode(buffer);
	const end = text.indexOf("\r\n\r\n");
	if (end < 0) return null;
	const head = text.slice(0, end);
	const firstLine = head.split("\r\n")[0] ?? "";
	const parts = firstLine.split(" ");
	if (parts[0] === "CONNECT" && parts[1]) {
		const [host, port] = parts[1].split(":");
		return { host, port: Number(port ?? 443), connect: true };
	}
	const match = /^https?:\/\/([^/:]+)(?::(\d+))?/i.exec(parts[1] ?? "");
	if (!match) return null;
	return { host: match[1], port: Number(match[2] ?? 80), connect: false };
}

export function startEgressProxy(options: EgressOptions): EgressProxy {
	const allow = new Set(options.allowlist.map((h) => h.toLowerCase()));
	const blocked = new Set((options.blockedHosts ?? []).map((h) => h.toLowerCase()));
	const log = options.log ?? (() => {});
	let port = options.port ?? 0;
	let socketPath = options.socketPath;
	const states = new Map<object, ClientState>();
	const upstreams = new Map<object, UpstreamSocket>();

	const handle = (socket: ClientSocket & object, chunk: Uint8Array): void => {
		const state = states.get(socket);
		if (!state) return;
		state.buffer = new Uint8Array([...state.buffer, ...chunk]);
		if (state.connected) return;
		const parsed = parseRequest(state.buffer);
		if (!parsed) {
			if (state.buffer.length > 64 * 1024) socket.close();
			return;
		}
		const host = parsed.host.toLowerCase();
		if (blocked.has(host) || !allow.has(host)) {
			log(`egress blocked: ${host}`);
			socket.write(new TextEncoder().encode("HTTP/1.1 403 Forbidden\r\n\r\n"));
			socket.end();
			return;
		}
		state.connected = true;
		Bun.connect({
			hostname: parsed.host,
			port: parsed.port,
			socket: {
				open(upstream) {
					upstreams.set(socket, upstream as unknown as UpstreamSocket);
					if (parsed.connect) {
						socket.write(new TextEncoder().encode("HTTP/1.1 200 Connection Established\r\n\r\n"));
						const rest = state.buffer.slice(headerEnd(state.buffer));
						if (rest.length) upstream.write(rest);
					} else {
						upstream.write(state.buffer);
					}
				},
				data(_upstream, data) {
					socket.write(data);
				},
				close() {
					socket.end();
				},
				error() {
					socket.end();
				},
			},
		});
	};

	const handlers = {
		open(socket: object) {
			states.set(socket, { buffer: new Uint8Array(), connected: false });
		},
		data(socket: object, data: Uint8Array) {
			handle(socket as ClientSocket & object, data);
		},
		close(socket: object) {
			states.delete(socket);
			upstreams.get(socket)?.end();
			upstreams.delete(socket);
		},
		error(socket: object) {
			states.delete(socket);
		},
	};

	const server = socketPath
		? Bun.listen({ unix: socketPath, socket: handlers as never })
		: Bun.listen({ hostname: "127.0.0.1", port, socket: handlers as never });
	if (!socketPath) port = (server as unknown as { port: number }).port;
	return {
		port,
		socketPath,
		stop() {
			server.stop(true);
			socketPath = undefined;
		},
	};
}
