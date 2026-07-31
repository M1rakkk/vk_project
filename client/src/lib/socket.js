import { io } from "socket.io-client"

export function createLobbySocket() {
  return io({
    autoConnect: false,
    reconnection: true,
    reconnectionDelay: 750,
    reconnectionDelayMax: 4000,
    transports: ["websocket", "polling"],
    withCredentials: true,
  })
}
