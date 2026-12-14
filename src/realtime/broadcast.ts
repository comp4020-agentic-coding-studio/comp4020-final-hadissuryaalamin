import type { WebSocket } from "ws";

// In-memory registry of connected, authenticated WebSocket clients. No
// Fastify/HTTP dependency so it stays unit-testable without a running server.

export interface RealtimeEvent {
  type: string;
  payload?: unknown;
}

const clients = new Map<WebSocket, number | null>();

/** Adds a socket to the registry, optionally tied to its user; removes it automatically on close/error. */
export function registerClient(socket: WebSocket, userId: number | null = null): void {
  clients.set(socket, userId);
  const remove = () => {
    clients.delete(socket);
  };
  socket.on("close", remove);
  socket.on("error", remove);
}

/** Closes and unregisters every socket belonging to `userId`, for account deletion and sign-out. */
export function disconnectUser(userId: number): void {
  for (const [socket, owner] of [...clients]) {
    if (owner !== userId) continue;
    clients.delete(socket);
    try {
      socket.close();
    } catch {
      /* A socket that cannot be closed is simply forgotten. */
    }
  }
}

/** Sends `event` as JSON to every open socket. Dead sockets are pruned, never thrown. */
export function broadcast(event: RealtimeEvent): void {
  const message = JSON.stringify(event);
  for (const socket of [...clients.keys()]) {
    // 1 === WebSocket.OPEN
    if (socket.readyState !== 1) continue;
    try {
      socket.send(message);
    } catch {
      clients.delete(socket);
    }
  }
}
