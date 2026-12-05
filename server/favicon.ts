import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';

// SHA-256 hash of Google's generic 726-byte default globe fallback PNG
const GOOGLE_DEFAULT_GLOBE_BYTES = 726;

const ALLOWED_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/x-icon',
  'image/vnd.microsoft.icon',
]);

const MAX_ICON_BYTES = 256 * 1024;
const MAX_HTML_BYTES = 256 * 1024;

export function validateExternalHttpUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.hostname) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function isPrivateOrReservedIp(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((p) => Number.isNaN(p))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (family === 6) {
    const normalized = ip.toLowerCase();
    if (
      normalized === '::' ||
      normalized === '::1' ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('fe80') ||
      normalized.startsWith('::ffff:127.') ||
      normalized.startsWith('::ffff:10.') ||
      normalized.startsWith('::ffff:192.168.') ||
      normalized.startsWith('::ffff:169.254.')
    ) {
      return true;
    }
    return false;
  }
  return true;
}

async function assertPublicTarget(parsedUrl: URL): Promise<boolean> {
  const host = parsedUrl.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return false;
  }
  if (net.isIP(host)) {
    return !isPrivateOrReservedIp(host);
  }
  try {
    const records = await dns.lookup(host, { all: true });
    if (!records.length) return false;
    return records.every((rec) => !isPrivateOrReservedIp(rec.address));
  } catch {
    return false;
  }
}

async function safeFetchBytes(
  targetUrl: URL,
  maxBytes: number,
  redirectsLeft = 2
): Promise<{ contentType: string; buffer: Buffer } | null> {
  if (!(await assertPublicTarget(targetUrl))) {
    return null;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);

  try {
    const res = await fetch(targetUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        'User-Agent': 'RidgeHQ-FaviconFetcher/1.0',
        Accept: 'image/*,text/html;q=0.9',
      },
    });

    if (res.status >= 300 && res.status < 400 && redirectsLeft > 0) {
      const location = res.headers.get('location');
      if (!location) return null;
      const nextUrl = validateExternalHttpUrl(new URL(location, targetUrl).toString());
      if (!nextUrl) return null;
      return safeFetchBytes(nextUrl, maxBytes, redirectsLeft - 1);
    }

    if (!res.ok) {
      return null;
    }

    const contentLength = Number(res.headers.get('content-length') || '0');
    if (contentLength > maxBytes) {
      return null;
    }

    const reader = res.body?.getReader();
    if (!reader) return null;

    const chunks: Uint8Array[] = [];
    let total = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          return null;
        }
        chunks.push(value);
      }
    }

    const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    return {
      contentType,
      buffer: Buffer.concat(chunks),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function extractIconCandidatesFromHtml(html: string, baseUrl: URL): URL[] {
  const candidates: URL[] = [];
  const linkTags = html.match(/<link\b[^>]*>/gi) || [];

  for (const tag of linkTags) {
    const relMatch = tag.match(/\brel\s*=\s*["']([^"']+)["']/i);
    const hrefMatch = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i);
    if (!relMatch || !hrefMatch) continue;
    const rel = relMatch[1].toLowerCase();
    if (rel.includes('icon') || rel.includes('apple-touch-icon')) {
      try {
        const resolved = validateExternalHttpUrl(new URL(hrefMatch[1], baseUrl).toString());
        if (resolved) {
          candidates.push(resolved);
        }
      } catch {
        // ignore invalid href
      }
    }
  }

  return candidates;
}

export async function fetchSiteFaviconDataUrl(rawSiteUrl: string): Promise<string | null> {
  const parsed = validateExternalHttpUrl(rawSiteUrl);
  if (!parsed) return null;

  const tryImageUrl = async (imgUrl: URL, minBytes = 1): Promise<string | null> => {
    const result = await safeFetchBytes(imgUrl, MAX_ICON_BYTES);
    if (!result || result.buffer.length < minBytes) return null;
    const mime = result.contentType === 'image/jpg' ? 'image/jpeg' : result.contentType;
    if (!ALLOWED_IMAGE_MIMES.has(mime)) return null;
    return `data:${mime};base64,${result.buffer.toString('base64')}`;
  };

  // 1. Try parsing HTML head for high-res icons directly from site
  const pageResult = await safeFetchBytes(parsed, MAX_HTML_BYTES);
  if (pageResult && pageResult.contentType.includes('text/html')) {
    const html = pageResult.buffer.toString('utf8');
    const candidates = extractIconCandidatesFromHtml(html, parsed);
    for (const candidate of candidates.slice(0, 4)) {
      const dataUrl = await tryImageUrl(candidate);
      if (dataUrl) return dataUrl;
    }
  }

  // 2. Fallback to /favicon.ico at site origin
  const rootFavicon = validateExternalHttpUrl(`${parsed.origin}/favicon.ico`);
  if (rootFavicon) {
    const dataUrl = await tryImageUrl(rootFavicon);
    if (dataUrl) return dataUrl;
  }

  // 3. Fallback to Google S2 128px favicon service (skip generic 726-byte default globe)
  const googleS2Url = validateExternalHttpUrl(
    `https://www.google.com/s2/favicons?domain=${encodeURIComponent(parsed.hostname)}&sz=128`
  );
  if (googleS2Url) {
    const result = await safeFetchBytes(googleS2Url, MAX_ICON_BYTES);
    if (result && result.buffer.length > 0) {
      const mime = result.contentType === 'image/jpg' ? 'image/jpeg' : result.contentType;
      const hash = crypto.createHash('sha256').update(result.buffer).digest('hex');
      const isGenericGlobe =
        result.buffer.length === GOOGLE_DEFAULT_GLOBE_BYTES &&
        hash === 'f9b036c20a2f43d988101c134321c97b50f8241155f9bc8972d10e48f1f4097f';
      if (
        ALLOWED_IMAGE_MIMES.has(mime) &&
        !isGenericGlobe &&
        result.buffer.length !== GOOGLE_DEFAULT_GLOBE_BYTES
      ) {
        return `data:${mime};base64,${result.buffer.toString('base64')}`;
      }
    }
  }

  // 4. Fallback to DuckDuckGo icon service
  const ddgUrl = validateExternalHttpUrl(
    `https://icons.duckduckgo.com/ip3/${encodeURIComponent(parsed.hostname)}.ico`
  );
  if (ddgUrl) {
    const dataUrl = await tryImageUrl(ddgUrl, 100);
    if (dataUrl) return dataUrl;
  }

  return null;
}

export function isValidUploadedIconDataUrl(dataUrl: string): boolean {
  if (!dataUrl || dataUrl.length > 1_600_000) return false;
  const match = dataUrl.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,[A-Za-z0-9+/=]+$/);
  return Boolean(match);
}
