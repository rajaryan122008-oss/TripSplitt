import { normalizeBaseOrigin } from './shareUrl.ts';

export type WorkspaceTab = 'route' | 'expenses' | 'members' | 'settlement';
export type ThemeMode = 'light' | 'dark';

export interface ToastMessage {
  id: number;
  kind: 'success' | 'info' | 'error';
  text: string;
}

export type AppRoute =
  | { page: 'hub' }
  | { page: 'trip'; code: string }
  | { page: 'join'; code: string }
  | { page: 'terms' }
  | { page: 'privacy' };

function safeDecodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw.trim();
  }
}

export function parseLocationPath(pathname: string, search = ''): AppRoute {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/terms') return { page: 'terms' };
  if (clean === '/privacy') return { page: 'privacy' };
  if (clean.startsWith('/trip/')) {
    const code = safeDecodeSegment(clean.slice(6));
    if (code) return { page: 'trip', code };
  }
  if (clean.startsWith('/join/')) {
    const code = safeDecodeSegment(clean.slice(6));
    if (code) return { page: 'join', code };
  }
  if (search) {
    try {
      const params = new URLSearchParams(search);
      const queryCode = (
        params.get('join') ||
        (clean === '/join' ? params.get('code') : '') ||
        ''
      ).trim();
      if (queryCode) {
        return { page: 'join', code: queryCode };
      }
    } catch {
      // Ignore malformed search query
    }
  }
  if (clean === '/join') {
    return { page: 'join', code: '' };
  }
  return { page: 'hub' };
}

export function getInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem('tripsplit_theme_explicit');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore storage read errors
  }
  return 'dark';
}

export function getInitialCustomShareOrigin(): string {
  try {
    const saved = window.localStorage.getItem('tripsplit_custom_share_origin');
    if (saved) {
      return normalizeBaseOrigin(saved) || '';
    }
  } catch {
    // Ignore storage read errors
  }
  return '';
}
