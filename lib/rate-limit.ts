import { getServiceClient } from '@/lib/picks-db';
import { createHmac } from 'node:crypto';
import { getAdminSessionSecret } from '@/lib/admin-session-secret';

interface RateLimitConfig {
    windowMs: number;   // Time window in milliseconds
    maxRequests: number; // Max requests in window
}

export const RATE_LIMITS: Record<string, RateLimitConfig> = {
    'signup-otp': { windowMs: 600000, maxRequests: 3 },       // 3 per 10 min
    'verify-otp': { windowMs: 1800000, maxRequests: 5 },      // 5 per 30 min for Picks verification
    'admin-verify-otp': { windowMs: 600000, maxRequests: 5 }, // 5 admin code attempts per 10 min
    'admin-signin': { windowMs: 600000, maxRequests: 10 },   // 10 admin password attempts per 10 min
    'recover-token': { windowMs: 900000, maxRequests: 5 },    // 5 recovery-token exchanges per 15 min
    'reset-password': { windowMs: 600000, maxRequests: 3 },   // 3 reset requests per 10 min
    'signin': { windowMs: 300000, maxRequests: 10 },           // 10 per 5 min
    'create-post': { windowMs: 3600000, maxRequests: 5 },      // 5 per hour
    'create-comment': { windowMs: 300000, maxRequests: 10 },   // 10 per 5 min
    'vote': { windowMs: 60000, maxRequests: 60 },              // 60 per min
};

const fallbackLimits = new Map<string, { windowStartedAt: number; requestCount: number }>();
let fallbackWarningLogged = false;
let fallbackChecks = 0;

function checkInMemoryRateLimit(
    identifierHash: string,
    action: string,
    config: RateLimitConfig
): { allowed: boolean; retryAfterMs: number; available: boolean } {
    const now = Date.now();
    const key = `${action}:${identifierHash}`;
    const current = fallbackLimits.get(key);

    if (!current || now - current.windowStartedAt >= config.windowMs) {
        fallbackLimits.set(key, { windowStartedAt: now, requestCount: 1 });
        return { allowed: true, retryAfterMs: 0, available: true };
    }

    if (current.requestCount >= config.maxRequests) {
        return {
            allowed: false,
            retryAfterMs: Math.max(0, config.windowMs - (now - current.windowStartedAt)),
            available: true,
        };
    }

    current.requestCount += 1;
    return { allowed: true, retryAfterMs: 0, available: true };
}

export async function checkRateLimit(
    identifier: string,
    action: string
): Promise<{ allowed: boolean; retryAfterMs: number; available: boolean }> {
    const config = RATE_LIMITS[action];
    if (!config) {
        console.error(`Unknown rate-limit action: ${action}`);
        return { allowed: false, retryAfterMs: 60000, available: false };
    }

    try {
        const identifierHash = createHmac('sha256', getAdminSessionSecret())
            .update(identifier)
            .digest('hex');
        const serviceClient = getServiceClient();
        const { data, error } = await serviceClient.rpc('check_rate_limit', {
            p_identifier: identifierHash,
            p_action: action,
            p_max_requests: config.maxRequests,
            p_window_seconds: Math.floor(config.windowMs / 1000)
        });

        if (error) {
            if (!fallbackWarningLogged) {
                console.error('Rate limit RPC unavailable; using per-instance limits:', error.code, error.message);
                fallbackWarningLogged = true;
            }
            return checkInMemoryRateLimit(identifierHash, action, config);
        }

        return { allowed: !!data, retryAfterMs: data ? 0 : config.windowMs, available: true };
    } catch (err) {
        if (!fallbackWarningLogged) {
            console.error('Rate limit exception; using per-instance limits:', err);
            fallbackWarningLogged = true;
        }
        const fallbackId = createHmac('sha256', 'process-local-rate-limit')
            .update(identifier)
            .digest('hex');
        return checkInMemoryRateLimit(fallbackId, action, config);
    } finally {
        fallbackChecks += 1;
        if (fallbackChecks % 257 === 0 || fallbackLimits.size > 5000) {
            const now = Date.now();
            for (const [key, value] of fallbackLimits) {
                const configForAction = RATE_LIMITS[key.slice(0, key.indexOf(':'))];
                if (!configForAction || now - value.windowStartedAt >= configForAction.windowMs) {
                    fallbackLimits.delete(key);
                }
            }
        }
    }
}

// Simple HTML tag stripper for XSS prevention with while loop to catch double encoding
export function sanitizeText(input: string): string {
    let current = input || "";
    let previous = "";
    while (current !== previous) {
        previous = current;
        current = current
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&amp;/g, '&');
        current = current.replace(/<[^>]*>/g, '');
    }
    return current.trim();
}

// Email domain validation
export function isAllowedEmailDomain(email: string): boolean {
    const allowedDomains = [
        'cev.ac.in',
        'gmail.com',
        'outlook.com',
        'yahoo.com',
        'hotmail.com',
    ];
    const domain = email.split('@')[1]?.toLowerCase();
    return allowedDomains.includes(domain);
}
