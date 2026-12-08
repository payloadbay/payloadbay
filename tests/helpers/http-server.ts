import type { Server } from "node:http";

/**
 * Close a test server without waiting on keep-alive connections. A polling client keeps its
 * connection busy, so a plain `server.close()` can wait on it forever while the test that would
 * stop that client is itself waiting for the close.
 */
export function closeServer(server: Server) {
	return new Promise<void>((resolve) => {
		server.close(() => resolve());
		server.closeAllConnections();
	});
}
