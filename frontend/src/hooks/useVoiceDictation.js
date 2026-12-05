import { useState, useRef, useEffect, useCallback } from 'react';
import api from '../api';

const MAX_RECORDING_SECONDS = 60;

function pickSupportedAudioMimeType() {
    if (typeof window === 'undefined' || typeof window.MediaRecorder === 'undefined') {
        return '';
    }
    const candidates = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4',
        'audio/ogg;codecs=opus',
        'audio/ogg'
    ];
    return candidates.find((type) => window.MediaRecorder.isTypeSupported?.(type)) || '';
}

function joinTranscriptWithBase(baseText, spokenText) {
    const cleanBase = (baseText || '').trimEnd();
    const cleanSpoken = (spokenText || '').trim();
    if (!cleanBase) return cleanSpoken;
    if (!cleanSpoken) return cleanBase;
    return `${cleanBase} ${cleanSpoken}`;
}

export function useVoiceDictation({ currentText, onTranscriptChange, token }) {
    const [status, setStatus] = useState('idle'); // 'idle' | 'listening' | 'recording' | 'transcribing'
    const [error, setError] = useState('');
    const [elapsedSeconds, setElapsedSeconds] = useState(0);

    const recognitionRef = useRef(null);
    const mediaRecorderRef = useRef(null);
    const mediaStreamRef = useRef(null);
    const audioChunksRef = useRef([]);
    const timerRef = useRef(null);
    const baseTextRef = useRef('');
    const latestCallbackRef = useRef(onTranscriptChange);
    const skipUploadOnStopRef = useRef(false);

    latestCallbackRef.current = onTranscriptChange;

    const hasSpeechApi = typeof window !== 'undefined'
        && Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
    const hasMediaRecorder = typeof window !== 'undefined'
        && Boolean(navigator.mediaDevices?.getUserMedia && typeof window.MediaRecorder !== 'undefined');
    const isSupported = hasSpeechApi || hasMediaRecorder;

    const clearTimer = useCallback(() => {
        if (timerRef.current) {
            clearInterval(timerRef.current);
            timerRef.current = null;
        }
    }, []);

    const releaseMediaStream = useCallback(() => {
        if (mediaStreamRef.current) {
            mediaStreamRef.current.getTracks().forEach((track) => track.stop());
            mediaStreamRef.current = null;
        }
    }, []);

    const stopVoice = useCallback((cancelOnly = false) => {
        clearTimer();
        setElapsedSeconds(0);

        if (recognitionRef.current) {
            const rec = recognitionRef.current;
            recognitionRef.current = null;
            try {
                if (cancelOnly) {
                    rec.abort();
                } else {
                    rec.stop();
                }
            } catch (_err) {}
            setStatus('idle');
            return;
        }

        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
            skipUploadOnStopRef.current = Boolean(cancelOnly);
            try {
                mediaRecorderRef.current.stop();
            } catch (_err) {
                releaseMediaStream();
                setStatus('idle');
            }
            return;
        }

        releaseMediaStream();
        setStatus((prev) => (prev === 'transcribing' ? prev : 'idle'));
    }, [clearTimer, releaseMediaStream]);

    useEffect(() => {
        return () => {
            clearTimer();
            if (recognitionRef.current) {
                try {
                    recognitionRef.current.abort();
                } catch (_err) {}
                recognitionRef.current = null;
            }
            if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
                skipUploadOnStopRef.current = true;
                try {
                    mediaRecorderRef.current.stop();
                } catch (_err) {}
            }
            releaseMediaStream();
        };
    }, [clearTimer, releaseMediaStream]);

    const startMediaRecorderFallback = useCallback(async (seedText) => {
        if (!hasMediaRecorder) {
            setError('Voice input is not supported in this browser. Try Chrome, Safari, Edge, or Firefox over HTTPS.');
            setStatus('idle');
            return;
        }

        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            mediaStreamRef.current = stream;
            audioChunksRef.current = [];
            skipUploadOnStopRef.current = false;

            const mimeType = pickSupportedAudioMimeType();
            const recorder = mimeType
                ? new window.MediaRecorder(stream, { mimeType })
                : new window.MediaRecorder(stream);

            mediaRecorderRef.current = recorder;

            recorder.ondataavailable = (event) => {
                if (event.data && event.data.size > 0) {
                    audioChunksRef.current.push(event.data);
                }
            };

            recorder.onerror = () => {
                clearTimer();
                releaseMediaStream();
                mediaRecorderRef.current = null;
                setStatus('idle');
                setError('Microphone recording failed. Please check your audio device and try again.');
            };

            recorder.onstop = async () => {
                clearTimer();
                const shouldSkip = skipUploadOnStopRef.current;
                skipUploadOnStopRef.current = false;
                const chunks = audioChunksRef.current;
                audioChunksRef.current = [];
                mediaRecorderRef.current = null;
                const recordedType = recorder.mimeType || mimeType || 'audio/webm';
                releaseMediaStream();

                if (shouldSkip || chunks.length === 0) {
                    setElapsedSeconds(0);
                    setStatus('idle');
                    return;
                }

                const blob = new Blob(chunks, { type: recordedType });
                if (blob.size < 400) {
                    setElapsedSeconds(0);
                    setStatus('idle');
                    setError('Recording was too short. Please try speaking again.');
                    return;
                }

                setStatus('transcribing');
                setElapsedSeconds(0);

                try {
                    const ext = recordedType.includes('mp4')
                        ? 'm4a'
                        : recordedType.includes('ogg')
                            ? 'ogg'
                            : 'webm';
                    const formData = new FormData();
                    formData.append('audio', blob, `voice-query.${ext}`);

                    const res = await api.post('/api/chat/transcribe', formData, {
                        headers: {
                            Authorization: `Bearer ${token}`,
                            'Content-Type': 'multipart/form-data'
                        }
                    });

                    const transcript = (res.data?.transcript || '').trim();
                    if (!transcript) {
                        setError('No clear speech detected. Please speak closer to your microphone.');
                    } else {
                        latestCallbackRef.current(joinTranscriptWithBase(seedText, transcript));
                    }
                } catch (err) {
                    const msg = err.response?.data?.message || 'Unable to transcribe audio right now. Please try again.';
                    setError(msg);
                } finally {
                    setStatus('idle');
                }
            };

            recorder.start(250);
            setStatus('recording');
            setElapsedSeconds(0);

            timerRef.current = setInterval(() => {
                setElapsedSeconds((prev) => {
                    const next = prev + 1;
                    if (next >= MAX_RECORDING_SECONDS) {
                        stopVoice(false);
                    }
                    return next;
                });
            }, 1000);
        } catch (err) {
            clearTimer();
            releaseMediaStream();
            setStatus('idle');
            if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
                setError('Microphone permission denied. Please allow mic access in your browser settings.');
            } else if (err?.name === 'NotFoundError' || err?.name === 'DevicesNotFoundError') {
                setError('No microphone device found.');
            } else {
                setError('Could not access microphone. Ensure you are on HTTPS or localhost.');
            }
        }
    }, [clearTimer, hasMediaRecorder, releaseMediaStream, stopVoice, token]);

    const startSpeechRecognition = useCallback((seedText) => {
        const SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SpeechRecognitionCtor) {
            startMediaRecorderFallback(seedText);
            return;
        }

        try {
            const recognition = new SpeechRecognitionCtor();
            recognition.continuous = true;
            recognition.interimResults = true;
            recognition.lang = navigator.language || 'en-US';
            recognitionRef.current = recognition;

            let switchedToFallback = false;

            recognition.onstart = () => {
                setStatus('listening');
                setElapsedSeconds(0);
                clearTimer();
                timerRef.current = setInterval(() => {
                    setElapsedSeconds((prev) => {
                        const next = prev + 1;
                        if (next >= MAX_RECORDING_SECONDS) {
                            stopVoice(false);
                        }
                        return next;
                    });
                }, 1000);
            };

            recognition.onresult = (event) => {
                let transcript = '';
                for (let i = 0; i < event.results.length; i += 1) {
                    transcript += event.results[i][0]?.transcript || '';
                }
                const combined = joinTranscriptWithBase(baseTextRef.current, transcript);
                latestCallbackRef.current(combined);
            };

            recognition.onerror = (event) => {
                const errCode = event?.error;
                if (errCode === 'aborted') {
                    return;
                }

                clearTimer();
                recognitionRef.current = null;

                // Seamless fallback to MediaRecorder if browser blocks Web Speech cloud service
                if ((errCode === 'service-not-allowed' || errCode === 'network') && hasMediaRecorder) {
                    switchedToFallback = true;
                    setStatus('idle');
                    startMediaRecorderFallback(seedText);
                    return;
                }

                setStatus('idle');
                setElapsedSeconds(0);

                if (errCode === 'not-allowed') {
                    setError('Microphone permission denied. Please allow mic access in your browser settings.');
                } else if (errCode === 'audio-capture') {
                    setError('No microphone detected on this device.');
                } else if (errCode === 'no-speech') {
                    setError('No speech detected. Click the mic and try speaking clearly.');
                } else {
                    setError('Voice recognition interrupted. Please try again.');
                }
            };

            recognition.onend = () => {
                if (switchedToFallback) return;
                clearTimer();
                recognitionRef.current = null;
                setElapsedSeconds(0);
                setStatus('idle');
            };

            recognition.start();
        } catch (_err) {
            recognitionRef.current = null;
            startMediaRecorderFallback(seedText);
        }
    }, [clearTimer, hasMediaRecorder, startMediaRecorderFallback, stopVoice]);

    const toggleVoice = useCallback(() => {
        setError('');

        if (status === 'transcribing') {
            return;
        }

        if (status === 'listening' || status === 'recording') {
            stopVoice(false);
            return;
        }

        if (!isSupported) {
            setError('Voice input is not supported in this browser.');
            return;
        }

        const seed = currentText || '';
        baseTextRef.current = seed;

        if (hasSpeechApi) {
            startSpeechRecognition(seed);
        } else {
            startMediaRecorderFallback(seed);
        }
    }, [currentText, hasSpeechApi, isSupported, startMediaRecorderFallback, startSpeechRecognition, status, stopVoice]);

    const clearError = useCallback(() => setError(''), []);

    return {
        status,
        error,
        elapsedSeconds,
        isSupported,
        isActive: status === 'listening' || status === 'recording',
        isTranscribing: status === 'transcribing',
        toggleVoice,
        stopVoice,
        clearError
    };
}
