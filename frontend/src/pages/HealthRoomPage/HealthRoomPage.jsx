import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import api from '../../api';
import { setPendingAuthRedirect } from '../../utils/authRedirect';
import './HealthRoomPage.css';

export function HealthRoomPage({ user, token }) {
    const { code: urlRoomCode } = useParams();
    const navigate = useNavigate();

    const [roomTitle, setRoomTitle] = useState('');
    const [maxMembers, setMaxMembers] = useState(4);
    const [joinCodeInput, setJoinCodeInput] = useState('');
    const [activeRoom, setActiveRoom] = useState(null);
    const [pastRooms, setPastRooms] = useState([]);
    const [loadingRoom, setLoadingRoom] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [copiedField, setCopiedField] = useState('');
    const [error, setError] = useState('');

    // Require patient authentication; save invite path so login/register brings them back here
    if (!user || !token) {
        const targetPath = urlRoomCode ? `/health-room/${urlRoomCode}` : '/health-room';
        setPendingAuthRedirect(targetPath);
        return <Navigate to={`/login?redirect=${encodeURIComponent(targetPath)}`} replace />;
    }

    const authHeaders = { headers: { Authorization: `Bearer ${token}` } };

    const fetchRoomList = async () => {
        try {
            const res = await api.get('/api/health-rooms', authHeaders);
            if (Array.isArray(res.data?.rooms)) {
                setPastRooms(res.data.rooms);
            }
        } catch (_err) {}
    };

    const loadOrJoinByCode = async (rawCode) => {
        const cleanCode = String(rawCode || '').trim().toUpperCase();
        if (!cleanCode) return;
        setLoadingRoom(true);
        setError('');
        try {
            const res = await api.get(`/api/health-rooms/${encodeURIComponent(cleanCode)}`, authHeaders);
            const roomData = res.data?.room;
            if (roomData && !roomData.isMember && roomData.canJoin) {
                const joinRes = await api.post(`/api/health-rooms/${encodeURIComponent(cleanCode)}/join`, {}, authHeaders);
                setActiveRoom(joinRes.data?.room || roomData);
                fetchRoomList();
            } else {
                setActiveRoom(roomData);
            }
        } catch (err) {
            setError(err.response?.data?.message || 'Unable to load or join that Health Room.');
        } finally {
            setLoadingRoom(false);
        }
    };

    useEffect(() => {
        fetchRoomList();
    }, [token]);

    useEffect(() => {
        if (urlRoomCode) {
            loadOrJoinByCode(urlRoomCode);
        } else {
            setActiveRoom(null);
        }
    }, [urlRoomCode]);

    // Live polling every 2.5 seconds while waiting in lobby
    useEffect(() => {
        if (!activeRoom || activeRoom.status === 'completed') return undefined;
        const interval = setInterval(async () => {
            try {
                const res = await api.get(`/api/health-rooms/${encodeURIComponent(activeRoom.roomCode)}`, authHeaders);
                if (res.data?.room) {
                    setActiveRoom(res.data.room);
                }
            } catch (_err) {}
        }, 2500);
        return () => clearInterval(interval);
    }, [activeRoom?.roomCode, activeRoom?.status]);

    const handleCreateRoom = async (e) => {
        e.preventDefault();
        setSubmitting(true);
        setError('');
        try {
            const res = await api.post('/api/health-rooms', {
                maxMembers,
                title: roomTitle.trim() || undefined
            }, authHeaders);
            const created = res.data?.room;
            setActiveRoom(created);
            fetchRoomList();
            navigate(`/health-room/${created.roomCode}`, { replace: true });
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to create Health Room.');
        } finally {
            setSubmitting(false);
        }
    };

    const handleJoinByCode = async (e) => {
        e.preventDefault();
        const code = joinCodeInput.trim().toUpperCase();
        if (!code) {
            setError('Please enter a Room ID (e.g. HLTH-XXXXXX).');
            return;
        }
        setSubmitting(true);
        setError('');
        try {
            const res = await api.post(`/api/health-rooms/${encodeURIComponent(code)}/join`, {}, authHeaders);
            const joinedRoom = res.data?.room;
            setActiveRoom(joinedRoom);
            fetchRoomList();
            navigate(`/health-room/${joinedRoom.roomCode}`, { replace: true });
        } catch (err) {
            setError(err.response?.data?.message || 'Could not join room. Check the Room ID.');
        } finally {
            setSubmitting(false);
        }
    };

    const handleCopy = (label, value) => {
        if (!value || !navigator.clipboard) return;
        navigator.clipboard.writeText(value).then(() => {
            setCopiedField(label);
            setTimeout(() => setCopiedField(''), 2000);
        }).catch(() => {});
    };

    const handleStartEvaluation = async () => {
        if (!activeRoom?.roomCode) return;
        setSubmitting(true);
        setError('');
        try {
            const res = await api.post(`/api/health-rooms/${encodeURIComponent(activeRoom.roomCode)}/start`, {}, authHeaders);
            if (res.data?.room) {
                setActiveRoom(res.data.room);
                fetchRoomList();
            }
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to run Health Room evaluation.');
        } finally {
            setSubmitting(false);
        }
    };

    const inviteUrl = activeRoom ? `${window.location.origin}/health-room/${activeRoom.roomCode}` : '';

    return (
        <div className="health-room-page">
            <nav className="health-room-nav">
                <Link to="/dashboard" className="health-room-brand">
                    <img src="/logo_cross.png" alt="Life-Link" />
                    <span>Life-Link</span>
                </Link>
                <div className="health-room-nav-actions">
                    {activeRoom && (
                        <button
                            type="button"
                            className="hr-nav-secondary-btn"
                            onClick={() => {
                                setActiveRoom(null);
                                navigate('/health-room');
                            }}
                        >
                            All Rooms
                        </button>
                    )}
                    <Link to="/dashboard" className="hr-nav-primary-link">Back to Dashboard</Link>
                </div>
            </nav>

            <main className="health-room-container">
                <header className="health-room-hero">
                    <span className="hr-kicker">Wellness Challenge</span>
                    <h1>Health Room</h1>
                    <p>
                        Create a room, invite friends via Room ID or link, and compare overall wellness scores privately — only display names, ranks, and scores are shared.
                    </p>
                </header>

                {error && <div className="hr-error-banner">{error}</div>}
                {loadingRoom && <div className="hr-loading-box">Loading Health Room...</div>}

                {!activeRoom && !loadingRoom && (
                    <div className="hr-hub-grid">
                        <form className="hr-card" onSubmit={handleCreateRoom}>
                            <h2>Create a Health Room</h2>
                            <p className="hr-card-desc">You are automatically added as Member #1.</p>

                            <label className="hr-label">
                                Room Name <span className="hr-hint">(optional)</span>
                                <input
                                    type="text"
                                    className="hr-input"
                                    placeholder="e.g. Weekend Fitness Check"
                                    maxLength={60}
                                    value={roomTitle}
                                    onChange={(e) => setRoomTitle(e.target.value)}
                                />
                            </label>

                            <label className="hr-label">
                                Number of Players (1–10)
                                <input
                                    type="number"
                                    min={1}
                                    max={10}
                                    className="hr-input"
                                    value={maxMembers}
                                    onChange={(e) => setMaxMembers(Number(e.target.value))}
                                />
                            </label>

                            <button type="submit" className="hr-btn-primary" disabled={submitting}>
                                {submitting ? 'Creating Room...' : 'Create Room'}
                            </button>
                        </form>

                        <form className="hr-card" onSubmit={handleJoinByCode}>
                            <h2>Join by Room ID</h2>
                            <p className="hr-card-desc">Enter a Room ID shared by a friend or paste their invite link code.</p>

                            <label className="hr-label">
                                Room ID
                                <input
                                    type="text"
                                    className="hr-input hr-code-input"
                                    placeholder="e.g. HLTH-7K4M2P"
                                    value={joinCodeInput}
                                    onChange={(e) => setJoinCodeInput(e.target.value.toUpperCase())}
                                />
                            </label>

                            <button type="submit" className="hr-btn-secondary" disabled={submitting}>
                                {submitting ? 'Joining...' : 'Join Room'}
                            </button>
                        </form>
                    </div>
                )}

                {activeRoom && (
                    <section className="hr-card hr-lobby-card">
                        <div className="hr-lobby-header">
                            <div>
                                <span className={`hr-status-pill status-${activeRoom.status}`}>
                                    {activeRoom.status === 'waiting' ? 'Waiting Lobby' : activeRoom.status}
                                </span>
                                <h2>{activeRoom.title}</h2>
                                <p className="hr-card-desc">
                                    Players joined: <strong>{activeRoom.memberCount} / {activeRoom.maxMembers}</strong>
                                </p>
                            </div>
                        </div>

                        <div className="hr-invite-grid">
                            <div className="hr-invite-box">
                                <span className="hr-invite-label">Room ID</span>
                                <div className="hr-invite-row">
                                    <code>{activeRoom.roomCode}</code>
                                    <button type="button" className="hr-copy-btn" onClick={() => handleCopy('code', activeRoom.roomCode)}>
                                        {copiedField === 'code' ? 'Copied!' : 'Copy ID'}
                                    </button>
                                </div>
                            </div>

                            <div className="hr-invite-box">
                                <span className="hr-invite-label">Invite Link</span>
                                <div className="hr-invite-row">
                                    <span className="hr-invite-url">{inviteUrl}</span>
                                    <button type="button" className="hr-copy-btn" onClick={() => handleCopy('link', inviteUrl)}>
                                        {copiedField === 'link' ? 'Copied!' : 'Copy Link'}
                                    </button>
                                </div>
                            </div>
                        </div>

                        <div className="hr-members-section">
                            <h3>{activeRoom.status === 'completed' ? 'Leaderboard' : 'Joined Members'}</h3>
                            <div className="hr-members-list">
                                {activeRoom.members.map((m, idx) => (
                                    <div key={m.userId} className="hr-member-row">
                                        <span className="hr-member-index">
                                            #{activeRoom.status === 'completed' && m.rank ? m.rank : idx + 1}
                                        </span>
                                        <span className="hr-member-name">
                                            {m.name} {m.isSelf && <em>(You)</em>}
                                        </span>
                                        {m.isHost && <span className="hr-host-badge">Host</span>}
                                        {activeRoom.status === 'completed' && m.totalScore !== null && (
                                            <strong className="hr-score-pill">{m.totalScore} / 100</strong>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </div>

                        {activeRoom.status === 'waiting' && (
                            <div className="hr-lobby-footer">
                                {activeRoom.isHost ? (
                                    <button
                                        type="button"
                                        className="hr-btn-primary"
                                        disabled={submitting || !activeRoom.canStart}
                                        onClick={handleStartEvaluation}
                                    >
                                        {submitting
                                            ? 'Evaluating Health Profiles & Live AQI...'
                                            : activeRoom.isFull
                                                ? 'Start Health Evaluation'
                                                : `Start Evaluation Now (${activeRoom.memberCount}/${activeRoom.maxMembers} joined)`}
                                    </button>
                                ) : (
                                    <p className="hr-hint">
                                        Waiting for the host to start evaluation. Only your Name, Rank, and Total Score will appear on the leaderboard.
                                    </p>
                                )}
                            </div>
                        )}

                        {activeRoom.status === 'completed' && activeRoom.myPrivateBreakdown && (
                            <div className="hr-lobby-footer">
                                <h3>Your Private Health Breakdown</h3>
                                <p className="hr-card-desc">{activeRoom.myPrivateBreakdown.summary}</p>
                            </div>
                        )}
                    </section>
                )}

                {!activeRoom && pastRooms.length > 0 && (
                    <section className="hr-history-section">
                        <h2>Your Health Rooms</h2>
                        <div className="hr-history-list">
                            {pastRooms.map((r) => (
                                <div
                                    key={r.roomCode}
                                    className="hr-history-item"
                                    onClick={() => navigate(`/health-room/${r.roomCode}`)}
                                >
                                    <div>
                                        <strong>{r.title}</strong>
                                        <div className="hr-history-meta">
                                            <code>{r.roomCode}</code> • {r.memberCount}/{r.maxMembers} players • {r.status}
                                        </div>
                                    </div>
                                    <span className="hr-history-open">Open →</span>
                                </div>
                            ))}
                        </div>
                    </section>
                )}
            </main>
        </div>
    );
}
