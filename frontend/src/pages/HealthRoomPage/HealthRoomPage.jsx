import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import api from '../../api';
import { setPendingAuthRedirect } from '../../utils/authRedirect';
import { shareOrDownloadLeaderboardCard } from '../../utils/leaderboardCard';
import { BackButton } from '../../components/BackButton/BackButton';
import './HealthRoomPage.css';

const CATEGORY_META = [
    { key: 'dailyHabits', title: 'Daily Lifestyle Habits' },
    { key: 'clinicalVitals', title: 'Clinical Metrics & Vitals' },
    { key: 'environmentAndAge', title: 'Environment (AQI) & Age' },
    { key: 'emergencyReadiness', title: 'Emergency & Profile Readiness' }
];

function formatDateShort(raw) {
    if (!raw) return '';
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function getRankMedal(rank) {
    if (rank === 1) return '🏆';
    if (rank === 2) return '🥈';
    if (rank === 3) return '🥉';
    return `#${rank}`;
}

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
    const [shareStatus, setShareStatus] = useState('');
    const [historyFilter, setHistoryFilter] = useState('all');
    const [error, setError] = useState('');

    // Require patient authentication; save invite path so login/register returns user here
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

    // Live polling every 2.5 seconds while waiting or evaluating
    useEffect(() => {
        if (!activeRoom || activeRoom.status === 'completed') return undefined;
        const interval = setInterval(async () => {
            try {
                const res = await api.get(`/api/health-rooms/${encodeURIComponent(activeRoom.roomCode)}`, authHeaders);
                if (res.data?.room) {
                    setActiveRoom(res.data.room);
                    if (res.data.room.status === 'completed') {
                        fetchRoomList();
                    }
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

    const handleShareWinnerCard = async () => {
        if (!activeRoom) return;
        setShareStatus('generating');
        try {
            const outcome = await shareOrDownloadLeaderboardCard(activeRoom);
            if (outcome === 'shared') {
                setShareStatus('Shared PNG Card!');
            } else if (outcome === 'downloaded') {
                setShareStatus('Downloaded PNG Card!');
            } else {
                setShareStatus('');
            }
            setTimeout(() => setShareStatus(''), 2500);
        } catch (_err) {
            setShareStatus('');
            setError('Unable to generate the PNG leaderboard card.');
        }
    };

    const inviteUrl = activeRoom ? `${window.location.origin}/health-room/${activeRoom.roomCode}` : '';
    const winners = activeRoom?.status === 'completed'
        ? (activeRoom.members || []).filter((m) => m.rank === 1)
        : [];
    const selfMember = activeRoom?.members?.find((m) => m.isSelf);
    const breakdown = activeRoom?.myPrivateBreakdown || null;

    return (
        <div className="health-room-page">
            <nav className="health-room-nav">
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                    <BackButton
                        fallbackTo={activeRoom ? '/health-room' : '/dashboard'}
                        onClick={() => {
                            if (activeRoom) {
                                setActiveRoom(null);
                                navigate('/health-room');
                            } else if (window.history.length > 1) {
                                navigate(-1);
                            } else {
                                navigate('/dashboard');
                            }
                        }}
                    />
                    <Link to="/dashboard" className="health-room-brand">
                        <img src="/logo_cross.png" alt="Life-Link" />
                        <span>Life-Link</span>
                    </Link>
                </div>
                <div className="health-room-nav-actions">
                    <Link to="/edit-profile" className="hr-nav-secondary-btn">Edit My Profile</Link>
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
                    <span className="hr-kicker">Multiplayer Wellness Challenge</span>
                    <h1>Health Room</h1>
                </header>

                {error && <div className="hr-error-banner">{error}</div>}
                {loadingRoom && <div className="hr-loading-box">Loading Health Room...</div>}

                {/* HUB: CREATE OR JOIN ROOM */}
                {!activeRoom && !loadingRoom && (
                    <div className="hr-hub-grid">
                        <form className="hr-card" onSubmit={handleCreateRoom}>
                            <h2>Create a Health Room</h2>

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
                                Number of Players
                                <select
                                    className="hr-input"
                                    value={maxMembers}
                                    onChange={(e) => setMaxMembers(Number(e.target.value))}
                                >
                                    {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((num) => (
                                        <option key={num} value={num}>
                                            {num} {num === 1 ? 'Player' : 'Players'}
                                        </option>
                                    ))}
                                </select>
                            </label>

                            <button type="submit" className="hr-btn-primary" disabled={submitting}>
                                {submitting ? 'Creating Room...' : 'Create Health Room'}
                            </button>
                        </form>

                        <form className="hr-card" onSubmit={handleJoinByCode}>
                            <h2>Join by Room ID</h2>
                            <p className="hr-card-desc">Enter the Room ID shared by the creator or open their invite link directly.</p>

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

                {/* ACTIVE ROOM: WAITING / EVALUATING LOBBY */}
                {activeRoom && activeRoom.status !== 'completed' && (
                    <section className="hr-card hr-lobby-card">
                        <div className="hr-lobby-header">
                            <div>
                                <span className={`hr-status-pill status-${activeRoom.status}`}>
                                    {activeRoom.status === 'evaluating' ? 'Evaluating Health Profiles...' : 'Waiting Lobby'}
                                </span>
                                <h2>{activeRoom.title}</h2>
                                <p className="hr-card-desc">
                                    Players joined: <strong>{activeRoom.memberCount} / {activeRoom.maxMembers}</strong>
                                    {activeRoom.isFull && ' • Room is full and ready to start!'}
                                </p>
                            </div>
                            <Link to="/edit-profile" className="hr-profile-topup-link">
                                Update My Health Profile →
                            </Link>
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
                                <span className="hr-invite-label">Shareable Invite Link</span>
                                <div className="hr-invite-row">
                                    <span className="hr-invite-url">{inviteUrl}</span>
                                    <button type="button" className="hr-copy-btn" onClick={() => handleCopy('link', inviteUrl)}>
                                        {copiedField === 'link' ? 'Copied!' : 'Copy Link'}
                                    </button>
                                </div>
                            </div>
                        </div>

                        <div className="hr-members-section">
                            <h3>Joined Members ({activeRoom.memberCount}/{activeRoom.maxMembers})</h3>
                            <div className="hr-members-list">
                                {activeRoom.members.map((m, idx) => (
                                    <div key={m.userId} className={`hr-member-row ${m.isSelf ? 'is-self' : ''}`}>
                                        <span className="hr-member-index">#{idx + 1}</span>
                                        <span className="hr-member-name">
                                            {m.name} {m.isSelf && <em>(You)</em>}
                                        </span>
                                        {m.isHost && <span className="hr-host-badge">Host</span>}
                                        <span className="hr-ready-badge">Ready</span>
                                    </div>
                                ))}
                            </div>
                        </div>

                        <div className="hr-lobby-footer">
                            {activeRoom.isHost ? (
                                <button
                                    type="button"
                                    className="hr-btn-primary"
                                    disabled={submitting || !activeRoom.canStart || activeRoom.status === 'evaluating'}
                                    onClick={handleStartEvaluation}
                                >
                                    {submitting || activeRoom.status === 'evaluating'
                                        ? 'Analyzing Profiles, Live City AQI & Clinical Reports...'
                                        : activeRoom.isFull
                                            ? 'Start Health Evaluation & Rank Members'
                                            : `Start Evaluation Now (${activeRoom.memberCount}/${activeRoom.maxMembers} joined)`}
                                </button>
                            ) : (
                                <div className="hr-waiting-notice">
                                    Waiting for the room host to start the evaluation. You can update your profile metrics while waiting!
                                </div>
                            )}
                        </div>
                    </section>
                )}

                {/* COMPLETED ROOM: LEADERBOARD PODIUM + PRIVATE BREAKDOWN */}
                {activeRoom && activeRoom.status === 'completed' && (
                    <div className="hr-results-stack">
                        {/* WINNER BANNER & PUBLIC LEADERBOARD */}
                        <section className="hr-card hr-leaderboard-card">
                            <div className="hr-results-header">
                                <div>
                                    <span className="hr-status-pill status-completed">Evaluation Complete</span>
                                    <h2>{activeRoom.title} — Leaderboard</h2>
                                    <p className="hr-card-desc">
                                        Room <code>{activeRoom.roomCode}</code> • {activeRoom.memberCount} participant(s)
                                        {selfMember && ` • Your Rank: #${selfMember.rank} (${selfMember.totalScore}/100)`}
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    className="hr-share-card-btn"
                                    disabled={shareStatus === 'generating'}
                                    onClick={handleShareWinnerCard}
                                    title="Download or share a privacy-safe PNG winner card"
                                >
                                    {shareStatus === 'generating'
                                        ? 'Generating PNG...'
                                        : shareStatus || 'Share / Download PNG Card'}
                                </button>
                            </div>

                            {winners.length > 0 && (
                                <div className="hr-winner-banner">
                                    <div className="hr-winner-trophy">🏆</div>
                                    <div>
                                        <div className="hr-winner-kicker">
                                            {winners.length > 1 ? 'Co-Winners' : 'Health Challenge Winner'}
                                        </div>
                                        <div className="hr-winner-name">
                                            {winners.map((w) => w.name).join(' & ')}
                                        </div>
                                        <div className="hr-winner-score">
                                            Top Score: <strong>{winners[0].totalScore} / 100</strong>
                                        </div>
                                    </div>
                                </div>
                            )}

                            {/* Top 3 Podium Cards */}
                            {activeRoom.members.length >= 2 && (
                                <div className="hr-podium-grid">
                                    {activeRoom.members.slice(0, 3).map((m) => (
                                        <div key={m.userId} className={`hr-podium-card rank-${m.rank} ${m.isSelf ? 'is-self' : ''}`}>
                                            <div className="hr-podium-medal">{getRankMedal(m.rank)}</div>
                                            <div className="hr-podium-name">
                                                {m.name} {m.isSelf && <span>(You)</span>}
                                            </div>
                                            <div className="hr-podium-score">{m.totalScore}<span>/100</span></div>
                                        </div>
                                    ))}
                                </div>
                            )}

                            <div className="hr-members-section">
                                <h3>Final Rankings</h3>
                                <div className="hr-members-list">
                                    {activeRoom.members.map((m) => (
                                        <div key={m.userId} className={`hr-member-row ${m.isSelf ? 'is-self' : ''}`}>
                                            <span className="hr-member-index">{getRankMedal(m.rank)}</span>
                                            <span className="hr-member-name">
                                                {m.name} {m.isSelf && <em>(You)</em>}
                                            </span>
                                            {m.isHost && <span className="hr-host-badge">Host</span>}
                                            <strong className="hr-score-pill">{m.totalScore} / 100</strong>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        </section>

                        {/* PRIVATE HEALTH BREAKDOWN (SELF ONLY) */}
                        {breakdown && (
                            <section className="hr-card hr-private-card">
                                <div className="hr-private-header">
                                    <div>
                                        <span className="hr-private-lock-pill">Private to You Only — Hidden from Other Members</span>
                                        <h2>Your Detailed Score Breakdown</h2>
                                    </div>
                                    <div className="hr-total-badge">
                                        {breakdown.finalScore}<span>/100</span>
                                    </div>
                                </div>

                                <p className="hr-ai-summary">{breakdown.summary}</p>

                                {/* Key Metric Chips */}
                                <div className="hr-metrics-chips">
                                    {breakdown.metrics?.ageYears !== null && breakdown.metrics?.ageYears !== undefined && (
                                        <span className="hr-metric-chip">Age: <strong>{breakdown.metrics.ageYears} yrs</strong></span>
                                    )}
                                    {breakdown.metrics?.bmi !== null && breakdown.metrics?.bmi !== undefined && (
                                        <span className="hr-metric-chip">BMI: <strong>{breakdown.metrics.bmi} kg/m²</strong></span>
                                    )}
                                    {breakdown.metrics?.aqi && (
                                        <span className="hr-metric-chip aqi-chip">
                                            Live AQI ({breakdown.metrics.aqi.resolvedCity}): <strong>{breakdown.metrics.aqi.averageAqi} ({breakdown.metrics.aqi.category})</strong>
                                        </span>
                                    )}
                                    {typeof breakdown.clinicalAdjustment === 'number' && breakdown.clinicalAdjustment !== 0 && (
                                        <span className="hr-metric-chip">
                                            AI Clinical Adjustment: <strong>{breakdown.clinicalAdjustment > 0 ? `+${breakdown.clinicalAdjustment}` : breakdown.clinicalAdjustment} pts</strong>
                                        </span>
                                    )}
                                </div>

                                {/* 4 Category Score Cards */}
                                <div className="hr-categories-grid">
                                    {CATEGORY_META.map(({ key, title }) => {
                                        const cat = breakdown.categories?.[key];
                                        if (!cat) return null;
                                        const pct = cat.max > 0 ? Math.min(100, Math.round((cat.score / cat.max) * 100)) : 0;
                                        return (
                                            <div key={key} className="hr-category-card">
                                                <div className="hr-category-top">
                                                    <span className="hr-category-title">{title}</span>
                                                    <strong className="hr-category-score">{cat.score} / {cat.max}</strong>
                                                </div>
                                                <div className="hr-progress-track">
                                                    <div className="hr-progress-fill" style={{ width: `${pct}%` }} />
                                                </div>
                                                <div className="hr-param-list">
                                                    {(cat.items || []).map((item) => (
                                                        <div key={item.label} className="hr-param-row">
                                                            <span className="hr-param-name">{item.label}</span>
                                                            <span className="hr-param-detail">{item.detail}</span>
                                                            <span className="hr-param-pts">{item.score}/{item.max}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>

                                {/* Strengths, Recommendations & Missing Fields */}
                                <div className="hr-insights-grid">
                                    <div className="hr-insight-box strengths">
                                        <h3>Your Strengths</h3>
                                        <ul>
                                            {(breakdown.strengths || []).map((s, idx) => (
                                                <li key={idx}>{s}</li>
                                            ))}
                                        </ul>
                                    </div>
                                    <div className="hr-insight-box recommendations">
                                        <h3>Personalized Suggestions</h3>
                                        <ul>
                                            {(breakdown.recommendations || []).map((rec, idx) => (
                                                <li key={idx}>{rec}</li>
                                            ))}
                                        </ul>
                                    </div>
                                </div>

                                {Array.isArray(breakdown.missingFields) && breakdown.missingFields.length > 0 && (
                                    <div className="hr-missing-box">
                                        <div>
                                            <strong>Unfilled Profile Metrics ({breakdown.missingFields.length}):</strong>{' '}
                                            <span>{breakdown.missingFields.join(', ')}</span>
                                        </div>
                                        <Link to="/edit-profile" className="hr-copy-btn">
                                            Add in Edit Profile →
                                        </Link>
                                    </div>
                                )}
                            </section>
                        )}
                    </div>
                )}

                {/* HISTORY LIST WHEN ON HUB */}
                {!activeRoom && pastRooms.length > 0 && (
                    <section className="hr-history-section">
                        <div className="hr-history-header">
                            <h2>Active &amp; Past Health Rooms</h2>
                            <div className="hr-history-filters">
                                {[
                                    ['all', 'All'],
                                    ['completed', 'Completed'],
                                    ['waiting', 'Waiting']
                                ].map(([val, label]) => (
                                    <button
                                        key={val}
                                        type="button"
                                        className={`hr-filter-pill ${historyFilter === val ? 'active' : ''}`}
                                        onClick={() => setHistoryFilter(val)}
                                    >
                                        {label}
                                    </button>
                                ))}
                            </div>
                        </div>
                        <div className="hr-history-list">
                            {pastRooms
                                .filter((r) => historyFilter === 'all' || r.status === historyFilter)
                                .map((r) => (
                                    <div
                                        key={r.roomCode}
                                        className="hr-history-item"
                                        onClick={() => navigate(`/health-room/${r.roomCode}`)}
                                    >
                                        <div>
                                            <div className="hr-history-title-row">
                                                <strong>{r.title}</strong>
                                                {r.myRank && (
                                                    <span className="hr-history-rank-pill">
                                                        {getRankMedal(r.myRank)} Rank #{r.myRank} • {r.myScore}/100
                                                    </span>
                                                )}
                                            </div>
                                            <div className="hr-history-meta">
                                                <code>{r.roomCode}</code> • {r.memberCount}/{r.maxMembers} players • {r.status}
                                                {r.winnerName && ` • Winner: ${r.winnerName}`}
                                                {r.createdAt && ` • ${formatDateShort(r.createdAt)}`}
                                            </div>
                                        </div>
                                        <span className="hr-history-open">
                                            {r.status === 'completed' ? 'View Leaderboard →' : 'Open Lobby →'}
                                        </span>
                                    </div>
                                ))}
                        </div>
                    </section>
                )}
            </main>
        </div>
    );
}
