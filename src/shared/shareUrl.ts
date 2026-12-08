export type InviteOriginMode =
  | 'public'
  | 'aistudio-shared'
  | 'preview-unpublished'
  | 'lan'
  | 'local';

export interface InviteConfigResponse {
  mode: InviteOriginMode;
  isPubliclyAccessible: boolean;
  recommendedOrigin: string;
  sharedAppOrigin: string | null;
  lanOrigins: string[];
  requestOrigin: string | null;
}

export interface ResolvedShareOrigin {
  origin: string;
  mode: InviteOriginMode | 'custom';
  isExternalReady: boolean;
  requiresDeployment: boolean;
  isLocalOnly: boolean;
  isAiStudioDevPreview: boolean;
  warning: string | null;
}

export function normalizeBaseOrigin(raw: string): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed || trimmed === 'MY_APP_URL' || trimmed.includes('MY_APP_URL')) {
    return null;
  }
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
    ? trimmed
    : /^([a-zA-Z0-9.-]+|\d{1,3}(?:\.\d{1,3}){3})(:\d+)?(\/.*)?$/.test(trimmed)
      ? `${/^(localhost|127\.0\.0\.1|192\.168\.|10\.|172\.)/.test(trimmed) ? 'http' : 'https'}://${trimmed}`
      : trimmed;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower === '[::1]' ||
    lower === '0.0.0.0' ||
    lower.endsWith('.localhost')
  );
}

export function toAiStudioSharedOrigin(origin: string): string | null {
  try {
    const parsed = new URL(origin);
    if (parsed.hostname.startsWith('ais-dev-')) {
      parsed.hostname = `ais-pre-${parsed.hostname.slice('ais-dev-'.length)}`;
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

export function resolveEffectiveShareOrigin(
  config: InviteConfigResponse | null,
  customOrigin: string,
  browserOrigin: string
): ResolvedShareOrigin {
  const normalizedCustom = normalizeBaseOrigin(customOrigin);
  if (normalizedCustom) {
    const customParsed = new URL(normalizedCustom);
    const isCustomLoopback = isLoopbackHostname(customParsed.hostname);
    const isCustomDev = customParsed.hostname.startsWith('ais-dev-');
    const isHttps = customParsed.protocol === 'https:';
    const ready = !isCustomLoopback && !isCustomDev;
    return {
      origin: normalizedCustom,
      mode: 'custom',
      isExternalReady: ready,
      requiresDeployment: !ready,
      isLocalOnly: isCustomLoopback,
      isAiStudioDevPreview: isCustomDev,
      warning: isCustomLoopback
        ? 'Custom URL points to localhost, which only opens on this device.'
        : isCustomDev
          ? 'Private ais-dev preview URLs require developer sign-in and do not work on external phones.'
          : !isHttps
            ? 'Using custom HTTP URL. For external mobile networks, a public HTTPS deployment URL is recommended.'
            : null,
    };
  }

  const normalizedBrowser = normalizeBaseOrigin(browserOrigin) || '';
  let browserHostname = '';
  try {
    browserHostname = normalizedBrowser ? new URL(normalizedBrowser).hostname : '';
  } catch {
    browserHostname = '';
  }

  // When running on the actual deployed public domain or live Shared App URL, use it directly
  if (
    normalizedBrowser &&
    !isLoopbackHostname(browserHostname) &&
    !browserHostname.startsWith('ais-dev-')
  ) {
    return {
      origin: normalizedBrowser,
      mode: browserHostname.startsWith('ais-pre-') ? 'aistudio-shared' : 'public',
      isExternalReady: true,
      requiresDeployment: false,
      isLocalOnly: false,
      isAiStudioDevPreview: false,
      warning: null,
    };
  }

  if (config) {
    const rec = normalizeBaseOrigin(config.recommendedOrigin);
    if ((config.mode === 'public' || config.mode === 'aistudio-shared') && rec) {
      return {
        origin: rec,
        mode: config.mode,
        isExternalReady: true,
        requiresDeployment: false,
        isLocalOnly: false,
        isAiStudioDevPreview: false,
        warning: null,
      };
    }

    if (config.mode === 'preview-unpublished') {
      const target = normalizeBaseOrigin(config.sharedAppOrigin || '') || '';
      return {
        origin: target,
        mode: 'preview-unpublished',
        isExternalReady: false,
        requiresDeployment: true,
        isLocalOnly: false,
        isAiStudioDevPreview: true,
        warning:
          'You are currently on a private AI Studio preview (ais-dev). External phones cannot open this URL until you Publish or Share the app to activate a live HTTPS domain.',
      };
    }

    if (config.mode === 'lan' && rec) {
      return {
        origin: rec,
        mode: 'lan',
        isExternalReady: false,
        requiresDeployment: true,
        isLocalOnly: false,
        isAiStudioDevPreview: false,
        warning:
          'Using local Wi-Fi IP — phones on the same Wi-Fi can join, but external mobile networks require a public HTTPS deployment.',
      };
    }
  }

  // Fallback before config loads when on ais-dev- preview
  const fallbackAiStudioShared = toAiStudioSharedOrigin(normalizedBrowser);
  if (fallbackAiStudioShared) {
    return {
      origin: fallbackAiStudioShared,
      mode: 'preview-unpublished',
      isExternalReady: false,
      requiresDeployment: true,
      isLocalOnly: false,
      isAiStudioDevPreview: true,
      warning:
        'You are viewing a private AI Studio preview. Publish or Share the app to activate a live public HTTPS link for external phones.',
    };
  }

  const isLocalBrowser = browserHostname ? isLoopbackHostname(browserHostname) : false;
  return {
    origin: isLocalBrowser ? '' : normalizedBrowser,
    mode: isLocalBrowser ? 'local' : 'public',
    isExternalReady: !isLocalBrowser && Boolean(normalizedBrowser),
    requiresDeployment: isLocalBrowser || !normalizedBrowser,
    isLocalOnly: isLocalBrowser,
    isAiStudioDevPreview: false,
    warning: isLocalBrowser
      ? 'Running on localhost — external phones cannot reach localhost. Deploy the app over HTTPS or configure APP_URL.'
      : null,
  };
}

export function buildTripInviteUrl(origin: string, joinCode: string): string {
  const cleanCode = encodeURIComponent(joinCode.trim().toUpperCase());
  const cleanOrigin = (origin || '').replace(/\/+$/, '');
  return cleanOrigin ? `${cleanOrigin}/join/${cleanCode}` : `/join/${cleanCode}`;
}
