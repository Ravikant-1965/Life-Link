const crypto = require('crypto');

function deriveKey(overrideSecret) {
    const rawSecret = (overrideSecret !== undefined ? overrideSecret : process.env.ENCRYPTION_KEY || '').trim();
    if (!rawSecret) {
        throw new Error('ENCRYPTION_KEY environment variable is required. Set a strong secret in backend/.env before starting the server.');
    }
    return crypto.createHash('sha256').update(rawSecret).digest();
}

function ensureEncryptionKeyConfigured() {
    deriveKey();
}

function encryptText(text, overrideSecret) {
    if (!text || typeof text !== 'string') {
        return text;
    }

    if (text.startsWith('enc:v1:')) {
        return text;
    }

    try {
        const key = deriveKey(overrideSecret);
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
        let encrypted = cipher.update(text, 'utf8', 'hex');
        encrypted += cipher.final('hex');
        const tag = cipher.getAuthTag().toString('hex');

        return `enc:v1:${iv.toString('hex')}:${tag}:${encrypted}`;
    } catch (error) {
        console.error('Encryption failed:', error.message);
        throw error;
    }
}

function decryptText(text, overrideSecret) {
    if (!text || typeof text !== 'string') {
        return text;
    }

    if (!text.startsWith('enc:v1:')) {
        return text;
    }

    try {
        const parts = text.split(':');
        if (parts.length !== 5) {
            return text;
        }

        const key = deriveKey(overrideSecret);
        const ivHex = parts[2];
        const tagHex = parts[3];
        const encryptedHex = parts[4];

        const iv = Buffer.from(ivHex, 'hex');
        const tag = Buffer.from(tagHex, 'hex');

        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAuthTag(tag);
        let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
        decrypted += decipher.final('utf8');

        return decrypted;
    } catch (error) {
        console.error('Decryption error:', error.message);
        return text;
    }
}

module.exports = {
    encryptText,
    decryptText,
    ensureEncryptionKeyConfigured
};
