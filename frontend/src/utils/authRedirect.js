const REDIRECT_STORAGE_KEY = 'lifelink_post_auth_redirect';

/**
 * Ensures redirect paths stay strictly internal to prevent open-redirect attacks.
 */
export function sanitizeInternalRedirect(rawPath) {
    if (typeof rawPath !== 'string') return '';
    const trimmed = rawPath.trim();
    if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
        return '';
    }
    return trimmed;
}

export function setPendingAuthRedirect(rawPath) {
    const safe = sanitizeInternalRedirect(rawPath);
    if (safe) {
        try {
            sessionStorage.setItem(REDIRECT_STORAGE_KEY, safe);
        } catch (_e) {}
    }
}

export function getPendingAuthRedirect(queryValue) {
    const fromQuery = sanitizeInternalRedirect(queryValue);
    if (fromQuery) return fromQuery;
    try {
        return sanitizeInternalRedirect(sessionStorage.getItem(REDIRECT_STORAGE_KEY) || '');
    } catch (_e) {
        return '';
    }
}

export function consumePendingAuthRedirect(queryValue) {
    const resolved = getPendingAuthRedirect(queryValue);
    try {
        sessionStorage.removeItem(REDIRECT_STORAGE_KEY);
    } catch (_e) {}
    return resolved;
}
