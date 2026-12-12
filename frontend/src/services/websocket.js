
import { Client } from "@stomp/stompjs";
import SockJS from "sockjs-client";

let stompClient = null;

export const connectWebSocket = (
    roomId,
    token,
    onMessageReceived,
    onChatReceived
) => {
    stompClient = new Client({
        webSocketFactory: () => new SockJS("http://localhost:8080/ws"),

        connectHeaders: {
            roomId: roomId,
            token: token
        },

        onConnect: () => {
            console.log("Connected to Watch Party!");

            stompClient.subscribe(
                `/topic/room/${roomId}/video`,
                (message) => {
                    onMessageReceived(JSON.parse(message.body));
                }
            );

            if (onChatReceived) {
                stompClient.subscribe(
                    `/topic/room/${roomId}/chat`,
                    (message) => {
                        onChatReceived(JSON.parse(message.body));
                    }
                );
            }
        },

        onStompError: (frame) => {
            console.error("STOMP error:", frame.headers["message"]);
            console.error(frame.body);
        },

        onWebSocketError: (error) => {
            console.error("WebSocket error:", error);
        }
    });

    stompClient.activate();
};

export const sendVideoUpdate = (roomId, videoState) => {
    if (stompClient?.connected) {
        stompClient.publish({
            destination: `/app/room/${roomId}/video`,
            body: JSON.stringify(videoState)
        });
    }
};

export const sendChatMessage = (roomId, chatMessage) => {
    if (stompClient?.connected) {
        stompClient.publish({
            destination: `/app/room/${roomId}/chat`,
            body: JSON.stringify(chatMessage)
        });
    }
};

export const disconnectWebSocket = () => {
    if (stompClient) {
        stompClient.deactivate();
        stompClient = null;
    }
};
