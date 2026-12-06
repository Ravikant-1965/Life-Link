// DashboardPage.jsx — GPT-Style Patient Workspace with Chat, News & Health Data
// ==============================================================================
// 1) Chat Section: GPT UI with expandable/minimizable sidebar, chat sessions, prompt input
// 2) News Section: Health advisories, medical research, and news with AI discussion
// 3) Profile & Health Data: Accessible from bottom of sidebar AND top right of chat section
// ==============================================================================

import { useState, useEffect, useRef, useCallback } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import api from '../../api';
import { saveEmergencyCardOffline, getEmergencyCardOffline } from '../../utils/offlineStorage';
import { HealthDataModal } from './HealthDataModal';
import { SettingsModal } from './SettingsModal';
import { BackButton } from '../../components/BackButton/BackButton';
import { useVoiceDictation } from '../../hooks/useVoiceDictation';
import { useSpeechPlayback } from '../../hooks/useSpeechPlayback';
import './DashboardPage.css';

// Formats inline markdown tokens: **bold**, *italic*, `code`, ensuring no raw asterisks remain
function formatInlineMarkdown(text) {
    if (!text || typeof text !== 'string') return text;
    const regex = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
    const parts = text.split(regex);
    return parts.map((part, i) => {
        if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
            const inner = part.slice(2, -2).replace(/\*\*/g, '');
            return <strong key={i} style={{ fontWeight: 700, color: '#0f172a' }}>{inner}</strong>;
        }
        if (part.startsWith('*') && part.endsWith('*') && part.length >= 2) {
            const inner = part.slice(1, -1).replace(/\*/g, '');
            return <em key={i} style={{ fontStyle: 'italic', color: '#475569' }}>{inner}</em>;
        }
        if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
            return <code key={i} style={{ background: '#f1f5f9', padding: '1px 5px', borderRadius: '4px', fontSize: '0.88em' }}>{part.slice(1, -1)}</code>;
        }
        // In plain text, strip any stray asterisks so raw asterisks are NEVER shown to user
        return part.replace(/\*/g, '');
    });
}

function formatLineWithMarkdown(line, lIdx, isLast) {
    let cleanLine = line;
    let isBullet = false;
    if (/^[\*\-\•]\s+/.test(cleanLine)) {
        cleanLine = cleanLine.replace(/^[\*\-\•]\s+/, '');
        isBullet = true;
    }

    return (
        <span key={lIdx} style={isBullet ? { display: 'flex', alignItems: 'flex-start', gap: '8px', margin: '3px 0' } : {}}>
            {isBullet && <span style={{ color: '#018ABE', fontWeight: 'bold', userSelect: 'none' }}>•</span>}
            <span style={{ flex: 1 }}>{formatInlineMarkdown(cleanLine)}</span>
            {!isBullet && !isLast && <br />}
        </span>
    );
}

const createFreshChatObject = () => ({
    id: `chat-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: 'New Health Inquiry',
    isArchived: false,
    createdAt: new Date().toISOString(),
    messages: []
});

const isBlankDraftChat = (chat) => (
    Boolean(chat)
    && !chat.isArchived
    && Array.isArray(chat.messages)
    && chat.messages.length === 0
    && (chat.title === 'New Health Inquiry' || !chat.title)
);

export function DashboardPage({ user, token, logout }) {
    // Navigation / auth check
    const navigate = useNavigate();
    if (!user || !token) {
        return <Navigate to="/" replace />;
    }

    // Active View Mode: 'chat' | 'news'
    const [activeSection, setActiveSection] = useState('chat');

    // Sidebar state (extendable & minimizable; closed by default on narrow mobile viewports)
    const [isSidebarOpen, setIsSidebarOpen] = useState(() => {
        if (typeof window !== 'undefined' && window.innerWidth <= 900) {
            return false;
        }
        const saved = localStorage.getItem('lifelink_sidebar_open');
        return saved !== null ? saved === 'true' : true;
    });

    // Profile & Medical Records state
    const [profile, setProfile] = useState(null);
    const [loadingProfile, setLoadingProfile] = useState(true);
    const [isOfflineCard, setIsOfflineCard] = useState(false);

    // Modals state (accessible from bottom sidebar and top right)
    const [isHealthDataOpen, setIsHealthDataOpen] = useState(false);
    const [isSettingsOpen, setIsSettingsOpen] = useState(false);
    const [isProfileDropdownOpen, setIsProfileDropdownOpen] = useState(false);
    const [isSidebarProfileMenuOpen, setIsSidebarProfileMenuOpen] = useState(false);

    // News Feed state
    const [newsArticles, setNewsArticles] = useState([]);
    const [loadingNews, setLoadingNews] = useState(false);
    const [refreshingNews, setRefreshingNews] = useState(false);
    const [newsSourceType, setNewsSourceType] = useState('');
    const [newsFilter, setNewsFilter] = useState('All');
    const [newsSearch, setNewsSearch] = useState('');
    const [brokenImageIds, setBrokenImageIds] = useState(() => new Set());

    // Chat Sessions & Messages state (Persisted in Neon Cloud PostgreSQL with localStorage fallback)
    // Always open on a fresh New Chat on login while preserving previous conversations in history.
    const storageKeyChats = `lifelink_chats_${user?.id || 'anon'}`;
    const [chats, setChats] = useState(() => {
        let existing = [];
        try {
            const saved = localStorage.getItem(storageKeyChats);
            if (saved) {
                const parsed = JSON.parse(saved);
                if (Array.isArray(parsed)) existing = parsed;
            }
        } catch (_e) {}

        const existingBlank = existing.find(isBlankDraftChat);
        if (existingBlank) {
            return existing;
        }
        return [createFreshChatObject(), ...existing];
    });

    const [activeChatId, setActiveChatId] = useState(() => {
        const blank = chats.find(isBlankDraftChat);
        return blank?.id || chats[0]?.id;
    });
    const [inputText, setInputText] = useState('');
    const [isSending, setIsSending] = useState(false);
    const [openChatMenuId, setOpenChatMenuId] = useState(null);
    const [deleteConfirmChat, setDeleteConfirmChat] = useState(null);

    const chatEndRef = useRef(null);
    const textareaRef = useRef(null);
    const abortControllerRef = useRef(null);
    const sidebarProfileMenuRef = useRef(null);
    const topProfileMenuRef = useRef(null);
    const hasAppliedLoginNewChatRef = useRef(false);

    const resizeTextarea = useCallback(() => {
        if (textareaRef.current) {
            textareaRef.current.style.height = 'auto';
            textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 180)}px`;
        }
    }, []);

    const handleVoiceTranscript = useCallback((nextText) => {
        setInputText(nextText);
        requestAnimationFrame(() => resizeTextarea());
    }, [resizeTextarea]);

    const voice = useVoiceDictation({
        currentText: inputText,
        onTranscriptChange: handleVoiceTranscript,
        token
    });
    const tts = useSpeechPlayback();

    useEffect(() => {
        if (activeSection !== 'chat') {
            voice.stopVoice(true);
            tts.stopSpeaking();
        }
    }, [activeSection, voice.stopVoice, tts.stopSpeaking]);

    useEffect(() => {
        tts.stopSpeaking();
    }, [activeChatId, tts.stopSpeaking]);

    const syncNewChatToCloud = (chatObj) => {
        if (!token || !chatObj) return;
        api.post('/api/chats', { id: chatObj.id, title: chatObj.title }, {
            headers: { Authorization: `Bearer ${token}` }
        }).catch((err) => console.warn('Cloud chat creation sync error:', err));
    };

    // Close open profile dropdowns, sidebar profile popover, and chat menus when clicking outside or pressing Escape
    useEffect(() => {
        if (!openChatMenuId && !isProfileDropdownOpen && !isSidebarProfileMenuOpen) {
            return undefined;
        }
        const handleOutsidePointerDown = (event) => {
            if (
                isSidebarProfileMenuOpen
                && sidebarProfileMenuRef.current
                && !sidebarProfileMenuRef.current.contains(event.target)
            ) {
                setIsSidebarProfileMenuOpen(false);
            }
            if (
                isProfileDropdownOpen
                && topProfileMenuRef.current
                && !topProfileMenuRef.current.contains(event.target)
            ) {
                setIsProfileDropdownOpen(false);
            }
            if (
                openChatMenuId
                && !event.target.closest?.('.chat-item-dropdown')
                && !event.target.closest?.('.chat-item-menu-btn')
            ) {
                setOpenChatMenuId(null);
            }
        };
        const handleEscape = (event) => {
            if (event.key === 'Escape') {
                setOpenChatMenuId(null);
                setIsProfileDropdownOpen(false);
                setIsSidebarProfileMenuOpen(false);
            }
        };
        document.addEventListener('pointerdown', handleOutsidePointerDown);
        document.addEventListener('keydown', handleEscape);
        return () => {
            document.removeEventListener('pointerdown', handleOutsidePointerDown);
            document.removeEventListener('keydown', handleEscape);
        };
    }, [openChatMenuId, isProfileDropdownOpen, isSidebarProfileMenuOpen]);

    // Fetch cloud chat sessions from Neon PostgreSQL while starting on a fresh New Chat on login
    useEffect(() => {
        let isMounted = true;
        const fetchCloudChats = async () => {
            if (!token) return;
            try {
                const res = await api.get('/api/chats', {
                    headers: { Authorization: `Bearer ${token}` }
                });
                if (isMounted && res.data && Array.isArray(res.data.chats)) {
                    const cloudChats = res.data.chats;
                    const existingBlank = cloudChats.find(isBlankDraftChat);

                    if (!hasAppliedLoginNewChatRef.current) {
                        hasAppliedLoginNewChatRef.current = true;
                        if (existingBlank) {
                            setChats(cloudChats);
                            setActiveChatId(existingBlank.id);
                        } else {
                            const freshChat = createFreshChatObject();
                            setChats([freshChat, ...cloudChats]);
                            setActiveChatId(freshChat.id);
                            syncNewChatToCloud(freshChat);
                        }
                    } else if (cloudChats.length > 0) {
                        const activeFromCloud = cloudChats.filter((c) => !c.isArchived);
                        if (activeFromCloud.length === 0) {
                            const freshChat = createFreshChatObject();
                            setChats([freshChat, ...cloudChats]);
                            setActiveChatId(freshChat.id);
                            syncNewChatToCloud(freshChat);
                        } else {
                            setChats(cloudChats);
                            setActiveChatId((prev) => (
                                activeFromCloud.some((c) => c.id === prev) ? prev : activeFromCloud[0].id
                            ));
                        }
                    }
                }
            } catch (err) {
                console.warn('Network issue fetching cloud chats, using local cache:', err);
            }
        };

        fetchCloudChats();
        return () => { isMounted = false; };
    }, [token]);

    // Stop active generation
    const handleStopGeneration = () => {
        if (abortControllerRef.current) {
            abortControllerRef.current.abort();
            abortControllerRef.current = null;
        }
        setIsSending(false);
    };

    // Toggle and save sidebar preference
    const toggleSidebar = () => {
        setIsSidebarOpen((prev) => {
            const next = !prev;
            localStorage.setItem('lifelink_sidebar_open', String(next));
            return next;
        });
    };

    // Save chats to localStorage whenever updated
    useEffect(() => {
        try {
            localStorage.setItem(storageKeyChats, JSON.stringify(chats));
        } catch (_e) {}
    }, [chats, storageKeyChats]);

    // Fetch user health profile
    useEffect(() => {
        const fetchProfile = async () => {
            try {
                const response = await api.get('/api/profile', {
                    headers: { Authorization: `Bearer ${token}` }
                });
                const serverProfile = response.data.profile;
                setProfile(serverProfile);
                saveEmergencyCardOffline(serverProfile, user);
                setIsOfflineCard(false);
            } catch (error) {
                console.warn('Network issue fetching live profile, checking offline storage:', error);
                if (error.response?.status === 401) {
                    logout();
                    navigate('/login');
                    return;
                }
                const cached = getEmergencyCardOffline();
                if (cached && cached.profile) {
                    setProfile(cached.profile);
                    setIsOfflineCard(true);
                }
            } finally {
                setLoadingProfile(false);
            }
        };

        fetchProfile();
    }, [logout, navigate, token, user]);

    // Automatically re-sync live health profile when user focuses window/tab
    useEffect(() => {
        const handleWindowFocus = () => {
            if (token) {
                api.get('/api/profile', { headers: { Authorization: `Bearer ${token}` } })
                    .then((res) => {
                        if (res.data?.profile) {
                            setProfile(res.data.profile);
                            saveEmergencyCardOffline(res.data.profile, user);
                        }
                    })
                    .catch(() => {});
            }
        };

        window.addEventListener('focus', handleWindowFocus);
        return () => window.removeEventListener('focus', handleWindowFocus);
    }, [token, user]);

    const loadMedicalNews = useCallback((forceRefresh = false) => {
        if (forceRefresh) {
            setRefreshingNews(true);
        } else {
            setLoadingNews(true);
        }

        const endpoint = forceRefresh ? '/api/news?refresh=1' : '/api/news';
        api.get(endpoint)
            .then((res) => {
                if (res.data?.articles) {
                    setNewsArticles(res.data.articles);
                    setNewsSourceType(res.data.sourceType || '');
                    if (forceRefresh) {
                        setNewsFilter('All');
                    }
                }
            })
            .catch(() => {
                // Fallback curated news if network fails
                setNewsSourceType('curated-fallback');
                setNewsArticles((prev) => prev.length > 0 ? prev : [
                    {
                        id: 'fb-1',
                        title: 'WHO Emergency Protocols: Rapid Allergy and Blood Verification',
                        category: 'Emergency Medicine',
                        tag: 'Critical Care',
                        date: 'October 2026',
                        readTime: '3 min read',
                        source: 'World Health Organization',
                        summary: 'Trauma protocols emphasize instantaneous allergy verification to avoid anaphylaxis and adverse antibiotic interactions in acute care.',
                        impact: 'Critical for patients with drug allergies.',
                        url: 'https://www.who.int/news-room'
                    },
                    {
                        id: 'fb-2',
                        title: 'Digital Health IDs Accelerate Hospital Crossmatching Protocols',
                        category: 'Health Tech',
                        tag: 'Triage Innovation',
                        date: 'October 2026',
                        readTime: '4 min read',
                        source: 'Clinical Emergency Review',
                        summary: 'Secure QR access enables verified hospital teams to identify patients with zero internet connection.',
                        impact: 'Directly powers your LifeLink emergency ID.',
                        url: ''
                    }
                ]);
            })
            .finally(() => {
                setLoadingNews(false);
                setRefreshingNews(false);
            });
    }, []);

    // Fetch news articles when entering news section
    useEffect(() => {
        if (activeSection === 'news' && newsArticles.length === 0) {
            loadMedicalNews(false);
        }
    }, [activeSection, newsArticles.length, loadMedicalNews]);

    // Auto-scroll chat to bottom
    const scrollToBottom = () => {
        chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    };

    useEffect(() => {
        if (activeSection === 'chat') {
            scrollToBottom();
        }
    }, [chats, activeChatId, activeSection]);

    // Auto-resize textarea as user types
    const handleTextareaChange = (e) => {
        setInputText(e.target.value);
        if (textareaRef.current) {
            textareaRef.current.style.height = 'auto';
            textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 180)}px`;
        }
    };

    // Visible vs Archived Chats
    const activeChats = chats.filter((c) => !c.isArchived);
    const archivedChats = chats.filter((c) => c.isArchived);

    // Active Chat Object
    const currentChat = activeChats.find((c) => c.id === activeChatId) || activeChats[0] || chats[0];

    // Create New Chat (Persisted to Neon Cloud)
    const handleCreateNewChat = () => {
        const newChat = createFreshChatObject();
        setChats((prev) => [newChat, ...prev]);
        setActiveChatId(newChat.id);
        setActiveSection('chat');
        setInputText('');
        syncNewChatToCloud(newChat);
    };

    // Permanently delete chat atomically (never leaves stale chat behind)
    const performPermanentDeleteChat = (chatId) => {
        if (token) {
            api.delete(`/api/chats/${chatId}`, {
                headers: { Authorization: `Bearer ${token}` }
            }).catch((err) => console.warn('Cloud chat delete sync error:', err));
        }

        setChats((prev) => {
            const nextAll = prev.filter((c) => c.id !== chatId);
            const nextActive = nextAll.filter((c) => !c.isArchived);

            if (nextActive.length === 0) {
                const newChat = createFreshChatObject();
                setActiveChatId(newChat.id);
                syncNewChatToCloud(newChat);
                return [newChat, ...nextAll];
            }

            if (activeChatId === chatId) {
                setActiveChatId(nextActive[0].id);
            }
            return nextAll;
        });
    };

    // Archive or Unarchive chat atomically
    const handleArchiveChat = (chatId, shouldArchive = true, openOnUnarchive = false) => {
        if (token) {
            api.patch(`/api/chats/${chatId}/archive`, { archived: shouldArchive }, {
                headers: { Authorization: `Bearer ${token}` }
            }).catch((err) => console.warn('Cloud chat archive sync error:', err));
        }

        setChats((prev) => {
            const nextAll = prev.map((c) => (c.id === chatId ? { ...c, isArchived: shouldArchive } : c));
            const nextActive = nextAll.filter((c) => !c.isArchived);

            if (shouldArchive) {
                if (nextActive.length === 0) {
                    const newChat = createFreshChatObject();
                    setActiveChatId(newChat.id);
                    syncNewChatToCloud(newChat);
                    return [newChat, ...nextAll];
                }
                if (activeChatId === chatId) {
                    setActiveChatId(nextActive[0].id);
                }
            } else if (openOnUnarchive) {
                setActiveChatId(chatId);
                setActiveSection('chat');
            }

            return nextAll;
        });
    };

    // Send Message
    const handleSendMessage = async (textToSend = inputText) => {
        const query = (textToSend || '').trim();
        if (!query || isSending) return;

        if (voice.isActive) {
            voice.stopVoice(true);
        }
        voice.clearError();
        tts.stopSpeaking();

        setInputText('');
        if (textareaRef.current) {
            textareaRef.current.style.height = 'auto';
        }

        const userMessage = {
            role: 'user',
            content: query,
            timestamp: new Date().toISOString()
        };

        // Update title if it's the first message
        let updatedTitle = currentChat.title;
        if (currentChat.messages.length === 0 || currentChat.title === 'New Health Inquiry') {
            updatedTitle = query.slice(0, 32) + (query.length > 32 ? '...' : '');
        }

        const updatedMessagesWithUser = [...currentChat.messages, userMessage];

        const botMessageId = `bot-${Date.now()}`;
        const botMessage = {
            id: botMessageId,
            role: 'assistant',
            content: '',
            referencedRecords: [],
            sources: [],
            engine: '',
            timestamp: new Date().toISOString()
        };

        const messagesWithBot = [...updatedMessagesWithUser, botMessage];

        setChats((prevChats) =>
            prevChats.map((c) =>
                c.id === currentChat.id
                    ? { ...c, title: updatedTitle, messages: messagesWithBot }
                    : c
            )
        );

        setIsSending(true);

        // Persist user prompt to Neon PostgreSQL Cloud Database
        if (token) {
            api.post(`/api/chats/${currentChat.id}/messages`, {
                role: 'user',
                content: query,
                title: updatedTitle
            }, {
                headers: { Authorization: `Bearer ${token}` }
            }).catch((err) => console.warn('Cloud user message sync error:', err));
        }

        const controller = new AbortController();
        abortControllerRef.current = controller;

        const apiUrl = `${(import.meta.env.VITE_API_URL || '').replace(/\/+$/, '')}/api/chat`;

        try {
            const response = await fetch(apiUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({
                    message: query,
                    messages: updatedMessagesWithUser.map((m) => ({
                        role: m.role,
                        content: m.content
                    })),
                    stream: true
                }),
                signal: controller.signal
            });

            if (!response.ok) {
                throw new Error(`Server returned ${response.status}`);
            }

            if (response.body) {
                const reader = response.body.getReader();
                const decoder = new TextDecoder();
                let buffer = '';

                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;

                    buffer += decoder.decode(value, { stream: true });
                    const lines = buffer.split('\n');
                    buffer = lines.pop() || '';

                    for (const line of lines) {
                        if (line.startsWith('data: ')) {
                            const rawJson = line.slice(6).trim();
                            if (!rawJson) continue;

                            try {
                                const event = JSON.parse(rawJson);
                                if (event.type === 'token' && event.text) {
                                    botMessage.content += event.text;
                                } else if (event.type === 'metadata') {
                                    if (event.sources) botMessage.sources = event.sources;
                                    if (event.engine) botMessage.engine = event.engine;
                                } else if (event.type === 'referencedRecords' && event.referencedRecords) {
                                    botMessage.referencedRecords = event.referencedRecords;
                                } else if (event.type === 'tool_call') {
                                    botMessage.activeTool = event.tool;
                                } else if (event.type === 'tool_result') {
                                    botMessage.activeTool = null;
                                    botMessage.toolResult = event.result;
                                }

                                // Update current bot message in chat state in real-time
                                setChats((prevChats) =>
                                    prevChats.map((c) => {
                                        if (c.id !== currentChat.id) return c;
                                        return {
                                            ...c,
                                            messages: c.messages.map((m) =>
                                                m.id === botMessageId ? { ...botMessage } : m
                                            )
                                        };
                                    })
                                );
                            } catch (_) {}
                        }
                    }
                }
            }

            // Persist completed AI response to Neon PostgreSQL Cloud Database
            if (token && botMessage.content) {
                api.post(`/api/chats/${currentChat.id}/messages`, {
                    role: 'assistant',
                    content: botMessage.content,
                    referencedRecords: botMessage.referencedRecords || [],
                    sources: botMessage.sources || [],
                    engine: botMessage.engine || '',
                    title: updatedTitle
                }, {
                    headers: { Authorization: `Bearer ${token}` }
                }).catch((err) => console.warn('Cloud bot message sync error:', err));
            }
        } catch (err) {
            if (err.name === 'AbortError') {
                // User aborted the response via "Stop generating"
                const stoppedContent = botMessage.content || '*(Response stopped by user)*';
                if (token && botMessage.content) {
                    api.post(`/api/chats/${currentChat.id}/messages`, {
                        role: 'assistant',
                        content: stoppedContent,
                        referencedRecords: botMessage.referencedRecords || [],
                        sources: botMessage.sources || [],
                        engine: botMessage.engine || '',
                        title: updatedTitle
                    }, {
                        headers: { Authorization: `Bearer ${token}` }
                    }).catch(() => {});
                }

                setChats((prevChats) =>
                    prevChats.map((c) =>
                        c.id === currentChat.id
                            ? {
                                ...c,
                                messages: c.messages.map((m) =>
                                    m.id === botMessageId
                                        ? {
                                            ...botMessage,
                                            content: stoppedContent
                                        }
                                        : m
                                )
                            }
                            : c
                    )
                );
                return;
            }

            // Service unavailable or connection error
            botMessage.content = "I'm currently having trouble connecting to the Life-Link AI service. Please make sure the service is running and try again.";
            botMessage.referencedRecords = [];

            setChats((prevChats) =>
                prevChats.map((c) =>
                    c.id === currentChat.id
                        ? {
                            ...c,
                            messages: c.messages.map((m) =>
                                m.id === botMessageId ? { ...botMessage } : m
                            )
                        }
                        : c
                )
            );
        } finally {
            abortControllerRef.current = null;
            setIsSending(false);
        }
    };

    // Enter key sends, Shift+Enter makes newline
    const handleKeyDown = (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleSendMessage();
        }
    };

    // Starter Prompt clicked
    const handlePromptSuggestionClick = (prompt) => {
        handleSendMessage(prompt);
    };

    // Discuss article in Chat
    const handleDiscussArticleInChat = (article) => {
        const prompt = `Explain the health news article "${article.title}" (Source: ${article.source || 'Clinical News'}). Summarize the key medical findings and practical takeaways in plain language.`;
        setActiveSection('chat');
        handleSendMessage(prompt);
    };

    const qrCodeValue = `${window.location.origin}/doctor/portal?healthId=${user.healthId}`;
    const totalFilesCount = (Array.isArray(profile?.document_images) ? profile.document_images.length : 0) +
        (Array.isArray(profile?.medication_images) ? profile.medication_images.length : 0) +
        (Array.isArray(profile?.medical_file_links) ? profile.medical_file_links.length : 0);

    // Filtered News
    const filteredArticles = newsArticles.filter((art) => {
        const matchesCategory = newsFilter === 'All' || art.category === newsFilter || art.tag === newsFilter;
        const matchesSearch = !newsSearch || art.title.toLowerCase().includes(newsSearch.toLowerCase()) || art.summary.toLowerCase().includes(newsSearch.toLowerCase());
        return matchesCategory && matchesSearch;
    });

    const preferredCategoryOrder = [
        'Emergency Medicine',
        'Cardiology',
        'Pharmacology',
        'Health Tech',
        'Medical Research',
        'Public Health',
        'Transplantology'
    ];
    const presentCategories = new Set(newsArticles.map((art) => art.category).filter(Boolean));
    const orderedPresent = preferredCategoryOrder.filter((cat) => presentCategories.has(cat));
    const extraCategories = [...presentCategories].filter((cat) => !preferredCategoryOrder.includes(cat));
    const categoriesList = ['All', ...(orderedPresent.length > 0 || extraCategories.length > 0 ? [...orderedPresent, ...extraCategories] : preferredCategoryOrder.slice(0, 5))];

    return (
        <div className={`gpt-workspace ${activeSection === 'news' ? 'news-mode' : (isSidebarOpen ? 'sidebar-expanded' : 'sidebar-collapsed')}`}>
            {activeSection === 'chat' && isSidebarOpen && (
                <div
                    className="sidebar-mobile-backdrop"
                    onClick={() => setIsSidebarOpen(false)}
                    aria-hidden="true"
                />
            )}
            {/* =========================================================================
                1) EXTENDABLE & MINIMIZABLE GPT-STYLE SIDEBAR
                (Only appears when the user is on the chat section)
            ========================================================================= */}
            {activeSection === 'chat' && (
                <aside className="gpt-sidebar" aria-label="Sidebar">
                {/* SIDEBAR HEADER */}
                <div className="sidebar-header">
                    <div className="sidebar-brand">
                        <img src="/logo_cross.png" alt="Life-Link" className="sidebar-logo-img" />
                        <span className="sidebar-brand-name">Life-Link</span>
                    </div>
                    <button
                        className="sidebar-collapse-toggle-btn"
                        onClick={toggleSidebar}
                        title="Close sidebar"
                        aria-label="Toggle sidebar"
                    >
                        <span className="toggle-chevron">&lt;</span>
                    </button>
                </div>

                {/* NEW CHAT BUTTON */}
                <div className="sidebar-action-wrap">
                    <button
                        className="new-chat-btn"
                        onClick={() => {
                            handleCreateNewChat();
                            if (window.innerWidth <= 900) setIsSidebarOpen(false);
                        }}
                    >
                        <span className="plus-icon">+</span>
                        <span className="new-chat-text">New chat</span>
                    </button>
                </div>

                {/* NAVIGATION TABS IN SIDEBAR */}
                <div className="sidebar-nav-tabs">
                    <button
                        className={`sidebar-nav-tab ${activeSection === 'chat' ? 'active' : ''}`}
                        onClick={() => {
                            setActiveSection('chat');
                            if (window.innerWidth <= 900) setIsSidebarOpen(false);
                        }}
                    >
                        Medical Chat
                    </button>
                    <button
                        className={`sidebar-nav-tab ${activeSection === 'news' ? 'active' : ''}`}
                        onClick={() => {
                            setActiveSection('news');
                            if (window.innerWidth <= 900) setIsSidebarOpen(false);
                        }}
                    >
                        Health News
                    </button>
                </div>

                {/* CHAT SESSIONS HISTORY */}
                <div className="sidebar-history-section">
                    <div className="sidebar-history-label">Recent Chats</div>
                    <div className="sidebar-chat-list">
                        {activeChats.map((chat) => (
                            <div
                                key={chat.id}
                                className={`sidebar-chat-item ${chat.id === activeChatId && activeSection === 'chat' ? 'active' : ''}`}
                                onClick={() => {
                                    setActiveChatId(chat.id);
                                    setActiveSection('chat');
                                    setOpenChatMenuId(null);
                                    if (window.innerWidth <= 900) setIsSidebarOpen(false);
                                }}
                            >
                                <span className="chat-item-title" title={chat.title}>
                                    {chat.title}
                                </span>
                                <button
                                    type="button"
                                    className={`chat-item-menu-btn ${openChatMenuId === chat.id ? 'open' : ''}`}
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        setOpenChatMenuId((prev) => (prev === chat.id ? null : chat.id));
                                    }}
                                    title="Chat options"
                                    aria-label="Chat options"
                                >
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                                        <circle cx="5" cy="12" r="2" />
                                        <circle cx="12" cy="12" r="2" />
                                        <circle cx="19" cy="12" r="2" />
                                    </svg>
                                </button>

                                {openChatMenuId === chat.id && (
                                    <div
                                        className="chat-item-dropdown"
                                        onClick={(e) => e.stopPropagation()}
                                    >
                                        <button
                                            type="button"
                                            className="chat-dropdown-option"
                                            onClick={() => {
                                                setOpenChatMenuId(null);
                                                handleArchiveChat(chat.id, true);
                                            }}
                                        >
                                            Archive
                                        </button>
                                        <button
                                            type="button"
                                            className="chat-dropdown-option danger"
                                            onClick={() => {
                                                setOpenChatMenuId(null);
                                                setDeleteConfirmChat(chat);
                                            }}
                                        >
                                            Delete
                                        </button>
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                </div>

                {/* =========================================================================
                    REQUIREMENT 2 (Part A): PROFILE SECTION AT BOTTOM OF SIDEBAR
                    Contains all required settings and separate 'Health Data' section
                ========================================================================= */}
                <div className="sidebar-footer-profile" ref={sidebarProfileMenuRef}>
                    {/* User Profile Card */}
                    <div
                        className="sidebar-user-card"
                        onClick={() => setIsSidebarProfileMenuOpen(!isSidebarProfileMenuOpen)}
                    >
                        <div className="sidebar-user-avatar">
                            {user?.name ? user.name.charAt(0).toUpperCase() : 'U'}
                        </div>
                        <div className="sidebar-user-details">
                            <span className="sidebar-user-name">{user?.name}</span>
                            <span className="sidebar-user-id">{user?.healthId}</span>
                        </div>
                        <span className="sidebar-menu-dots">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                                <circle cx="12" cy="5" r="2" />
                                <circle cx="12" cy="12" r="2" />
                                <circle cx="12" cy="19" r="2" />
                            </svg>
                        </span>
                    </div>

                    {/* Popover Menu from Sidebar Profile Card */}
                    {isSidebarProfileMenuOpen && (
                        <div className="sidebar-profile-popover">
                            <button
                                className="popover-item"
                                onClick={() => {
                                    setIsSidebarProfileMenuOpen(false);
                                    setIsHealthDataOpen(true);
                                }}
                            >
                                <span>Health Data & Records</span>
                            </button>
                            <Link
                                to="/health-room"
                                className="popover-item"
                                onClick={() => setIsSidebarProfileMenuOpen(false)}
                            >
                                <span>Health Room</span>
                            </Link>
                            <button
                                className="popover-item"
                                onClick={() => {
                                    setIsSidebarProfileMenuOpen(false);
                                    setIsSettingsOpen(true);
                                }}
                            >
                                <span>Account Settings</span>
                            </button>
                            <Link
                                to="/access-log"
                                className="popover-item"
                                onClick={() => setIsSidebarProfileMenuOpen(false)}
                            >
                                <span>Doctor Access Log</span>
                            </Link>
                            <div className="popover-divider" />
                            <button
                                className="popover-item logout-item"
                                onClick={() => {
                                    setIsSidebarProfileMenuOpen(false);
                                    logout();
                                }}
                            >
                                <span>Logout</span>
                            </button>
                        </div>
                    )}
                </div>
            </aside>
            )}

            {/* =========================================================================
                MAIN VIEW (Chat Area OR News Area)
            ========================================================================= */}
            <main className="gpt-main-content">
                {/* TOP HEADER OF CHAT SECTION */}
                <header className="gpt-top-header">
                    <div className="top-header-left">
                        {activeSection === 'news' ? (
                            <div
                                className="header-brand-news"
                                onClick={() => setActiveSection('chat')}
                                title="Return to Chat"
                            >
                                <img src="/logo_cross.png" alt="Life-Link" className="header-logo-img" />
                                <span className="header-brand-name">Life-Link</span>
                            </div>
                        ) : (
                            !isSidebarOpen && (
                                <button
                                    type="button"
                                    className="sidebar-expand-toggle-btn"
                                    onClick={toggleSidebar}
                                    title="Expand sidebar"
                                    aria-label="Expand sidebar"
                                >
                                    <span className="toggle-chevron">&gt;</span>
                                </button>
                            )
                        )}
                    </div>

                    {/* CENTER MODE SWITCHER: CHAT VS NEWS */}
                    <div className="top-header-center">
                        <div className="section-pill-toggle">
                            <button
                                type="button"
                                className={`pill-toggle-btn ${activeSection === 'chat' ? 'active' : ''}`}
                                onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setActiveSection('chat');
                                }}
                            >
                                Chat
                            </button>
                            <button
                                type="button"
                                className={`pill-toggle-btn ${activeSection === 'news' ? 'active' : ''}`}
                                onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setActiveSection('news');
                                }}
                            >
                                News
                            </button>
                        </div>
                    </div>

                    {/* =========================================================================
                        PROFILE SECTION (Access settings & Health Data privately)
                    ========================================================================= */}
                    <div className="top-header-right">
                        {/* Top-Right Profile Section & Settings */}
                        <div className="top-profile-menu-wrap" ref={topProfileMenuRef}>
                            <button
                                className="top-profile-trigger"
                                onClick={() => setIsProfileDropdownOpen(!isProfileDropdownOpen)}
                                title="Profile & Settings"
                            >
                                <div className="top-avatar">
                                    {user?.name ? user.name.charAt(0).toUpperCase() : 'U'}
                                </div>
                                <span className="top-user-name">{user?.name}</span>
                                <span className="top-chevron">
                                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                        <polyline points="6 9 12 15 18 9"></polyline>
                                    </svg>
                                </span>
                            </button>

                            {/* Dropdown Menu */}
                            {isProfileDropdownOpen && (
                                <div className="top-profile-dropdown" onClick={() => setIsProfileDropdownOpen(false)}>
                                    <div className="dropdown-user-header">
                                        <strong>{user?.name}</strong>
                                        <div className="dropdown-email">{user?.email}</div>
                                        <div className="dropdown-health-id">{user?.healthId}</div>
                                    </div>
                                    <div className="dropdown-divider" />
                                    <button
                                        className="dropdown-link-btn"
                                        onClick={() => setIsHealthDataOpen(true)}
                                    >
                                        Health Data (PDFs & Photos)
                                    </button>
                                    <button
                                        className="dropdown-link-btn"
                                        onClick={() => setIsSettingsOpen(true)}
                                    >
                                        Account & Security Settings
                                    </button>
                                    <Link to="/edit-profile" className="dropdown-link-btn">
                                        Edit Health Profile
                                    </Link>
                                    <Link to="/health-room" className="dropdown-link-btn">
                                        Health Room
                                    </Link>
                                    <Link to="/access-log" className="dropdown-link-btn">
                                        Doctor Access Log
                                    </Link>
                                    <div className="dropdown-divider" />
                                    <button className="dropdown-link-btn dropdown-logout-btn" onClick={logout}>
                                        Logout
                                    </button>
                                </div>
                            )}
                        </div>
                    </div>
                </header>

                {/* =========================================================================
                    SECTION 1: GPT CHAT SECTION
                ========================================================================= */}
                {activeSection === 'chat' && (
                    <div className="chat-section-container">
                        {/* CHAT MESSAGES STREAM */}
                        <div className="chat-messages-scroll-area">
                            {currentChat.messages.length === 0 ? (
                                <div className="chat-empty-hero">
                                    <div className="empty-hero-icon-wrap">
                                        <img src="/logo_cross.png" alt="Life-Link" className="hero-logo-img" />
                                    </div>
                                    <h1 className="empty-hero-title">How can Life-Link assist with your health?</h1>
                                    <p className="empty-hero-subtitle">
                                        Grounded in your personal encrypted health profile, medications, and clinical records.
                                    </p>

                                    {/* 4 GPT-Style Quick Prompt Cards */}
                                    <div className="prompt-cards-grid">
                                        <div
                                            className="prompt-card"
                                            onClick={() => handlePromptSuggestionClick('Review my current medications and list potential interactions or side effects.')}
                                        >
                                            <div className="prompt-card-icon">
                                                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="m10.5 20.5 10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7Z"/><path d="m8.5 8.5 7 7"/></svg>
                                            </div>
                                            <div className="prompt-card-title">Medication Review</div>
                                            <div className="prompt-card-desc">Check active prescriptions and dosages on file.</div>
                                        </div>

                                        <div
                                            className="prompt-card"
                                            onClick={() => handlePromptSuggestionClick('What are my documented allergies and recorded blood group in my emergency profile?')}
                                        >
                                            <div className="prompt-card-icon">
                                                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/></svg>
                                            </div>
                                            <div className="prompt-card-title">Allergies & Blood Type</div>
                                            <div className="prompt-card-desc">Verify emergency alerts for hospital triage.</div>
                                        </div>

                                        <div
                                            className="prompt-card"
                                            onClick={() => handlePromptSuggestionClick('Summarize my complete emergency medical profile for first responders.')}
                                        >
                                            <div className="prompt-card-icon">
                                                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1" ry="1"/></svg>
                                            </div>
                                            <div className="prompt-card-title">Emergency Summary</div>
                                            <div className="prompt-card-desc">Generate an instant doctor-ready brief.</div>
                                        </div>

                                        <div
                                            className="prompt-card"
                                            onClick={() => handlePromptSuggestionClick('Explain my uploaded medical files and document photos in plain language.')}
                                        >
                                            <div className="prompt-card-icon">
                                                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
                                            </div>
                                            <div className="prompt-card-title">Uploaded Scans & PDFs</div>
                                            <div className="prompt-card-desc">Query document scans and lab links.</div>
                                        </div>
                                    </div>
                                </div>
                            ) : (
                                <div className="chat-messages-list">
                                    {currentChat.messages.map((msg, idx) => (
                                        <div
                                            key={idx}
                                            className={`chat-message-row ${msg.role === 'user' ? 'message-user' : 'message-assistant'}`}
                                        >
                                            <div className="message-avatar">
                                                {msg.role === 'user' ? (
                                                    <span>{user?.name ? user.name.charAt(0).toUpperCase() : 'U'}</span>
                                                ) : (
                                                    <img src="/logo_cross.png" alt="AI" className="message-ai-avatar-img" />
                                                )}
                                            </div>

                                            <div className="message-content-wrapper">
                                                <div className="message-header-meta">
                                                    <span className="message-author-name">
                                                        {msg.role === 'user' ? user.name : 'Life-Link'}
                                                    </span>
                                                    {msg.sources && msg.sources.length > 0 && (
                                                        <span className="rag-grounded-pill">
                                                            Document Match ({msg.sources.length})
                                                        </span>
                                                    )}
                                                    {msg.role === 'assistant' && msg.content && tts.isSupported && (() => {
                                                        const speechKey = msg.id || `${currentChat.id}-${idx}`;
                                                        const isSpeakingThis = tts.speakingKey === speechKey;
                                                        return (
                                                            <button
                                                                type="button"
                                                                className={`tts-listen-btn ${isSpeakingThis ? 'speaking' : ''}`}
                                                                onClick={() => tts.toggleSpeak(speechKey, msg.content)}
                                                                title={isSpeakingThis ? 'Stop reading aloud' : 'Read response aloud'}
                                                                aria-label={isSpeakingThis ? 'Stop reading aloud' : 'Read response aloud'}
                                                                aria-pressed={isSpeakingThis}
                                                            >
                                                                {isSpeakingThis ? (
                                                                    <>
                                                                        <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                                                            <rect x="5" y="5" width="14" height="14" rx="2" />
                                                                        </svg>
                                                                        <span>Stop</span>
                                                                    </>
                                                                ) : (
                                                                    <>
                                                                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                                                            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                                                                            <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                                                                            <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                                                                        </svg>
                                                                        <span>Listen</span>
                                                                    </>
                                                                )}
                                                            </button>
                                                        );
                                                    })()}
                                                </div>

                                                {!msg.content ? (
                                                    <div className="typing-indicator" style={{ padding: '6px 0' }}>
                                                        <span className="dot" />
                                                        <span className="dot" />
                                                        <span className="dot" />
                                                        <span className="typing-text">
                                                            {msg.activeTool ? `Executing tool: ${msg.activeTool}...` : 'Consulting clinical AI...'}
                                                        </span>
                                                    </div>
                                                ) : (
                                                    <div className="message-text">
                                                        {msg.content.split('\n\n').map((para, pIdx) => (
                                                            <p key={pIdx}>
                                                                {para.split('\n').map((line, lIdx, arr) => (
                                                                    formatLineWithMarkdown(line, lIdx, lIdx === arr.length - 1)
                                                                ))}
                                                            </p>
                                                        ))}
                                                    </div>
                                                )}

                                                {/* Referenced records chips */}
                                                {msg.referencedRecords && msg.referencedRecords.length > 0 && (
                                                    <div className="message-sources-box">
                                                        <span className="sources-label">Referenced from your Health Data:</span>
                                                        <div className="sources-tags">
                                                            {msg.referencedRecords.map((ref, rIdx) => (
                                                                <span key={rIdx} className="source-tag">{ref}</span>
                                                            ))}
                                                        </div>
                                                    </div>
                                                )}

                                                {/* Document Citations from Python RAG / ChromaDB */}
                                                {msg.sources && msg.sources.length > 0 && (
                                                    <div className="message-sources-box rag-sources-box">
                                                        <span className="sources-label">Cited Documents & Report Pages:</span>
                                                        <div className="sources-tags">
                                                            {msg.sources.map((src, sIdx) => (
                                                                <span key={sIdx} className="source-tag rag-doc-source-tag" title={src.excerpt}>
                                                                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                                                                        <polyline points="14 2 14 8 20 8"/>
                                                                    </svg>
                                                                    {src.file_name} (Page {src.page_number})
                                                                </span>
                                                            ))}
                                                        </div>
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    ))}

                                    <div ref={chatEndRef} />
                                </div>
                            )}
                        </div>

                        {/* GPT FLOATING CHAT INPUT CAPSULE */}
                        <div className="chat-input-bottom-container">
                            {/* Voice Status / Error Banner */}
                            {(voice.isActive || voice.isTranscribing || voice.error) && (
                                <div className={`voice-status-banner ${voice.error ? 'error' : voice.isActive ? 'active' : 'transcribing'}`}>
                                    {voice.error ? (
                                        <>
                                            <span>{voice.error}</span>
                                            <button
                                                type="button"
                                                className="voice-status-close"
                                                onClick={voice.clearError}
                                                aria-label="Dismiss voice notice"
                                            >
                                                &times;
                                            </button>
                                        </>
                                    ) : voice.isTranscribing ? (
                                        <>
                                            <span className="mic-spinner small" aria-hidden="true" />
                                            <span>Transcribing speech...</span>
                                        </>
                                    ) : (
                                        <>
                                            <span className="voice-live-dot" aria-hidden="true" />
                                            <span>
                                                {voice.status === 'recording' ? 'Recording' : 'Listening'} ({Math.floor(voice.elapsedSeconds / 60)}:{String(voice.elapsedSeconds % 60).padStart(2, '0')}) — click mic when done
                                            </span>
                                        </>
                                    )}
                                </div>
                            )}

                            {/* Stop generating floating button */}
                            {isSending && (
                                <div className="stop-generating-container">
                                    <button
                                        type="button"
                                        className="stop-generating-btn"
                                        onClick={handleStopGeneration}
                                        title="Cancel and stop generating response"
                                    >
                                        <span className="stop-square-icon" />
                                        <span>Stop generating</span>
                                    </button>
                                </div>
                            )}

                            <div className={`chat-input-capsule ${voice.isActive ? 'voice-recording' : ''}`}>
                                <button
                                    className="capsule-attach-btn"
                                    onClick={() => setIsHealthDataOpen(true)}
                                    title="Reference / view Health Data (PDFs, photos)"
                                >
                                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>
                                </button>

                                <textarea
                                    ref={textareaRef}
                                    className="capsule-textarea"
                                    placeholder={
                                        voice.isActive
                                            ? "Listening... speak your health question"
                                            : voice.isTranscribing
                                                ? "Transcribing your speech..."
                                                : isSending
                                                    ? "Life-Link is responding... (click Stop to cancel)"
                                                    : "Ask Life-Link about your health, medications, allergies, or documents..."
                                    }
                                    value={inputText}
                                    onChange={handleTextareaChange}
                                    onKeyDown={handleKeyDown}
                                    rows={1}
                                    disabled={isSending || voice.isTranscribing}
                                />

                                <button
                                    type="button"
                                    className={`capsule-mic-btn ${voice.isActive ? 'recording' : ''} ${voice.isTranscribing ? 'transcribing' : ''}`}
                                    onClick={voice.toggleVoice}
                                    disabled={isSending || voice.isTranscribing || !voice.isSupported}
                                    title={
                                        !voice.isSupported
                                            ? 'Voice input is not supported in this browser'
                                            : voice.isTranscribing
                                                ? 'Transcribing speech...'
                                                : voice.isActive
                                                    ? 'Stop voice input'
                                                    : 'Speak your question (Speech-to-Text)'
                                    }
                                    aria-label={voice.isActive ? 'Stop voice input' : 'Start voice input'}
                                    aria-pressed={voice.isActive}
                                >
                                    {voice.isTranscribing ? (
                                        <span className="mic-spinner" aria-hidden="true" />
                                    ) : voice.isActive ? (
                                        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                            <rect x="5" y="5" width="14" height="14" rx="3" />
                                        </svg>
                                    ) : (
                                        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                            <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
                                            <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                                            <line x1="12" y1="19" x2="12" y2="22" />
                                            <line x1="8" y1="22" x2="16" y2="22" />
                                        </svg>
                                    )}
                                </button>

                                {isSending ? (
                                    <button
                                        type="button"
                                        className="capsule-send-btn stop-active"
                                        onClick={handleStopGeneration}
                                        title="Stop generating"
                                        aria-label="Stop generating"
                                    >
                                        <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                                            <rect x="4" y="4" width="16" height="16" rx="2" />
                                        </svg>
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        className={`capsule-send-btn ${inputText.trim() ? 'active' : ''}`}
                                        onClick={() => handleSendMessage()}
                                        disabled={!inputText.trim()}
                                        aria-label="Send prompt"
                                    >
                                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                            <line x1="12" y1="19" x2="12" y2="5"></line>
                                            <polyline points="5 12 12 5 19 12"></polyline>
                                        </svg>
                                    </button>
                                )}
                            </div>

                            <div className="chat-disclaimer-text">
                                Life-Link references your personal encrypted health records. Not a substitute for clinical emergency care.
                            </div>
                        </div>
                    </div>
                )}

                {/* =========================================================================
                    SECTION 2: HEALTH NEWS & ADVISORIES SECTION
                ========================================================================= */}
                {activeSection === 'news' && (
                    <div className="news-section-container">
                        <div className="page-back-row">
                            <BackButton onClick={() => setActiveSection('chat')} label="Back to Chat" />
                        </div>
                        <div className="news-feed-header">
                            <div>
                                <span className="news-kicker">
                                    {newsSourceType === 'curated-fallback' ? 'Curated Clinical Advisories' : 'Live Health & Clinical Feeds'}
                                </span>
                                <h1 className="news-feed-title">Health News & Medical Advisories</h1>
                                <p className="news-feed-desc">
                                    Real-time health reporting from BBC Health, NYTimes Health, NPR Health, KFF Health News, News-Medical, and WHO that you can discuss directly with Life-Link.
                                </p>
                            </div>

                            {/* Search & Refresh */}
                            <div className="news-controls-row">
                                <div className="news-search-box">
                                    <input
                                        type="text"
                                        className="news-search-input"
                                        placeholder="Search medical news..."
                                        value={newsSearch}
                                        onChange={(e) => setNewsSearch(e.target.value)}
                                    />
                                </div>
                                <button
                                    type="button"
                                    className="news-refresh-btn"
                                    onClick={() => loadMedicalNews(true)}
                                    disabled={loadingNews || refreshingNews}
                                    title="Fetch latest medical news"
                                >
                                    {refreshingNews ? 'Refreshing...' : 'Refresh'}
                                </button>
                            </div>
                        </div>

                        {/* Category filter pills */}
                        <div className="news-filter-pills">
                            {categoriesList.map((cat) => (
                                <button
                                    key={cat}
                                    className={`news-filter-btn ${newsFilter === cat ? 'active' : ''}`}
                                    onClick={() => setNewsFilter(cat)}
                                >
                                    {cat}
                                </button>
                            ))}
                        </div>

                        {/* News cards list */}
                        {loadingNews ? (
                            <div className="news-loading-text">Loading verified health news...</div>
                        ) : filteredArticles.length > 0 ? (
                            <div className="news-articles-list">
                                {(() => {
                                    let imageRowCounter = 0;
                                    return filteredArticles.map((art) => {
                                        const hasImage = Boolean(art.imageUrl && !brokenImageIds.has(art.id));
                                        const imageSideClass = hasImage
                                            ? (imageRowCounter++ % 2 === 0 ? 'image-left' : 'image-right')
                                            : 'no-image';

                                        return (
                                            <article key={art.id} className={`news-card ${imageSideClass}`}>
                                                {hasImage && (
                                                    <div className="news-card-media">
                                                        <img
                                                            src={art.imageUrl}
                                                            alt={art.title}
                                                            className="news-card-img"
                                                            loading="lazy"
                                                            referrerPolicy="no-referrer"
                                                            onError={() => {
                                                                setBrokenImageIds((prev) => {
                                                                    const next = new Set(prev);
                                                                    next.add(art.id);
                                                                    return next;
                                                                });
                                                            }}
                                                        />
                                                    </div>
                                                )}

                                                <div className="news-card-body">
                                                    <div className="news-card-top">
                                                        <span className="news-category-badge">{art.category}</span>
                                                        <span className="news-date-text">{art.date} · {art.readTime}</span>
                                                    </div>

                                                    <h2 className="news-article-title">{art.title}</h2>
                                                    <div className="news-source-tag">Source: <strong>{art.source}</strong></div>
                                                    <p className="news-article-summary">{art.summary}</p>

                                                    {art.impact && (
                                                        <div className="news-impact-box">
                                                            <strong>Personal Health Relevance:</strong> {art.impact}
                                                        </div>
                                                    )}

                                                    <div className="news-card-actions">
                                                        {art.url && (
                                                            <a
                                                                href={art.url}
                                                                target="_blank"
                                                                rel="noopener noreferrer"
                                                                className="news-read-link-btn"
                                                            >
                                                                Read Article ↗
                                                            </a>
                                                        )}
                                                        <button
                                                            className="news-discuss-ai-btn"
                                                            onClick={() => handleDiscussArticleInChat(art)}
                                                        >
                                                            Discuss with Life-Link
                                                        </button>
                                                    </div>
                                                </div>
                                            </article>
                                        );
                                    });
                                })()}
                            </div>
                        ) : (
                            <div className="no-news-found">
                                No articles matched your search filter.
                            </div>
                        )}
                    </div>
                )}
            </main>

            {/* =========================================================================
                HEALTH DATA MODAL (PDFs, Images, Emergency QR, Clinical Records)
            ========================================================================= */}
            <HealthDataModal
                isOpen={isHealthDataOpen}
                onClose={() => setIsHealthDataOpen(false)}
                profile={profile}
                user={user}
                qrCodeValue={qrCodeValue}
                token={token}
            />

            {/* =========================================================================
                SETTINGS MODAL (Security, Passwords, Offline Storage)
            ========================================================================= */}
            <SettingsModal
                isOpen={isSettingsOpen}
                onClose={() => setIsSettingsOpen(false)}
                onOpenHealthData={() => setIsHealthDataOpen(true)}
                user={user}
                isOfflineCard={isOfflineCard}
                logout={logout}
                totalFilesCount={totalFilesCount}
                archivedChats={archivedChats}
                onUnarchiveChat={(chatId) => handleArchiveChat(chatId, false, true)}
                onDeleteArchivedChat={(chatId) => performPermanentDeleteChat(chatId)}
            />

            {/* ARCHIVE INSTEAD CONFIRMATION MODAL */}
            {deleteConfirmChat && (
                <div className="health-modal-overlay" onClick={() => setDeleteConfirmChat(null)}>
                    <div className="archive-confirm-modal" onClick={(e) => e.stopPropagation()}>
                        <button
                            type="button"
                            className="archive-confirm-close"
                            onClick={() => setDeleteConfirmChat(null)}
                            aria-label="Cancel"
                        >
                            &times;
                        </button>
                        <h3>Archive instead?</h3>
                        <p>
                            Do you want to archive <strong>{deleteConfirmChat.title}</strong> so you can view it later in Settings, or delete it permanently?
                        </p>
                        <div className="archive-confirm-actions">
                            <button
                                type="button"
                                className="btn-delete-permanent"
                                onClick={() => {
                                    const id = deleteConfirmChat.id;
                                    setDeleteConfirmChat(null);
                                    performPermanentDeleteChat(id);
                                }}
                            >
                                No! Delete Permanently
                            </button>
                            <button
                                type="button"
                                className="btn-archive-instead"
                                onClick={() => {
                                    const id = deleteConfirmChat.id;
                                    setDeleteConfirmChat(null);
                                    handleArchiveChat(id, true);
                                }}
                            >
                                Archive
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
