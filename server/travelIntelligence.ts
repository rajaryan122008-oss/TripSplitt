import { GoogleGenAI, Type, type GenerateContentResponse } from '@google/genai';
import {
  getCachedDestinationImage,
  getCachedStopGuide,
  setCachedDestinationImage,
  setCachedStopGuide,
} from './db.ts';
import { CURATED_DESTINATION_GUIDES } from './guides/curatedGuides.ts';
import type {
  DestinationImageInfo,
  GroundingSourceLink,
  GuideCategories,
  GuideRecommendationItem,
  StopSuggestionResult,
} from '../src/shared/types.ts';

const WIKI_USER_AGENT = 'TripSplit/1.0 (https://tripsplit.app; mailto:support@tripsplit.app)';
const IMAGE_CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days
const FALLBACK_CACHE_TTL_MS = 1000 * 60 * 60 * 2; // 2 hours
const GUIDE_CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

const inFlightImages = new Map<string, Promise<DestinationImageInfo>>();

interface WikiQueryPage {
  title?: string;
  index?: number;
  pageimage?: string;
  fullurl?: string;
  extract?: string;
  thumbnail?: { source?: string };
  coordinates?: Array<{ lat?: number; lon?: number }>;
  imageinfo?: Array<{
    thumburl?: string;
    url?: string;
    mime?: string;
    extmetadata?: { LicenseShortName?: { value?: string } };
  }>;
}

interface WikiApiResponse {
  query?: {
    pages?: Record<string, WikiQueryPage>;
    search?: Array<{ title?: string }>;
    geosearch?: Array<{ title?: string; dist?: number }>;
  };
  parse?: {
    title?: string;
    sections?: Array<{ index: string; line: string }>;
    wikitext?: { '*'?: string };
  };
}

interface NominatimHit {
  lat?: string;
  lon?: string;
  name?: string;
  display_name?: string;
}

interface GeminiGuidePayload {
  estimatedTravelTime?: unknown;
  overview?: unknown;
  attractions?: unknown;
  hiddenGems?: unknown;
  sightseeing?: unknown;
  restaurants?: unknown;
  localDishes?: unknown;
  travelTips?: unknown;
}

export class GuideGenerationError extends Error {
  status: number;
  constructor(message: string, status = 503) {
    super(message);
    this.status = status;
  }
}

async function safeFetchJson<T = WikiApiResponse>(
  url: string,
  timeoutMs = 6500
): Promise<T | null> {
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': WIKI_USER_AGENT,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('json')) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function isCleanPhotoUrl(url: string, title = ''): boolean {
  if (!url || !url.startsWith('https://')) return false;
  if (!/\.(jpe?g|webp)(\?|$)/i.test(url)) return false;
  const hay = `${url} ${title}`.toLowerCase();
  return !/(svg|map_of|in_indonesia|locator|flag_of|coat_of_arms|emblem|diagram|collage|montage|blank|bombing|memorial|funeral|accident|war_of|mugshot|pagebanner|wikivoyage_banner)/.test(
    hay
  );
}

function buildSearchCandidates(raw: string): string[] {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return [];
  const primaryToken = cleaned.split(/[,(|/]/)[0]?.trim() || cleaned;
  return Array.from(new Set([cleaned, primaryToken].filter(Boolean)));
}

async function lookupWikivoyageImage(
  query: string
): Promise<{ imageUrl: string; title: string } | null> {
  // 1) Exact title lookup first
  const exactUrl = `https://en.wikivoyage.org/w/api.php?action=query&format=json&redirects=1&titles=${encodeURIComponent(
    query
  )}&prop=pageimages&piprop=thumbnail|name&pithumbsize=1200`;
  const exactJson = await safeFetchJson(exactUrl);
  const exactPages = Object.values(exactJson?.query?.pages || {});
  for (const p of exactPages) {
    const src = String(p.thumbnail?.source || '');
    const pageImg = String(p.pageimage || '');
    if (isCleanPhotoUrl(src, `${p.title || ''} ${pageImg}`)) {
      return { imageUrl: src, title: String(p.title || query) };
    }
  }

  // 2) Wikivoyage travel search fallback
  const searchUrl = `https://en.wikivoyage.org/w/api.php?action=query&format=json&generator=search&gsrsearch=${encodeURIComponent(
    query
  )}&gsrlimit=4&prop=pageimages&piprop=thumbnail|name&pithumbsize=1200`;
  const searchJson = await safeFetchJson(searchUrl);
  const searchPages = Object.values(searchJson?.query?.pages || {}).sort(
    (a, b) => Number(a.index || 99) - Number(b.index || 99)
  );
  for (const p of searchPages) {
    const src = String(p.thumbnail?.source || '');
    const pageImg = String(p.pageimage || '');
    if (isCleanPhotoUrl(src, `${p.title || ''} ${pageImg}`)) {
      return { imageUrl: src, title: String(p.title || query) };
    }
  }
  return null;
}

async function lookupWikipediaImage(
  query: string,
  preferTourism = true
): Promise<{ imageUrl: string; title: string } | null> {
  const exactUrl = `https://en.wikipedia.org/w/api.php?action=query&format=json&redirects=1&titles=${encodeURIComponent(
    query
  )}&prop=pageimages&piprop=thumbnail|name&pithumbsize=1200`;
  const exactJson = await safeFetchJson(exactUrl);
  const exactPages = Object.values(exactJson?.query?.pages || {});
  for (const p of exactPages) {
    const src = String(p.thumbnail?.source || '');
    const pageImg = String(p.pageimage || '');
    if (isCleanPhotoUrl(src, `${p.title || ''} ${pageImg}`)) {
      return { imageUrl: src, title: String(p.title || query) };
    }
  }

  const searchTerm = preferTourism ? `${query} landmark OR tourism` : query;
  const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&format=json&generator=search&gsrsearch=${encodeURIComponent(
    searchTerm
  )}&gsrlimit=4&prop=pageimages&piprop=thumbnail|name&pithumbsize=1200`;
  const searchJson = await safeFetchJson(searchUrl);
  const searchPages = Object.values(searchJson?.query?.pages || {}).sort(
    (a, b) => Number(a.index || 99) - Number(b.index || 99)
  );
  for (const p of searchPages) {
    const src = String(p.thumbnail?.source || '');
    const pageImg = String(p.pageimage || '');
    if (isCleanPhotoUrl(src, `${p.title || ''} ${pageImg}`)) {
      return { imageUrl: src, title: String(p.title || query) };
    }
  }
  return null;
}

async function lookupCommonsImage(
  query: string,
  width = 1200
): Promise<{ imageUrl: string; title: string; attribution: string } | null> {
  const url = `https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(
    `${query} filetype:bitmap`
  )}&gsrlimit=5&prop=imageinfo&iiprop=url|mime|extmetadata&iiurlwidth=${width}`;
  const json = await safeFetchJson(url);
  const files = Object.values(json?.query?.pages || {}).sort(
    (a, b) => Number(a.index || 99) - Number(b.index || 99)
  );
  for (const f of files) {
    const info = f.imageinfo?.[0];
    const thumb = String(info?.thumburl || info?.url || '');
    const mime = String(info?.mime || '');
    const title = String(f.title || query);
    if (
      /^image\/(jpeg|webp)$/i.test(mime) &&
      isCleanPhotoUrl(thumb, title)
    ) {
      const license = String(
        info?.extmetadata?.LicenseShortName?.value || 'Wikimedia Commons'
      ).replace(/<[^>]+>/g, '');
      return {
        imageUrl: thumb,
        title,
        attribution: `Wikimedia Commons (${license})`,
      };
    }
  }
  return null;
}

export async function resolveDestinationImage(
  rawDestination: string,
  options: { allowNetwork?: boolean } = {}
): Promise<DestinationImageInfo> {
  const destination = String(rawDestination || '').trim();
  if (!destination) {
    return {
      destination: '',
      imageUrl: '',
      altText: 'Travel destination scenery',
      attribution: '',
      source: 'fallback',
      cached: false,
    };
  }

  const cached = await getCachedDestinationImage(destination);
  if (cached) {
    const ageMs = Date.now() - Date.parse(cached.fetchedAt);
    const ttl = cached.source === 'fallback' ? FALLBACK_CACHE_TTL_MS : IMAGE_CACHE_TTL_MS;
    if (Number.isFinite(ageMs) && ageMs < ttl) {
      return {
        destination: cached.destinationLabel,
        imageUrl: cached.imageUrl,
        altText: cached.altText,
        attribution: cached.attribution,
        source: (cached.source as DestinationImageInfo['source']) || 'fallback',
        cached: true,
      };
    }
  }

  if (options.allowNetwork === false || process.env.TRIPSPLIT_OFFLINE_TESTS === '1') {
    return {
      destination,
      imageUrl: '',
      altText: `${destination} travel vista`,
      attribution: '',
      source: 'fallback',
      cached: false,
    };
  }

  const inflightKey = destination.toLowerCase();
  const existingPromise = inFlightImages.get(inflightKey);
  if (existingPromise) {
    return existingPromise;
  }

  const task = (async (): Promise<DestinationImageInfo> => {
    const candidates = buildSearchCandidates(destination);
    for (const q of candidates) {
      const voy = await lookupWikivoyageImage(q);
      if (voy) {
        const entry: DestinationImageInfo = {
          destination,
          imageUrl: voy.imageUrl,
          altText: `${destination} — ${voy.title}`,
          attribution: 'Wikivoyage / Wikimedia Commons',
          source: 'wikivoyage',
          cached: false,
        };
        await setCachedDestinationImage(entry);
        return entry;
      }

      const wp = await lookupWikipediaImage(q, true);
      if (wp) {
        const entry: DestinationImageInfo = {
          destination,
          imageUrl: wp.imageUrl,
          altText: `${destination} — ${wp.title}`,
          attribution: 'Wikipedia / Wikimedia Commons',
          source: 'wikipedia',
          cached: false,
        };
        await setCachedDestinationImage(entry);
        return entry;
      }

      const cm = await lookupCommonsImage(`${q} scenic landmark`, 1200);
      if (cm) {
        const entry: DestinationImageInfo = {
          destination,
          imageUrl: cm.imageUrl,
          altText: `${destination} photograph`,
          attribution: cm.attribution,
          source: 'commons',
          cached: false,
        };
        await setCachedDestinationImage(entry);
        return entry;
      }
    }

    const fallback: DestinationImageInfo = {
      destination,
      imageUrl: '',
      altText: `${destination} travel destination`,
      attribution: '',
      source: 'fallback',
      cached: false,
    };
    await setCachedDestinationImage(fallback);
    return fallback;
  })();

  inFlightImages.set(inflightKey, task);
  try {
    return await task;
  } finally {
    inFlightImages.delete(inflightKey);
  }
}

const WIKIVOYAGE_SECTIONS_CACHE = new Map<string, StopSuggestionResult>();

function stripWikiMarkup(raw: string): string {
  return String(raw || '')
    .replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g, '$1')
    .replace(/'''?/g, '')
    .replace(/<ref[^>]*>.*?<\/ref>/gs, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseTemplateParam(block: string, key: string): string {
  const re = new RegExp(`\\|\\s*${key}\\s*=\\s*([^|\\n}]*)`, 'i');
  const m = block.match(re);
  return m ? stripWikiMarkup(m[1]) : '';
}

function extractTopLevelTemplates(wikitext: string): string[] {
  const blocks: string[] = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < wikitext.length - 1; i++) {
    if (wikitext[i] === '{' && wikitext[i + 1] === '{') {
      if (depth === 0) start = i;
      depth++;
      i++;
    } else if (wikitext[i] === '}' && wikitext[i + 1] === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start !== -1) {
          blocks.push(wikitext.slice(start, i + 2));
          start = -1;
        }
      }
      i++;
    }
  }
  return blocks;
}

function parseWikivoyageListings(
  wikitext: string,
  kindRegex: RegExp,
  fallbackTitlePrefix: string
): Array<{
  name: string;
  alt: string;
  address: string;
  hours: string;
  price: string;
  image: string;
  content: string;
}> {
  const results: Array<{
    name: string;
    alt: string;
    address: string;
    hours: string;
    price: string;
    image: string;
    content: string;
  }> = [];

  const blocks = extractTopLevelTemplates(wikitext);
  for (const block of blocks) {
    if (!kindRegex.test(block.slice(0, 28))) continue;
    const name = parseTemplateParam(block, 'name');
    const content = parseTemplateParam(block, 'content');
    if (!name || (!content && !parseTemplateParam(block, 'address'))) continue;
    results.push({
      name,
      alt: parseTemplateParam(block, 'alt'),
      address: parseTemplateParam(block, 'address') || parseTemplateParam(block, 'directions'),
      hours: parseTemplateParam(block, 'hours'),
      price: parseTemplateParam(block, 'price'),
      image: parseTemplateParam(block, 'image'),
      content: content || `${name} listed on Wikivoyage travel guide.`,
    });
  }

  if (results.length > 0) return results;

  // Fallback 1: Bullet points like "* '''Gandhi Sarovar''' – description" or "* [[Place]] - description"
  const truncateClean = (txt: string, maxLen = 220): string => {
    const t = txt.trim();
    if (t.length <= maxLen) return t;
    const sliced = t.slice(0, maxLen - 1);
    const lastSpace = sliced.lastIndexOf(' ');
    return `${(lastSpace > 80 ? sliced.slice(0, lastSpace) : sliced).trim()}…`;
  };

  const lines = wikitext.split('\n');
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith('*')) continue;
    const bulletBody = trimmed.replace(/^\*+\s*/, '');
    const boldOrLinkMatch = bulletBody.match(
      /^(?:'''([^']{2,70})'''|\[\[(?:[^|\]]*\|)?([^\]]{2,70})\]\])\s*(?:[-–—:,]\s*)?(.*)$/
    );
    if (boldOrLinkMatch) {
      const name = stripWikiMarkup(boldOrLinkMatch[1] || boldOrLinkMatch[2] || '');
      const desc = stripWikiMarkup(boldOrLinkMatch[3] || '');
      if (name.length >= 3 && !/^(file|image|category):/i.test(name)) {
        results.push({
          name,
          alt: '',
          address: '',
          hours: '',
          price: '',
          image: '',
          content: desc.length >= 6 ? truncateClean(desc, 220) : `${name} (${fallbackTitlePrefix})`,
        });
      }
    }
  }

  if (results.length > 0) return results;

  // Fallback 2: Clean prose paragraphs inside a real Wikivoyage section (e.g., Kedarnath)
  const cleanProse = stripWikiMarkup(
    wikitext
      .replace(/^==+[^=]+==+/gm, '')
      .replace(/\[\[(File|Image):[^\]]+\]\]/gi, '')
      .replace(/\{\{[^}]*\}\}/g, '')
  );
  if (cleanProse.length >= 45) {
    const sentences = cleanProse
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 25);
    if (sentences.length > 0) {
      let summary = '';
      for (const s of sentences) {
        const candidate = summary ? `${summary} ${s}` : s;
        if (candidate.length <= 230) {
          summary = candidate;
        } else {
          break;
        }
      }
      if (!summary) summary = truncateClean(sentences[0], 220);
      results.push({
        name: fallbackTitlePrefix,
        alt: '',
        address: '',
        hours: '',
        price: '',
        image: '',
        content: summary,
      });
    }
  }

  return results;
}

function buildPlaceTitleCandidates(raw: string): string[] {
  const clean = raw.trim();
  if (!clean) return [];
  const primary = clean.split(/[,(|/]/)[0]?.trim() || clean;
  const stripped = primary
    .replace(
      /\b(beach|valley|hill station|fort|city|town|district|railway station|station|airport|bus stand|market|junction|sector\s*\d+)\b/gi,
      ''
    )
    .replace(/^(old|new|north|south|east|west|upper|lower|central|downtown)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  const out: string[] = [];
  for (const c of [clean, primary, stripped]) {
    if (c && c.length >= 2 && !out.some((x) => x.toLowerCase() === c.toLowerCase())) {
      out.push(c);
    }
  }
  return out;
}

async function parseWikivoyagePage(
  pageTitle: string,
  displayStopName: string,
  prevStopName?: string | null,
  travelMode?: string | null
): Promise<StopSuggestionResult | null> {
  const secRes = await safeFetchJson(
    `https://en.wikivoyage.org/w/api.php?action=parse&page=${encodeURIComponent(
      pageTitle
    )}&prop=sections|displaytitle&redirects=1&format=json`,
    6000
  );

  const sections = (secRes?.parse?.sections || []) as Array<{ index: string; line: string }>;
  const resolvedTitle = stripWikiMarkup(String(secRes?.parse?.title || pageTitle));
  if (!sections.length) return null;

  const findSectionIndex = (pattern: RegExp) =>
    sections.find((s) => pattern.test(stripWikiMarkup(s.line).trim()))?.index;

  const seeIdx =
    findSectionIndex(/^(see|sights|attractions|landmarks|places to visit)$/i) ||
    findSectionIndex(/^(other destinations|cities|districts|regions)$/i);
  const doIdx = findSectionIndex(/^(do|activities|experiences)$/i);
  const eatIdx = findSectionIndex(/^(eat|food|dining|restaurants|local food)$/i);
  const drinkIdx = findSectionIndex(/^(drink|cafes|coffee|nightlife|bars)$/i);
  const understandIdx = findSectionIndex(/^(understand|overview)$/i);

  if (!seeIdx && !doIdx && !eatIdx && !drinkIdx) return null;

  const sectionFetches = await Promise.all([
    seeIdx
      ? safeFetchJson(
          `https://en.wikivoyage.org/w/api.php?action=parse&page=${encodeURIComponent(
            resolvedTitle
          )}&prop=wikitext&section=${seeIdx}&format=json`,
          6000
        )
      : Promise.resolve(null),
    doIdx
      ? safeFetchJson(
          `https://en.wikivoyage.org/w/api.php?action=parse&page=${encodeURIComponent(
            resolvedTitle
          )}&prop=wikitext&section=${doIdx}&format=json`,
          6000
        )
      : Promise.resolve(null),
    eatIdx
      ? safeFetchJson(
          `https://en.wikivoyage.org/w/api.php?action=parse&page=${encodeURIComponent(
            resolvedTitle
          )}&prop=wikitext&section=${eatIdx}&format=json`,
          6000
        )
      : Promise.resolve(null),
    drinkIdx
      ? safeFetchJson(
          `https://en.wikivoyage.org/w/api.php?action=parse&page=${encodeURIComponent(
            resolvedTitle
          )}&prop=wikitext&section=${drinkIdx}&format=json`,
          6000
        )
      : Promise.resolve(null),
    understandIdx
      ? safeFetchJson(
          `https://en.wikivoyage.org/w/api.php?action=parse&page=${encodeURIComponent(
            resolvedTitle
          )}&prop=wikitext&section=${understandIdx}&format=json`,
          6000
        )
      : Promise.resolve(null),
  ]);

  const seeRaw = String(sectionFetches[0]?.parse?.wikitext?.['*'] || '');
  const doRaw = String(sectionFetches[1]?.parse?.wikitext?.['*'] || '');
  const eatRaw = String(sectionFetches[2]?.parse?.wikitext?.['*'] || '');
  const drinkRaw = String(sectionFetches[3]?.parse?.wikitext?.['*'] || '');
  const understandRaw = String(sectionFetches[4]?.parse?.wikitext?.['*'] || '');

  const seeItems = parseWikivoyageListings(seeRaw, /^\{\{\s*(see|listing)/i, `${resolvedTitle} Landmarks & Sightseeing`);
  const doItems = parseWikivoyageListings(doRaw, /^\{\{\s*(do|listing)/i, `${resolvedTitle} Experiences & Trails`);
  const eatItems = parseWikivoyageListings(eatRaw, /^\{\{\s*(eat|drink|listing)/i, `${resolvedTitle} Local Dining`);
  const drinkItems = parseWikivoyageListings(drinkRaw, /^\{\{\s*(drink|eat|listing)/i, `${resolvedTitle} Cafes & Drinks`);

  const mergedFoodItems = [...eatItems];
  for (const item of drinkItems) {
    if (mergedFoodItems.length >= 4) break;
    if (!mergedFoodItems.some((e) => e.name.toLowerCase() === item.name.toLowerCase())) {
      mergedFoodItems.push(item);
    }
  }

  if (seeItems.length === 0 && mergedFoodItems.length === 0 && doItems.length === 0) {
    return null;
  }

  const toItem = (
    entry: ReturnType<typeof parseWikivoyageListings>[number]
  ): GuideRecommendationItem => {
    const cleanContent = entry.content.slice(0, 220);
    return {
      name: entry.alt ? `${entry.name} (${entry.alt})` : entry.name,
      description: cleanContent,
      points: splitToBulletPoints(cleanContent),
      ...(entry.hours ? { bestTimeOrHours: entry.hours } : {}),
      ...(entry.price ? { travelTip: `Entry / price note: ${entry.price}` } : {}),
      ...(entry.address ? { locationNote: entry.address } : {}),
    };
  };

  const attractions = seeItems.slice(0, 3).map(toItem);
  const hiddenGems = (seeItems.slice(3, 5).length > 0 ? seeItems.slice(3, 5) : doItems.slice(0, 2)).map(toItem);
  const sightseeing = (doItems.slice(0, 3).length > 0 ? doItems.slice(0, 3) : seeItems.slice(1, 3)).map(toItem);
  const restaurants = mergedFoodItems.slice(0, 4).map(toItem);

  const overviewLine =
    stripWikiMarkup(
      understandRaw
        .replace(/^==[^=]+==/m, '')
        .split('\n')
        .find((l) => l.trim().length > 40 && !l.startsWith('[')) || ''
    ).slice(0, 240) ||
    `Verified travel highlights and local dining spots for ${resolvedTitle}.`;

  const wikivoyageUrl = `https://en.wikivoyage.org/wiki/${encodeURIComponent(
    resolvedTitle.replace(/\s+/g, '_')
  )}`;

  return {
    stopName: displayStopName,
    estimatedTravelTime: prevStopName
      ? `Arriving from ${prevStopName} via ${(travelMode || 'road').replace('_', ' ')}`
      : `Destination guide for ${resolvedTitle}`,
    overview: overviewLine,
    placesToVisit: [
      ...attractions.map((a) => a.name),
      ...hiddenGems.map((h) => h.name),
    ].slice(0, 5),
    localFood: restaurants.map((r) => r.name).slice(0, 4),
    categories: {
      attractions,
      hiddenGems,
      sightseeing,
      restaurants,
      localDishes: [],
    },
    travelTips: [
      'Confirm seasonal opening hours locally before visiting temples, parks, or viewpoints.',
      'Check local transit or walking routes around central neighborhoods during busy hours.',
    ],
    groundingSources: [{ title: `Wikivoyage: ${resolvedTitle}`, uri: wikivoyageUrl }],
    generatedAt: new Date().toISOString(),
    source: 'wikivoyage',
  };
}

async function fetchWikivoyageGuide(
  placeName: string,
  prevStopName?: string | null,
  travelMode?: string | null
): Promise<StopSuggestionResult | null> {
  if (process.env.TRIPSPLIT_OFFLINE_TESTS === '1') return null;

  const cleanPlace = placeName.trim();
  const cacheHit = WIKIVOYAGE_SECTIONS_CACHE.get(cleanPlace.toLowerCase());
  if (cacheHit) return cacheHit;

  const triedTitles = new Set<string>();
  const tryParse = async (title: string): Promise<StopSuggestionResult | null> => {
    const key = title.trim().toLowerCase();
    if (!key || triedTitles.has(key)) return null;
    triedTitles.add(key);
    return parseWikivoyagePage(title.trim(), cleanPlace, prevStopName, travelMode);
  };

  // 1) Fast path: direct title & stripped candidates
  for (const candidate of buildPlaceTitleCandidates(cleanPlace)) {
    const direct = await tryParse(candidate);
    if (direct) {
      WIKIVOYAGE_SECTIONS_CACHE.set(cleanPlace.toLowerCase(), direct);
      return direct;
    }
  }

  // 2) Wikivoyage Search API (resolves sub-places like "Kasol" -> "Parvati Valley", "Baga Beach" -> "Baga")
  const searchRes = await safeFetchJson(
    `https://en.wikivoyage.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
      cleanPlace
    )}&srlimit=3&format=json`,
    6000
  );
  const searchHits = (searchRes?.query?.search || []) as Array<{ title?: string }>;
  for (const hit of searchHits) {
    const title = String(hit?.title || '').trim();
    if (!title || /\b(phrasebook|itinerary|travel topic|disambiguation)\b/i.test(title)) continue;
    const found = await tryParse(title);
    if (found) {
      WIKIVOYAGE_SECTIONS_CACHE.set(cleanPlace.toLowerCase(), found);
      return found;
    }
  }

  // 3) Canonical spelling via Wikipedia search (e.g., "Mcleodganj" -> "McLeod Ganj")
  const wpSearch = await safeFetchJson(
    `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
      cleanPlace
    )}&srlimit=2&format=json`,
    5000
  );
  const wpHits = (wpSearch?.query?.search || []) as Array<{ title?: string }>;
  for (const hit of wpHits) {
    const rawTitle = String(hit?.title || '').trim();
    const cleanTitle = rawTitle.split(/[,(]/)[0]?.trim() || rawTitle;
    if (!cleanTitle) continue;
    const found = await tryParse(cleanTitle);
    if (found) {
      WIKIVOYAGE_SECTIONS_CACHE.set(cleanPlace.toLowerCase(), found);
      return found;
    }
  }

  return null;
}

const NON_TOURIST_WP_PATTERN =
  /\b(constituency|election|lok sabha|vidhan sabha|assembly|tehsil|taluka|district|subdivision|block|municipality|municipal|cantonment|police|court|school|college|university|hospital|airport|railway station|bus stand|highway|expressway|nh\s*\d+|film|movie|album|song|episode|murder|attack|massacre|riot|earthquake|flood|population|census|demographics)\b/i;

async function fetchWikipediaGeoGuide(
  placeName: string,
  prevStopName?: string | null,
  travelMode?: string | null
): Promise<StopSuggestionResult | null> {
  if (process.env.TRIPSPLIT_OFFLINE_TESTS === '1') return null;

  const cleanPlace = placeName.trim();
  const wpRes = await safeFetchJson(
    `https://en.wikipedia.org/w/api.php?action=query&format=json&generator=search&gsrsearch=${encodeURIComponent(
      cleanPlace
    )}&gsrlimit=4&prop=coordinates|extracts|info&exintro=1&explaintext=1&exsentences=2&inprop=url`,
    6000
  );

  const pages = Object.values(wpRes?.query?.pages || {}).sort(
    (a, b) => Number(a.index || 99) - Number(b.index || 99)
  );
  const geoPage = pages.find((p) => p.coordinates?.[0]);

  let lat: number | null = geoPage?.coordinates?.[0]?.lat ?? null;
  let lon: number | null = geoPage?.coordinates?.[0]?.lon ?? null;
  let resolvedTitle = String(geoPage?.title || cleanPlace).trim();
  let pageUrl = String(geoPage?.fullurl || '').trim();
  let overview = String(geoPage?.extract || '').trim().slice(0, 220);

  // Fallback geocoder via OpenStreetMap Nominatim if Wikipedia page lacked coordinates
  if (lat === null || lon === null) {
    const nomRes = await safeFetchJson<NominatimHit[]>(
      `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(
        cleanPlace
      )}&format=json&limit=2&addressdetails=1`,
      5000
    );
    const first = Array.isArray(nomRes) ? nomRes[0] : null;
    if (first && first.lat && first.lon) {
      lat = Number(first.lat);
      lon = Number(first.lon);
      resolvedTitle = String(first.name || cleanPlace).trim();
      overview = String(first.display_name || `Verified destination highlights around ${cleanPlace}`).slice(0, 220);
    }
  }

  if (lat === null || lon === null || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return null;
  }

  const nearbyRes = await safeFetchJson(
    `https://en.wikipedia.org/w/api.php?action=query&format=json&list=geosearch&gscoord=${lat}|${lon}&gsradius=10000&gslimit=16`,
    6000
  );
  const geoHits = (nearbyRes?.query?.geosearch || []) as Array<{
    title?: string;
    dist?: number;
  }>;

  const filteredLandmarks = geoHits
    .filter((h) => {
      const t = String(h.title || '').trim();
      if (!t || t.toLowerCase() === resolvedTitle.toLowerCase()) return false;
      return !NON_TOURIST_WP_PATTERN.test(t);
    })
    .slice(0, 8);

  if (filteredLandmarks.length === 0) return null;

  const toLandmarkItem = (hit: { title?: string; dist?: number }): GuideRecommendationItem => {
    const title = String(hit.title || '').trim();
    const km = typeof hit.dist === 'number' ? (hit.dist / 1000).toFixed(1) : null;
    const locationNote = km ? `${km} km away` : resolvedTitle;
    return {
      name: title,
      description: `Nearby landmark around ${resolvedTitle}`,
      points: [`Located near ${resolvedTitle}`],
      locationNote,
    };
  };

  const attractions = filteredLandmarks.slice(0, 3).map(toLandmarkItem);
  const hiddenGems = filteredLandmarks.slice(3, 6).map(toLandmarkItem);
  const sightseeing = filteredLandmarks.slice(6, 8).map(toLandmarkItem);

  const sources: GroundingSourceLink[] = [];
  if (pageUrl.startsWith('https://')) {
    sources.push({ title: `Wikipedia: ${resolvedTitle}`, uri: pageUrl });
  } else {
    sources.push({
      title: `Wikipedia: ${resolvedTitle}`,
      uri: `https://en.wikipedia.org/wiki/${encodeURIComponent(resolvedTitle.replace(/\s+/g, '_'))}`,
    });
  }

  return {
    stopName: cleanPlace,
    estimatedTravelTime: prevStopName
      ? `Arriving from ${prevStopName} via ${(travelMode || 'road').replace('_', ' ')}`
      : `Nearby places around ${resolvedTitle}`,
    overview: overview || `Verified landmarks and points of interest near ${resolvedTitle}.`,
    placesToVisit: [
      ...attractions.map((a) => a.name),
      ...hiddenGems.map((h) => h.name),
    ].slice(0, 5),
    localFood: [],
    categories: {
      attractions,
      hiddenGems,
      sightseeing,
      restaurants: [],
      localDishes: [],
    },
    travelTips: [
      'Confirm local opening hours and seasonal road access before setting out.',
      'Ask local stays or cafes near the main market for fresh regional specialties.',
    ],
    groundingSources: sources,
    generatedAt: new Date().toISOString(),
    source: 'wikivoyage',
  };
}

export function splitToBulletPoints(text: string): string[] {
  if (!text) return [];
  const parts = text
    .replace(/^[•\-\*]\s*/gm, '')
    .split(/(?<=[.!?])\s+|;\s*|\n+/)
    .map((s) => s.trim().replace(/^[•\-\*]\s*/, ''))
    .filter((s) => s.length > 4);
  return parts.length > 0 ? parts.slice(0, 3) : [text.trim()];
}

const GUIDE_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    estimatedTravelTime: { type: Type.STRING },
    overview: { type: Type.STRING },
    attractions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING },
          description: { type: Type.STRING },
          points: { type: Type.ARRAY, items: { type: Type.STRING } },
          bestTimeOrHours: { type: Type.STRING },
          travelTip: { type: Type.STRING },
          locationNote: { type: Type.STRING },
        },
        required: ['name', 'description'],
      },
    },
    hiddenGems: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING },
          description: { type: Type.STRING },
          points: { type: Type.ARRAY, items: { type: Type.STRING } },
          bestTimeOrHours: { type: Type.STRING },
          travelTip: { type: Type.STRING },
          locationNote: { type: Type.STRING },
        },
        required: ['name', 'description'],
      },
    },
    sightseeing: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING },
          description: { type: Type.STRING },
          points: { type: Type.ARRAY, items: { type: Type.STRING } },
          bestTimeOrHours: { type: Type.STRING },
          travelTip: { type: Type.STRING },
          locationNote: { type: Type.STRING },
        },
        required: ['name', 'description'],
      },
    },
    restaurants: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING },
          description: { type: Type.STRING },
          points: { type: Type.ARRAY, items: { type: Type.STRING } },
          bestTimeOrHours: { type: Type.STRING },
          travelTip: { type: Type.STRING },
          locationNote: { type: Type.STRING },
        },
        required: ['name', 'description'],
      },
    },
    localDishes: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING },
          description: { type: Type.STRING },
          points: { type: Type.ARRAY, items: { type: Type.STRING } },
          bestTimeOrHours: { type: Type.STRING },
          travelTip: { type: Type.STRING },
        },
        required: ['name', 'description'],
      },
    },
    travelTips: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
  },
  required: ['estimatedTravelTime', 'overview', 'attractions', 'hiddenGems', 'sightseeing', 'restaurants', 'localDishes', 'travelTips'],
};

function sanitizeItems(raw: unknown, max = 4): GuideRecommendationItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (x): x is Record<string, unknown> =>
        Boolean(x) && typeof x === 'object' && typeof (x as Record<string, unknown>).name === 'string'
    )
    .slice(0, max)
    .map((x) => {
      const name = String(x.name || '').trim().slice(0, 100);
      const desc = String(x.description || '').trim().slice(0, 120) || name;
      const points = Array.isArray(x.points) && x.points.length > 0
        ? x.points.map((p: unknown) => String(p).trim()).filter(Boolean).slice(0, 2)
        : splitToBulletPoints(desc).slice(0, 1);
      return {
        name,
        description: desc,
        points,
        ...(x.bestTimeOrHours ? { bestTimeOrHours: String(x.bestTimeOrHours).trim().slice(0, 60) } : {}),
        ...(x.travelTip ? { travelTip: String(x.travelTip).trim().slice(0, 100) } : {}),
        ...(x.locationNote ? { locationNote: String(x.locationNote).trim().slice(0, 60) } : {}),
      };
    })
    .filter((item) => item.name.length > 0);
}

function parseJsonFromGeminiText(rawText: string): GeminiGuidePayload {
  const cleaned = rawText
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  if (!cleaned) return {};
  try {
    return JSON.parse(cleaned) as GeminiGuidePayload;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1)) as GeminiGuidePayload;
    }
    throw new Error('INVALID_GEMINI_JSON');
  }
}

async function enrichCategoriesWithPhotos(
  categories: GuideCategories,
  _destinationName?: string,
  _allowNetwork?: boolean
): Promise<GuideCategories> {
  // Places & food recommendations are text pointers only without pictures
  return categories;
}

export async function generateStopGuide(params: {
  stopName: string;
  tripDestination: string;
  tripOrigin: string;
  tripName: string;
  prevStopName?: string | null;
  travelModeToNext?: string | null;
  forceRefresh?: boolean;
}): Promise<StopSuggestionResult> {
  const stopName = params.stopName.trim();
  const tripDestination = params.tripDestination.trim();
  const prevStopName = params.prevStopName?.trim() || '';
  const cacheKey = `${stopName.toLowerCase()}::${tripDestination.toLowerCase()}::${prevStopName.toLowerCase()}`;

  if (!params.forceRefresh) {
    const cachedRow = await getCachedStopGuide(cacheKey);
    if (cachedRow) {
      const ageMs = Date.now() - Date.parse(cachedRow.fetchedAt);
      if (Number.isFinite(ageMs) && ageMs < GUIDE_CACHE_TTL_MS) {
        try {
          const parsed = JSON.parse(cachedRow.payloadJson) as StopSuggestionResult;
          return { ...parsed, cached: true };
        } catch {
          // ignore malformed cache
        }
      }
    }
  }

  const apiKey = process.env.GEMINI_API_KEY;
  const hasRealKey = Boolean(
    apiKey && apiKey !== 'MY_GEMINI_API_KEY' && apiKey.trim().length > 10
  );

  let aiFailureReason: string | null = null;

  if (hasRealKey && process.env.TRIPSPLIT_OFFLINE_TESTS !== '1') {
    const ai = new GoogleGenAI({ apiKey });

    const routeContext = prevStopName
      ? `The group is traveling to "${stopName}" from "${prevStopName}" via ${(
          params.travelModeToNext || 'road'
        ).replace('_', ' ')} on the trip "${params.tripName}" (final destination: "${tripDestination}").`
      : `This is the departure or main stop "${stopName}" for the trip "${params.tripName}" heading to "${tripDestination}".`;

    const prompt = `You are a concise local travel curator. ${routeContext}

Use Google Search to verify real places and restaurants specifically in "${stopName}". Never invent fictional places or restaurants.

IMPORTANT STYLE RULE: Do NOT elaborate about attractions or food items. Keep every entry ultra-minimal and point-wise (just the real name and a brief 2-4 word location or label; no sentences or paragraphs).

Return ONLY a valid JSON object (plain text without markdown commentary, emojis, or em dashes) with these exact keys:
- estimatedTravelTime: brief transit time note (string)
- overview: 3-6 word summary of "${stopName}" (string)
- attractions: array of 3 objects { name, description, locationNote }
- hiddenGems: array of 2-3 objects { name, description, locationNote }
- sightseeing: array of 2-3 objects { name, description, locationNote }
- restaurants: array of 3 objects { name, description, locationNote }
- localDishes: array of 3 objects { name, description }
- travelTips: array of 2-3 short 1-line strings.`;

    const withTimeout = <T,>(promise: Promise<T>, timeoutMs: number): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      return Promise.race([
        promise.finally(() => {
          if (timer) clearTimeout(timer);
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('GEMINI_TIMEOUT')), timeoutMs);
        }),
      ]);
    };

    const geminiModel = (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim() || 'gemini-2.5-flash';

    try {
      let response: GenerateContentResponse | null = null;
      let parsed: GeminiGuidePayload = {};

      // Primary attempt: Google Search grounded generation (without responseSchema, which Gemini 2.5 rejects alongside tools)
      try {
        response = await withTimeout(
          ai.models.generateContent({
            model: geminiModel,
            contents: prompt,
            config: {
              tools: [{ googleSearch: {} }],
            },
          }),
          15000
        );
        parsed = parseJsonFromGeminiText(response.text || '{}');
      } catch {
        response = null;
        parsed = {};
      }

      const hasParsedContent =
        Array.isArray(parsed.attractions) ||
        Array.isArray(parsed.restaurants) ||
        Array.isArray(parsed.localDishes);

      // Fallback attempt: Structured JSON mode without Google Search tool (works across all free-tier Gemini keys)
      if (!response || !hasParsedContent) {
        response = await withTimeout(
          ai.models.generateContent({
            model: geminiModel,
            contents: prompt,
            config: {
              responseMimeType: 'application/json',
              responseSchema: GUIDE_RESPONSE_SCHEMA,
            },
          }),
          15000
        );
        parsed = parseJsonFromGeminiText(response.text || '{}');
      }

      const categories: GuideCategories = {
        attractions: sanitizeItems(parsed.attractions, 4),
        hiddenGems: sanitizeItems(parsed.hiddenGems, 3),
        sightseeing: sanitizeItems(parsed.sightseeing, 3),
        restaurants: sanitizeItems(parsed.restaurants, 4),
        localDishes: sanitizeItems(parsed.localDishes, 4),
      };

      const rawChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
      const seenUris = new Set<string>();
      const groundingSources: GroundingSourceLink[] = [];
      for (const ch of rawChunks) {
        const uri = String(ch?.web?.uri || '').trim();
        const title = String(ch?.web?.title || uri).trim();
        if ((uri.startsWith('https://') || uri.startsWith('http://')) && !seenUris.has(uri)) {
          seenUris.add(uri);
          groundingSources.push({ title: title.slice(0, 90), uri });
        }
      }

      await enrichCategoriesWithPhotos(categories, stopName, true);

      const placesToVisit = [
        ...categories.attractions.map((a) => a.name),
        ...categories.hiddenGems.map((h) => h.name),
      ].slice(0, 5);
      const localFood = [
        ...categories.localDishes.map((d) => d.name),
        ...categories.restaurants.map((r) => r.name),
      ].slice(0, 5);

      const result: StopSuggestionResult = {
        stopName,
        destinationContext: tripDestination,
        estimatedTravelTime: String(parsed.estimatedTravelTime || 'Check local transit schedule'),
        overview: String(parsed.overview || '').trim(),
        placesToVisit,
        localFood,
        categories,
        travelTips: Array.isArray(parsed.travelTips)
          ? parsed.travelTips.map((t: unknown) => String(t).trim()).filter(Boolean).slice(0, 4)
          : [],
        groundingSources: groundingSources.slice(0, 5),
        generatedAt: new Date().toISOString(),
        cached: false,
        source: groundingSources.length > 0 ? 'gemini-grounded' : 'gemini',
      };

      await setCachedStopGuide(cacheKey, JSON.stringify(result));
      return result;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err || '');
      if (msg.includes('GEMINI_TIMEOUT') || msg.toLowerCase().includes('timeout') || msg.toLowerCase().includes('aborted')) {
        aiFailureReason = 'Live Gemini AI request timed out.';
      } else if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
        aiFailureReason = 'Live Gemini AI quota is temporarily exhausted (429).';
      } else if (msg.includes('503') || msg.includes('UNAVAILABLE')) {
        aiFailureReason = 'Live Gemini AI service is experiencing high demand (503).';
      } else if (msg.includes('403') || msg.includes('401') || msg.includes('API_KEY')) {
        aiFailureReason = 'Live Gemini API key requires authorization.';
      } else {
        aiFailureReason = 'Live Gemini AI is temporarily unavailable.';
      }
    }
  }

  // Tier 2: Combine verified curated destination guide and/or live Wikivoyage travel listings
  const primaryCity = buildSearchCandidates(stopName)[0]?.toLowerCase() || stopName.toLowerCase();
  const baseCity = (stopName.split(/[,(|/]/)[0] || stopName).trim().toLowerCase();
  const findCuratedMatch = (text: string) => {
    const norm = text.trim().toLowerCase();
    if (CURATED_DESTINATION_GUIDES[norm]) return CURATED_DESTINATION_GUIDES[norm];
    for (const key of Object.keys(CURATED_DESTINATION_GUIDES)) {
      if (new RegExp(`\\b${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(norm)) {
        return CURATED_DESTINATION_GUIDES[key];
      }
    }
    return undefined;
  };
  const exactCurated = CURATED_DESTINATION_GUIDES[primaryCity] || CURATED_DESTINATION_GUIDES[baseCity];
  const tokenCurated = exactCurated || findCuratedMatch(stopName);

  const wikivoyage = await fetchWikivoyageGuide(
    stopName,
    prevStopName || null,
    params.travelModeToNext || null
  );

  const curated = exactCurated || (!wikivoyage ? tokenCurated : undefined);

  if (curated) {
    const mapCategoryItems = (items: GuideRecommendationItem[]) =>
      items.map((item) => ({
        ...item,
        points: item.points ? [...item.points] : splitToBulletPoints(item.description),
      }));

    const clonedCategories: GuideCategories = {
      attractions: mapCategoryItems(curated.categories.attractions),
      hiddenGems: mapCategoryItems(curated.categories.hiddenGems),
      sightseeing: mapCategoryItems(curated.categories.sightseeing),
      restaurants: mapCategoryItems(curated.categories.restaurants),
      localDishes: mapCategoryItems(curated.categories.localDishes),
    };

    // Enrich with Wikivoyage citation & photos when online
    await enrichCategoriesWithPhotos(clonedCategories, stopName, true);

    const sources: GroundingSourceLink[] = wikivoyage?.groundingSources || [];
    const fallbackResult: StopSuggestionResult = {
      stopName,
      destinationContext: tripDestination,
      estimatedTravelTime:
        curated.estimatedTravelTime ||
        (prevStopName
          ? `Estimated transit from ${prevStopName} via ${(
              params.travelModeToNext || 'road'
            ).replace('_', ' ')}`
          : `Destination guide · ${stopName}`),
      overview: curated.overview,
      placesToVisit: [
        ...clonedCategories.attractions.map((a) => a.name),
        ...clonedCategories.hiddenGems.map((h) => h.name),
      ].slice(0, 5),
      localFood: [
        ...clonedCategories.localDishes.map((d) => d.name),
        ...clonedCategories.restaurants.map((r) => r.name),
      ].slice(0, 5),
      categories: clonedCategories,
      travelTips: curated.travelTips,
      groundingSources: sources,
      generatedAt: new Date().toISOString(),
      cached: false,
      source: 'curated-fallback',
      note: aiFailureReason
        ? `${aiFailureReason} Showing verified regional travel reference instead.`
        : 'Showing verified regional travel reference.',
    };
    await setCachedStopGuide(cacheKey, JSON.stringify(fallbackResult));
    return fallbackResult;
  }

  if (wikivoyage) {
    const mapCategoryItems = (items: GuideRecommendationItem[]) =>
      items.map((item) => ({
        ...item,
        points: item.points ? [...item.points] : splitToBulletPoints(item.description),
      }));

    const voyCategories: GuideCategories = {
      attractions: mapCategoryItems(wikivoyage.categories?.attractions || []),
      hiddenGems: mapCategoryItems(wikivoyage.categories?.hiddenGems || []),
      sightseeing: mapCategoryItems(wikivoyage.categories?.sightseeing || []),
      restaurants: mapCategoryItems(wikivoyage.categories?.restaurants || []),
      localDishes: mapCategoryItems(wikivoyage.categories?.localDishes || []),
    };

    await enrichCategoriesWithPhotos(voyCategories, stopName, true);
    const voyResult: StopSuggestionResult = {
      ...wikivoyage,
      categories: voyCategories,
      destinationContext: tripDestination,
      note: aiFailureReason
        ? `${aiFailureReason} Showing live Wikivoyage travel listings instead.`
        : 'Showing live Wikivoyage travel listings.',
    };
    await setCachedStopGuide(cacheKey, JSON.stringify(voyResult));
    return voyResult;
  }

  // Tier 3: Verified Wikipedia GeoSearch + OpenStreetMap Nominatim lookup (no API key required)
  const wikiGeo = await fetchWikipediaGeoGuide(
    stopName,
    prevStopName || null,
    params.travelModeToNext || null
  );
  if (wikiGeo) {
    const geoResult: StopSuggestionResult = {
      ...wikiGeo,
      destinationContext: tripDestination,
      note: aiFailureReason
        ? `${aiFailureReason} Showing nearby verified Wikipedia landmarks instead.`
        : 'Showing nearby verified Wikipedia landmarks.',
    };
    await setCachedStopGuide(cacheKey, JSON.stringify(geoResult));
    return geoResult;
  }

  throw new GuideGenerationError(
    aiFailureReason
      ? `${aiFailureReason} Could not find verified listings for "${stopName}". Try using the nearest city or town name.`
      : `Could not find verified places or food listings for "${stopName}". Try using the nearest city or town name.`,
    503
  );
}
