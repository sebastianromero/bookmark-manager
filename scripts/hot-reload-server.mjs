import { WebSocketServer } from "ws";

const HOST = "127.0.0.1";
const DEFAULT_PORT = 8080;

export function startHotReloadServer(port = DEFAULT_PORT) {
  const clients = new Set();
  const wss = new WebSocketServer({ port, host: HOST });

  wss.on("connection", (socket) => {
    clients.add(socket);

    socket.on("message", (data) => {
      const message = data.toString();
      for (const client of clients) {
        if (client !== socket && client.readyState === 1) {
          client.send(message);
        }
      }
    });

    socket.on("close", () => clients.delete(socket));
    socket.on("error", () => {});
  });

  wss.on("listening", () => {
    console.log(`[chrome-hot-reload] Listening on ws://${HOST}:${port}`);
  });

  wss.on("error", (error) => {
    if (error.code === "EADDRINUSE") {
      console.error(
        `[chrome-hot-reload] Port ${port} is in use. Run: lsof -ti:${port} | xargs kill`,
      );
    } else {
      console.error("[chrome-hot-reload]", error);
    }
  });

  return {
    broadcast(message) {
      for (const client of clients) {
        if (client.readyState === 1) client.send(message);
      }
    },
    close() {
      for (const client of clients) clients.delete(client);
      wss.close();
    },
  };
}
