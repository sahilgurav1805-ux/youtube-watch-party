
import { useEffect, useRef, useState } from "react";
import YouTube from "react-youtube";

import {
    connectWebSocket,
    sendVideoUpdate,
    sendChatMessage,
    disconnectWebSocket
} from "./services/websocket";

import "./App.css";

const API_URL = "http://localhost:8080";

function App() {
    const [roomId, setRoomId] = useState("");
    const [username, setUsername] = useState("");
    const [connected, setConnected] = useState(false);
    const [role, setRole] = useState("");

    const [videoState, setVideoState] = useState(null);
    const [youtubeUrl, setYoutubeUrl] = useState("");
    const [videoId, setVideoId] = useState("");

    const [chatMessages, setChatMessages] = useState([]);
    const [chatInput, setChatInput] = useState("");

    const [error, setError] = useState("");
    const [loading, setLoading] = useState(false);

    const playerRef = useRef(null);
    const applyingRemoteUpdate = useRef(false);

    const canControl = role === "HOST" || role === "MODERATOR";

    // Extract YouTube video ID
    const extractVideoId = (url) => {
        try {
            const parsedUrl = new URL(url);

            if (parsedUrl.hostname === "youtu.be") {
                return parsedUrl.pathname.substring(1).split("/")[0];
            }

            if (
                ["www.youtube.com", "youtube.com", "m.youtube.com",
                 "youtube-nocookie.com", "www.youtube-nocookie.com"]
                    .includes(parsedUrl.hostname)
            ) {
                if (parsedUrl.pathname === "/watch") {
                    return parsedUrl.searchParams.get("v");
                }

                if (
                    parsedUrl.pathname.startsWith("/embed/") ||
                    parsedUrl.pathname.startsWith("/shorts/")
                ) {
                    return parsedUrl.pathname.split("/")[2];
                }
            }

            return null;
        } catch {
            return null;
        }
    };

    // Apply video state received from WebSocket
    const applyVideoState = (state) => {
        if (!state) return;

        setVideoState(state);

        const player = playerRef.current;

        if (state.videoId) {
            let currentVideoId = null;

            try {
                currentVideoId = player?.getVideoData()?.video_id;
            } catch {
                currentVideoId = null;
            }

            if (!player || currentVideoId !== state.videoId) {
                playerRef.current = null;
                setVideoId(state.videoId);
                return;
            }
        }

        if (!player) return;

        try {
            const iframe = player.getIframe();

            if (!iframe || !iframe.isConnected) return;

            applyingRemoteUpdate.current = true;

            player.seekTo(state.currentTime || 0, true);

            if (state.playing) {
                player.playVideo();
            } else {
                player.pauseVideo();
            }

            setTimeout(() => {
                applyingRemoteUpdate.current = false;
            }, 700);

        } catch (err) {
            applyingRemoteUpdate.current = false;
            console.error("Playback synchronization error:", err);
        }
    };

    // Receive video updates
    const handleVideoUpdate = (state) => {
        applyVideoState(state);
    };

    // Receive chat messages
    const handleChatReceived = (message) => {
        setChatMessages((previous) => [...previous, message]);
    };

    // Connect to room
    const connectToRoom = (session) => {
        setRoomId(session.roomId);
        setRole(session.role);

        setChatMessages([]);
        setVideoState(null);
        setVideoId("");
        playerRef.current = null;

        connectWebSocket(
            session.roomId,
            session.token,
            handleVideoUpdate,
            handleChatReceived
        );

        setConnected(true);
        setError("");
    };

    // Create room
    const createRoom = async () => {
        if (!username.trim()) {
            setError("Please enter your username.");
            return;
        }

        try {
            setLoading(true);
            setError("");

            const response = await fetch(
                `${API_URL}/api/rooms/create?hostName=${encodeURIComponent(username.trim())}`,
                { method: "POST" }
            );

            if (!response.ok) {
                throw new Error("Unable to create room.");
            }

            const session = await response.json();
            connectToRoom(session);

        } catch (err) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    };

    // Join room
    const joinRoom = async () => {
        if (!username.trim() || !roomId.trim()) {
            setError("Enter your username and room ID.");
            return;
        }

        try {
            setLoading(true);
            setError("");

            const response = await fetch(
                `${API_URL}/api/rooms/${encodeURIComponent(roomId.trim())}/join?username=${encodeURIComponent(username.trim())}`,
                { method: "POST" }
            );

            if (!response.ok) {
                throw new Error("Unable to join room. Check the room ID.");
            }

            const session = await response.json();

            connectToRoom(session);

            // Fetch latest video state
            const videoResponse = await fetch(
                `${API_URL}/api/rooms/${encodeURIComponent(session.roomId)}/video`
            );

            if (videoResponse.ok && videoResponse.status !== 204) {
                const latestState = await videoResponse.json();

                if (latestState) {
                    applyVideoState(latestState);
                }
            }

        } catch (err) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    };

    // Load YouTube video
    const loadYouTubeVideo = () => {
        if (!canControl) {
            setError("You do not have permission to change videos.");
            return;
        }

        const extractedId = extractVideoId(youtubeUrl.trim());

        console.log("Extracted YouTube Video ID:", extractedId);

        if (!extractedId) {
            setError("Please enter a valid YouTube URL.");
            return;
        }

        setError("");

        const newState = {
            videoId: extractedId,
            playing: false,
            currentTime: 0
        };

        playerRef.current = null;

        setVideoState(newState);
        setVideoId(extractedId);

        sendVideoUpdate(roomId, newState);
    };

    // YouTube player ready
    const onPlayerReady = (event) => {
        playerRef.current = event.target;

        console.log("YouTube player is ready.");
        console.log("YouTube iframe:", event.target.getIframe()?.src);

        if (videoState) {
            applyVideoState(videoState);
        }
    };

    // YouTube player error
    const onPlayerError = (event) => {
        console.error("YouTube Player Error Code:", event.data);

        const messages = {
            2: "Invalid YouTube video ID.",
            5: "YouTube HTML5 player error.",
            100: "Video not found or removed.",
            101: "Video owner does not allow embedding.",
            150: "Video owner does not allow embedding.",
            153: "YouTube could not identify the embedded player request. Check browser referrer settings."
        };

        setError(
            messages[event.data] ||
            `YouTube player error. Error code: ${event.data}`
        );
    };

    // Play and pause synchronization
    const onPlayerStateChange = (event) => {
        if (!canControl || applyingRemoteUpdate.current) {
            return;
        }

        try {
            const player = event.target;

            const newState = {
                videoId: player.getVideoData()?.video_id || videoId,
                playing: event.data === 1,
                currentTime: player.getCurrentTime()
            };

            setVideoState(newState);
            sendVideoUpdate(roomId, newState);

        } catch (err) {
            console.error("Player state error:", err);
        }
    };

    // Periodically synchronize playback
    useEffect(() => {
        if (!connected || !canControl || !videoId) {
            return;
        }

        const interval = setInterval(() => {
            const player = playerRef.current;

            if (!player) return;

            try {
                const iframe = player.getIframe();

                if (!iframe || !iframe.isConnected) return;

                const newState = {
                    videoId: player.getVideoData()?.video_id || videoId,
                    playing: player.getPlayerState() === 1,
                    currentTime: player.getCurrentTime()
                };

                sendVideoUpdate(roomId, newState);

            } catch (err) {
                console.error("Playback update error:", err);
            }
        }, 2000);

        return () => clearInterval(interval);

    }, [connected, canControl, videoId, roomId]);

    // Send chat message
    const handleSendMessage = (event) => {
        event.preventDefault();

        if (!chatInput.trim()) return;

        const message = {
            roomId,
            sender: username,
            message: chatInput.trim()
        };

        sendChatMessage(roomId, message);
        setChatInput("");
    };

    // Leave room
    const leaveRoom = () => {
        disconnectWebSocket();

        setConnected(false);
        setRoomId("");
        setRole("");

        setVideoId("");
        setVideoState(null);

        setChatMessages([]);
        setChatInput("");
        setYoutubeUrl("");

        playerRef.current = null;
        applyingRemoteUpdate.current = false;

        setError("");
    };

    // YouTube player configuration
    const youtubeOptions = {
        height: "390",
        width: "640",
        playerVars: {
            autoplay: 0,
            controls: 1,
            modestbranding: 1,
            rel: 0,
            origin: window.location.origin
        }
    };

    return (
        <div className="app-container">

            <header className="app-header">
                <h1>🎬 YouTube Watch Party</h1>
                <p>Watch videos together in real time.</p>
            </header>

            {error && (
                <div className="error-message">
                    {error}
                </div>
            )}

            {!connected ? (

                <div className="room-container">

                    <div className="room-card">
                        <h2>Create a Room</h2>

                        <input
                            type="text"
                            placeholder="Enter your username"
                            value={username}
                            onChange={(e) => setUsername(e.target.value)}
                        />

                        <button
                            onClick={createRoom}
                            disabled={loading}
                        >
                            {loading ? "Please wait..." : "Create Room"}
                        </button>
                    </div>

                    <div className="room-card">
                        <h2>Join a Room</h2>

                        <input
                            type="text"
                            placeholder="Enter your username"
                            value={username}
                            onChange={(e) => setUsername(e.target.value)}
                        />

                        <input
                            type="text"
                            placeholder="Enter Room ID"
                            value={roomId}
                            onChange={(e) => setRoomId(e.target.value)}
                        />

                        <button
                            onClick={joinRoom}
                            disabled={loading}
                        >
                            {loading ? "Please wait..." : "Join Room"}
                        </button>
                    </div>

                </div>

            ) : (

                <div className="watch-party-container">

                    <div className="room-info">
                        <h2>Room: {roomId}</h2>

                        <p>
                            Connected as <strong>{role}</strong>
                        </p>

                        <button
                            onClick={() => {
                                navigator.clipboard.writeText(roomId);
                            }}
                        >
                            Copy Room ID
                        </button>

                        <button
                            className="leave-button"
                            onClick={leaveRoom}
                        >
                            Leave Room
                        </button>
                    </div>

                    <div className="video-section">

                        {canControl && (
                            <div className="video-input">
                                <input
                                    type="text"
                                    placeholder="Paste YouTube video URL"
                                    value={youtubeUrl}
                                    onChange={(e) => setYoutubeUrl(e.target.value)}
                                />

                                <button onClick={loadYouTubeVideo}>
                                    Load Video
                                </button>
                            </div>
                        )}

                        {!canControl && (
                            <p className="viewer-message">
                                You are watching as a participant.
                                Playback is controlled by the host or moderator.
                            </p>
                        )}

                        {videoId ? (
                            <div className="youtube-player">
                               <YouTube
                                   key={videoId}
                                   videoId={videoId}
                                   opts={youtubeOptions}
                                   onReady={onPlayerReady}
                                   onStateChange={onPlayerStateChange}
                                   onError={onPlayerError}
                                   iframeClassName="youtube-iframe"
                                   title="YouTube Watch Party Video"
                                   referrerPolicy="strict-origin-when-cross-origin"
                               />
                            </div>
                        ) : (
                            <div className="empty-video">
                                <h3>No video playing</h3>
                                <p>
                                    Waiting for the host to load a YouTube video.
                                </p>
                            </div>
                        )}

                    </div>

                    <div className="chat-section">
                        <h2>Live Chat</h2>

                        <div className="chat-messages">
                            {chatMessages.length === 0 ? (
                                <p>No messages yet. Start the conversation!</p>
                            ) : (
                                chatMessages.map((message, index) => (
                                    <div
                                        className="chat-message"
                                        key={index}
                                    >
                                        <strong>
                                            {message.sender || "Participant"}
                                        </strong>

                                        <p>{message.message}</p>
                                    </div>
                                ))
                            )}
                        </div>

                        <form
                            className="chat-input"
                            onSubmit={handleSendMessage}
                        >
                            <input
                                type="text"
                                placeholder="Type a message..."
                                value={chatInput}
                                onChange={(e) => setChatInput(e.target.value)}
                            />

                            <button type="submit">
                                Send
                            </button>
                        </form>
                    </div>

                </div>
            )}
        </div>
    );
}

export default App;
