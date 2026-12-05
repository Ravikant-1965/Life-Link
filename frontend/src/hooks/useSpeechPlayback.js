import { useState, useEffect, useCallback } from 'react';

function sanitizeTextForSpeech(rawText) {
    if (!rawText) return '';
    return String(rawText)
        .replace(/https?:\/\/\S+/g, ' ')
        .replace(/[*_`#>]/g, '')
        .replace(/•/g, ', ')
        .replace(/\s+/g, ' ')
        .trim();
}

export function useSpeechPlayback() {
    const [speakingKey, setSpeakingKey] = useState(null);

    const isSupported = typeof window !== 'undefined' && 'speechSynthesis' in window;

    const stopSpeaking = useCallback(() => {
        if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
            window.speechSynthesis.cancel();
        }
        setSpeakingKey(null);
    }, []);

    useEffect(() => {
        return () => {
            if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
                window.speechSynthesis.cancel();
            }
        };
    }, []);

    const toggleSpeak = useCallback((messageKey, rawText) => {
        if (!isSupported) return;

        if (speakingKey === messageKey) {
            stopSpeaking();
            return;
        }

        const cleanText = sanitizeTextForSpeech(rawText);
        if (!cleanText) return;

        window.speechSynthesis.cancel();

        const utterance = new SpeechSynthesisUtterance(cleanText);
        utterance.rate = 1.0;
        utterance.pitch = 1.0;

        const voices = window.speechSynthesis.getVoices?.() || [];
        const preferredVoice = voices.find((v) => /^en[-_](US|GB|IN|AU)/i.test(v.lang))
            || voices.find((v) => /^en/i.test(v.lang));
        if (preferredVoice) {
            utterance.voice = preferredVoice;
        }

        utterance.onend = () => {
            setSpeakingKey((prev) => (prev === messageKey ? null : prev));
        };
        utterance.onerror = () => {
            setSpeakingKey((prev) => (prev === messageKey ? null : prev));
        };

        setSpeakingKey(messageKey);
        window.speechSynthesis.speak(utterance);
    }, [isSupported, speakingKey, stopSpeaking]);

    return {
        isSupported,
        speakingKey,
        toggleSpeak,
        stopSpeaking
    };
}
