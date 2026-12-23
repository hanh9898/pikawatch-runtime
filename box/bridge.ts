// Runs inside the Linux sandbox: forwards 127.0.0.1:18080 to the proxy unix socket.
const socketPath = process.argv[2] ?? "/pikawatch-proxy.sock";
const listenPort = Number(process.argv[3] ?? 18080);

const server = Bun.listen({
	hostname: "127.0.0.1",
	port: listenPort,
	socket: {
		open(client) {
			Bun.connect({
				unix: socketPath,
				socket: {
					data(_up, data) {
						client.write(data);
					},
					close() {
						client.end();
					},
					open(up) {
						upstreams.set(client, up);
					},
				},
			});
		},
		data(client, data) {
			upstreams.get(client)?.write(data);
		},
		close(client) {
			upstreams.get(client)?.end();
		},
	},
});

const upstreams = new WeakMap<object, { write(data: Uint8Array): void; end(): void }>();
void server;
