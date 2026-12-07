import { createHmac } from 'node:crypto';

const DEVELOPMENT_SECRET = 'development-only-admin-session-secret';

export function getAdminSessionSecret(): Uint8Array {
    const configuredSecret = process.env.SESSION_MARKER_SECRET;
    if (!configuredSecret && process.env.NODE_ENV === 'production') {
        const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
        if (!serviceRoleKey) {
            throw new Error('Configure SESSION_MARKER_SECRET or SUPABASE_SERVICE_ROLE_KEY in production.');
        }

        // Keep auth and rate limiting available when a dedicated marker secret
        // was not configured. Domain separation prevents reusing the service
        // key directly as a signing key.
        return createHmac('sha256', serviceRoleKey)
            .update('foss-admin-session-marker-v1')
            .digest();
    }

    const secret = configuredSecret || DEVELOPMENT_SECRET;
    if (new TextEncoder().encode(secret).byteLength < 32) {
        throw new Error('SESSION_MARKER_SECRET must be at least 32 bytes long.');
    }

    return new TextEncoder().encode(secret);
}
