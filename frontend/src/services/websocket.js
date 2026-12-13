
import { Client } from "@stomp/stompjs";
import SockJS from "sockjs-client";

let stompClient = null;
let activeRoomId = null;
let pendingMessages = [];

const API_URL = (
    import.meta.env.VITE_API_URL ||
    "http://localhost:8080"
).replace(/\/$/, "");

export const connectWebSocket = (
    roomId,
    token,
    onVideoReceived,
    onChatReceived,
    onConnected
) => {
    disconnectWebSocket();

    activeRoomId = roomId;

    stompClient = new Client({
        webSocketFactory: () =>
            new SockJS(`${API_URL}/ws`),

        connectHeaders: {
            roomId,
            token
        },

        reconnectDelay: 3000,
        heartbeatIncoming: 10000,
        heartbeatOutgoing: 10000,

        onConnect: () => {
            console.log("WebSocket connected:", roomId);

            stompClient.subscribe(
                `/topic/room/${roomId}/video`,
                (message) => {
                    try {
                        onVideoReceived(JSON.parse(message.body));
                    } catch (error) {
                        console.error("Invalid video message:", error);
                    }
                }
            );

            if (onChatReceived) {
                stompClient.subscribe(
                    `/topic/room/${roomId}/chat`,
                    (message) => {
                        try {
                            onChatReceived(JSON.parse(message.body));
                        } catch (error) {
                            console.error("Invalid chat message:", error);
                        }
                    }
                );
            }

            const queued = [...pendingMessages];
            pendingMessages = [];

            queued.forEach((item) => {
                publishMessage(item.destination, item.body);
            });

            if (onConnected) {
                onConnected();
            }
        },

        onStompError: (frame) => {
            console.error("STOMP error:", frame.headers.message);
            console.error(frame.body);
        },

        onWebSocketError: (error) => {
            console.error("WebSocket error:", error);
        },

        onDisconnect: () => {
            console.log("WebSocket disconnected");
        }
    });

    stompClient.activate();
};

const publishMessage = (destination, body) => {
    if (!stompClient || !stompClient.connected) {
        pendingMessages.push({ destination, body });
        return;
    }

    stompClient.publish({
        destination,
        body
    });
};

export const sendVideoUpdate = (roomId, videoState) => {
    if (roomId !== activeRoomId) return;

    publishMessage(
        `/app/room/${roomId}/video`,
        JSON.stringify(videoState)
    );
};

export const sendChatMessage = (roomId, chatMessage) => {
    if (roomId !== activeRoomId) return;

    publishMessage(
        `/app/room/${roomId}/chat`,
        JSON.stringify(chatMessage)
    );
};

export const disconnectWebSocket = () => {
    pendingMessages = [];
    activeRoomId = null;

    if (stompClient) {
        const client = stompClient;
        stompClient = null;
        client.deactivate();
    }
};
