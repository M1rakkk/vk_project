function channelName(roomId) {
  return `lobby:${roomId}`
}

function gameChannelName(roomId) {
  return `game:${roomId}`
}

export function createLobbyNotifier() {
  let io = null

  function attach(socketServer) {
    io = socketServer
  }

  function detach() {
    io = null
  }

  function subscribe(socket, room) {
    if (
      socket.data.subscribedRoomId === room.id &&
      socket.data.subscribedRoomCode === room.code
    ) {
      return
    }

    unsubscribe(socket)
    socket.join(channelName(room.id))
    socket.data.subscribedRoomId = room.id
    socket.data.subscribedRoomCode = room.code
  }

  function unsubscribe(socket) {
    if (!socket.data.subscribedRoomId) {
      return
    }

    socket.leave(channelName(socket.data.subscribedRoomId))
    delete socket.data.subscribedRoomId
    delete socket.data.subscribedRoomCode
  }

  function subscribeGame(socket, room) {
    if (
      socket.data.subscribedGameRoomId === room.id &&
      socket.data.subscribedGameRoomCode === room.code
    ) {
      return
    }

    unsubscribeGame(socket)
    socket.join(gameChannelName(room.id))
    socket.data.subscribedGameRoomId = room.id
    socket.data.subscribedGameRoomCode = room.code
  }

  function unsubscribeGame(socket) {
    if (!socket.data.subscribedGameRoomId) {
      return
    }

    socket.leave(gameChannelName(socket.data.subscribedGameRoomId))
    delete socket.data.subscribedGameRoomId
    delete socket.data.subscribedGameRoomCode
  }

  function notifyChanged({ code, reason, roomId }) {
    io?.to(channelName(roomId)).emit("lobby:changed", {
      code,
      reason,
    })
  }

  function notifyCancelled({ code, roomId }) {
    io?.to(channelName(roomId)).emit("lobby:cancelled", { code })
  }

  function notifyStarted({ code, roomId }) {
    io?.to(channelName(roomId)).emit("lobby:started", { code })
  }

  function notifyQuestionChanged({ code, roomId }) {
    io?.to(gameChannelName(roomId)).emit("game:question_changed", {
      code,
    })
  }

  function notifyQuestionExpired({ code, roomId }) {
    io?.to(gameChannelName(roomId)).emit("game:question_expired", {
      code,
    })
  }

  function notifyGameFinished({ code, roomId }) {
    io?.to(gameChannelName(roomId)).emit("game:finished", { code })
  }

  function removeParticipantAccess({ code, roomId, userId }) {
    if (!io) {
      return
    }

    for (const socket of io.sockets.sockets.values()) {
      if (
        socket.data.userId === userId &&
        socket.data.subscribedRoomId === roomId
      ) {
        socket.emit("lobby:access_lost", { code })
        unsubscribe(socket)
      }
    }
  }

  return {
    attach,
    detach,
    notifyCancelled,
    notifyChanged,
    notifyGameFinished,
    notifyQuestionChanged,
    notifyQuestionExpired,
    notifyStarted,
    removeParticipantAccess,
    subscribe,
    subscribeGame,
    unsubscribe,
    unsubscribeGame,
  }
}

export function createNoopLobbyNotifier() {
  return {
    attach() {},
    detach() {},
    notifyCancelled() {},
    notifyChanged() {},
    notifyGameFinished() {},
    notifyQuestionChanged() {},
    notifyQuestionExpired() {},
    notifyStarted() {},
    removeParticipantAccess() {},
    subscribe() {},
    subscribeGame() {},
    unsubscribe() {},
    unsubscribeGame() {},
  }
}
