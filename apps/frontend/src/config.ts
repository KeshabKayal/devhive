/**
 * Runtime endpoints, taken from Vite env vars at build time.
 * In production VITE_API_URL is required; in development it defaults to the
 * local backend.
 */

function trimSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

function resolveApiUrl(): string | null {
  const fromEnv = import.meta.env.VITE_API_URL?.trim();
  if (fromEnv) return trimSlash(fromEnv);
  return import.meta.env.DEV ? 'http://localhost:3001' : null;
}

/** http(s)://host → ws(s)://host */
export function toWsUrl(apiUrl: string): string {
  return apiUrl.replace(/^http/i, 'ws');
}

export const API_URL = resolveApiUrl();
export const WS_URL = import.meta.env.VITE_WS_URL?.trim()
  ? trimSlash(import.meta.env.VITE_WS_URL.trim())
  : API_URL
    ? toWsUrl(API_URL)
    : null;

/** Set when the build is missing its API URL, so the UI can explain instead of failing silently. */
export const CONFIG_ERROR = API_URL ? null : 'VITE_API_URL is not set for this build.';
