
import { useEffect, useRef, useState } from "react";

import {
    connectWebSocket,
    sendVideoUpdate,
    sendChatMessage,
    disconnectWebSocket
} from "./services/websocket";

import "./App.css";

const API_URL = import.meta.env.VITE_API_URL || "http://localhost:8080";

// Load the YouTube IFrame API only once.
let youtubeApiPromise = null;

function loadYouTubeAPI() {
    if (window.YT?.Player) {
        return Promise.resolve(window.YT);
    }

    if (youtubeApiPromise) {
        return youtubeApiPromise;
    }

    youtubeApiPromise = new Promise((resolve, reject) => {
        const previousCallback = window.onYouTubeIframeAPIReady;

        window.onYouTubeIframeAPIReady = () => {
            if (previousCallback) previousCallback();
            resolve(window.YT);
        };

        let script = document.querySelector(
            'script[src="https://www.youtube.com/iframe_api"]'
        );

        if (!script) {
            script = document.createElement("script");
            script.src = "https://www.youtube.com/iframe_api";
            script.async = true;
            document.body.appendChild(script);
        }

        script.onerror = () => {
            youtubeApiPromise = null;
            reject(new Error("Unable to load YouTube IFrame API."));
        };
    });

    return youtubeApiPromise;
}

function App() {
    // Room state
    const [roomId, setRoomId] = useState("");
    const [username, setUsername] = useState("");
    const [connected, setConnected] = useState(false);
    const [role, setRole] = useState("");

    // Video state
    const [videoState, setVideoState] = useState(null);
    const [videoId, setVideoId] = useState("");
    const [youtubeUrl, setYoutubeUrl] = useState("");

    // Chat state
    const [chatMessages, setChatMessages] = useState([]);
    const [chatInput, setChatInput] = useState("");

    // UI state
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(false);

    // Player references
    const playerRef = useRef(null);
    const playerContainerRef = useRef(null);

    // Synchronization references
    const videoStateRef = useRef(null);
    const videoIdRef = useRef("");
    const roleRef = useRef("");
    const roomIdRef = useRef("");

    const applyingRemoteUpdate = useRef(false);
    const remoteUpdateTimeout = useRef(null);

    const canControl = role === "HOST" || role === "MODERATOR";

    // Keep refs synchronized with React state.
    useEffect(() => {
        roleRef.current = role;
        roomIdRef.current = roomId;
    }, [role, roomId]);

    // Extract YouTube video ID from supported URLs.
    const extractVideoId = (url) => {
        try {
            const parsedUrl = new URL(url);

            const hostname = parsedUrl.hostname.toLowerCase();

            if (hostname === "youtu.be") {
                return parsedUrl.pathname.split("/")[1] || null;
            }

            const validHosts = [
                "youtube.com",
                "www.youtube.com",
                "m.youtube.com",
                "youtube-nocookie.com",
                "www.youtube-nocookie.com"
            ];

            if (!validHosts.includes(hostname)) {
                return null;
            }

            if (parsedUrl.pathname === "/watch") {
                return parsedUrl.searchParams.get("v");
            }

            const parts = parsedUrl.pathname.split("/");

            if (
                ["embed", "shorts", "live"].includes(parts[1])
            ) {
                return parts[2] || null;
            }

            return null;
        } catch {
            return null;
        }
    };

    // Prevent remote player actions from being broadcast as host actions.
    const suppressRemoteEvents = () => {
        applyingRemoteUpdate.current = true;

        if (remoteUpdateTimeout.current) {
            clearTimeout(remoteUpdateTimeout.current);
        }

        remoteUpdateTimeout.current = setTimeout(() => {
            applyingRemoteUpdate.current = false;
            remoteUpdateTimeout.current = null;
        }, 1200);
    };

    // Synchronize the YouTube player with room state.
    const syncPlayer = (state) => {
        const player = playerRef.current;
        const YT = window.YT;

        if (!player || !state || !YT?.PlayerState) {
            return;
        }

        if (!state.videoId) return;

        try {
            suppressRemoteEvents();

            const currentVideoId =
                player.getVideoData()?.video_id;

            // Different video: load or cue it first.
            if (currentVideoId !== state.videoId) {
                const options = {
                    videoId: state.videoId,
                    startSeconds: Math.max(
                        0,
                        Number(state.currentTime) || 0
                    )
                };

                if (state.playing) {
                    player.loadVideoById(options);
                } else {
                    player.cueVideoById(options);
                }

                return;
            }

            // Same video: synchronize playback position.
            if (typeof state.currentTime === "number") {
                const currentTime = player.getCurrentTime();

                if (
                    Number.isFinite(currentTime) &&
                    Math.abs(currentTime - state.currentTime) > 1.5
                ) {
                    player.seekTo(state.currentTime, true);
                }
            }

            const playerStatus = player.getPlayerState();

            if (
                state.playing &&
                playerStatus !== YT.PlayerState.PLAYING &&
                playerStatus !== YT.PlayerState.BUFFERING
            ) {
                player.playVideo();
            } else if (
                !state.playing &&
                playerStatus !== YT.PlayerState.PAUSED &&
                playerStatus !== YT.PlayerState.CUED
            ) {
                player.pauseVideo();
            }

        } catch (err) {
            console.error("Player synchronization error:", err);
            applyingRemoteUpdate.current = false;
        }
    };

    // Apply video updates received from the backend.
    const applyVideoState = (state) => {
        console.log("REMOTE VIDEO STATE:", state);

        if (!state || !state.videoId) return;

        videoStateRef.current = state;
        setVideoState(state);

        if (state.videoId !== videoIdRef.current) {
            videoIdRef.current = state.videoId;
            setVideoId(state.videoId);
            return;
        }

        syncPlayer(state);
    };

    const handleVideoUpdate = (state) => {
        applyVideoState(state);
    };

    const handleChatReceived = (message) => {
        setChatMessages((previous) => [...previous, message]);
    };

    // Connect to a room.
    const connectToRoom = (session, onReady) => {
        setRoomId(session.roomId);
        setRole(session.role);

        roleRef.current = session.role;
        roomIdRef.current = session.roomId;

        setChatMessages([]);
        setVideoState(null);
        videoStateRef.current = null;

        setVideoId("");
        videoIdRef.current = "";

        setYoutubeUrl("");
        setError("");

        connectWebSocket(
            session.roomId,
            session.token,
            handleVideoUpdate,
            handleChatReceived,
            onReady
        );

        setConnected(true);
    };

    // Fetch the latest room video after WebSocket subscription.
    const fetchLatestVideo = async (id) => {
        try {
            const response = await fetch(
                `${API_URL}/api/rooms/${encodeURIComponent(id)}/video`
            );

            if (response.status === 204) return;

            if (!response.ok) {
                throw new Error("Unable to retrieve room video.");
            }

            const latestState = await response.json();

            if (latestState) {
                applyVideoState(latestState);
            }
        } catch (err) {
            console.error("Initial video fetch error:", err);
            setError(err.message);
        }
    };

    // Create room.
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

            connectToRoom(session, () => {
                console.log("Host WebSocket subscription ready.");
            });

        } catch (err) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    };

    // Join room.
    const joinRoom = async () => {
        if (!username.trim() || !roomId.trim()) {
            setError("Enter your username and room ID.");
            return;
        }

        try {
            setLoading(true);
            setError("");

            const joiningRoomId = roomId.trim();

            const response = await fetch(
                `${API_URL}/api/rooms/${encodeURIComponent(joiningRoomId)}/join?username=${encodeURIComponent(username.trim())}`,
                { method: "POST" }
            );

            if (!response.ok) {
                throw new Error("Unable to join room. Check the room ID.");
            }

            const session = await response.json();

            connectToRoom(session, () => {
                console.log("Participant WebSocket subscription ready.");

                fetchLatestVideo(session.roomId);
            });

        } catch (err) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    };

    // Host or moderator loads a video.
    const loadYouTubeVideo = () => {
        if (!canControl) {
            setError("You do not have permission to change videos.");
            return;
        }

        const extractedId = extractVideoId(youtubeUrl.trim());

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

        videoIdRef.current = extractedId;
        videoStateRef.current = newState;

        setVideoId(extractedId);
        setVideoState(newState);

        sendVideoUpdate(roomIdRef.current, newState);
    };

    // Initialize YouTube player whenever video ID changes.
    useEffect(() => {
        if (!videoId || !playerContainerRef.current) return;

        let cancelled = false;
        let createdPlayer = null;

        loadYouTubeAPI()
            .then((YT) => {
                if (cancelled || !playerContainerRef.current) return;

                createdPlayer = new YT.Player(
                    playerContainerRef.current,
                    {
                        width: "100%",
                        height: "390",
                        videoId,

                        playerVars: {
                            autoplay: 0,
                            controls: 1,
                            enablejsapi: 1,
                            origin: window.location.origin,
                            playsinline: 1,
                            rel: 0
                        },

                        events: {
                            onReady: (event) => {
                                if (cancelled) return;

                                playerRef.current = event.target;

                                const iframe = event.target.getIframe();

                                iframe.setAttribute(
                                    "referrerpolicy",
                                    "strict-origin-when-cross-origin"
                                );

                                iframe.setAttribute(
                                    "allow",
                                    "autoplay; encrypted-media; picture-in-picture; fullscreen"
                                );

                                iframe.setAttribute(
                                    "title",
                                    "YouTube Watch Party Video"
                                );

                                console.log("YouTube player ready.");

                                const latestState = videoStateRef.current;

                                if (latestState?.videoId === videoId) {
                                    syncPlayer(latestState);
                                }
                            },

                            onStateChange: (event) => {
                                if (cancelled) return;

                                if (applyingRemoteUpdate.current) {
                                    return;
                                }

                                if (
                                    !["HOST", "MODERATOR"].includes(
                                        roleRef.current
                                    )
                                ) {
                                    return;
                                }

                                const playing =
                                    event.data === YT.PlayerState.PLAYING;

                                const paused =
                                    event.data === YT.PlayerState.PAUSED;

                                if (!playing && !paused) return;

                                const state = {
                                    videoId,
                                    playing,
                                    currentTime: event.target.getCurrentTime()
                                };

                                videoStateRef.current = state;
                                setVideoState(state);

                                sendVideoUpdate(
                                    roomIdRef.current,
                                    state
                                );

                                console.log(
                                    "HOST PLAYBACK UPDATE:",
                                    state
                                );
                            },

                            onError: (event) => {
                                console.error(
                                    "YouTube player error:",
                                    event.data
                                );

                                setError(
                                    `YouTube player error: ${event.data}`
                                );
                            }
                        }
                    }
                );
            })
            .catch((err) => {
                console.error("YouTube API error:", err);
                setError("Unable to load YouTube player.");
            });

        return () => {
            cancelled = true;

            if (createdPlayer) {
                try {
                    createdPlayer.destroy();
                } catch (err) {
                    console.error("Player cleanup error:", err);
                }
            }

            if (playerRef.current === createdPlayer) {
                playerRef.current = null;
            }

            if (remoteUpdateTimeout.current) {
                clearTimeout(remoteUpdateTimeout.current);
                remoteUpdateTimeout.current = null;
            }

            applyingRemoteUpdate.current = false;
        };
    }, [videoId]);

    // Periodically synchronize playback position from host/moderator.
    useEffect(() => {
        if (!connected || !canControl || !videoId) return;

        const interval = setInterval(() => {
            const player = playerRef.current;
            const YT = window.YT;

            if (!player || !YT?.PlayerState) return;
            if (applyingRemoteUpdate.current) return;

            try {
                const status = player.getPlayerState();

                if (
                    status !== YT.PlayerState.PLAYING &&
                    status !== YT.PlayerState.PAUSED
                ) {
                    return;
                }

                const state = {
                    videoId,
                    playing: status === YT.PlayerState.PLAYING,
                    currentTime: player.getCurrentTime()
                };

                videoStateRef.current = state;

                sendVideoUpdate(roomId, state);

            } catch (err) {
                console.error("Playback sync error:", err);
            }
        }, 2000);

        return () => clearInterval(interval);
    }, [connected, canControl, videoId, roomId]);

    // Send chat message.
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

    // Copy room ID.
    const copyRoomId = async () => {
        try {
            await navigator.clipboard.writeText(roomId);
        } catch (err) {
            console.error("Copy failed:", err);
            setError("Unable to copy room ID.");
        }
    };

    // Leave room.
    const leaveRoom = () => {
        disconnectWebSocket();

        if (remoteUpdateTimeout.current) {
            clearTimeout(remoteUpdateTimeout.current);
            remoteUpdateTimeout.current = null;
        }

        if (playerRef.current) {
            try {
                playerRef.current.destroy();
            } catch (err) {
                console.error(err);
            }

            playerRef.current = null;
        }

        setConnected(false);
        setRoomId("");
        setRole("");

        roleRef.current = "";
        roomIdRef.current = "";

        setVideoId("");
        videoIdRef.current = "";

        setVideoState(null);
        videoStateRef.current = null;

        setChatMessages([]);
        setChatInput("");
        setYoutubeUrl("");

        applyingRemoteUpdate.current = false;

        setError("");
    };

    // Cleanup on unmount.
    useEffect(() => {
        return () => {
            disconnectWebSocket();

            if (remoteUpdateTimeout.current) {
                clearTimeout(remoteUpdateTimeout.current);
            }

            if (playerRef.current) {
                try {
                    playerRef.current.destroy();
                } catch (err) {
                    console.error(err);
                }
            }
        };
    }, []);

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

                        <button onClick={copyRoomId}>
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
                                    onChange={(e) =>
                                        setYoutubeUrl(e.target.value)
                                    }
                                    onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                            loadYouTubeVideo();
                                        }
                                    }}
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
                                <div
                                    id="youtube-player"
                                    ref={playerContainerRef}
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
                                <p>
                                    No messages yet. Start the conversation!
                                </p>
                            ) : (
                                chatMessages.map((message, index) => (
                                    <div
                                        className="chat-message"
                                        key={message.id || index}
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
                                onChange={(e) =>
                                    setChatInput(e.target.value)
                                }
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
