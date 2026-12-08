import { useEffect, useState } from 'react';
import type { DestinationImageInfo } from '../shared/types.ts';
import heroScenicExpedition from './images/hero_scenic_expedition_1796649308184.jpg';
import rajasthanHeritageFort from './images/rajasthan_heritage_fort_1796646024013.jpg';
import destUdaipurPalace from './images/dest_udaipur_palace_1796649307940.jpg';
import destSpitiMountains from './images/dest_spiti_mountains_1796649309249.jpg';
import destGoaTropicalCoast from './images/dest_goa_tropical_coast_1796649310946.jpg';
import destSkylineTwilight from './images/dest_skyline_twilight_1796649310684.jpg';
import destCoastalRoadtrip from './images/dest_coastal_roadtrip_1796649310539.jpg';

export interface TravelMediaItem {
  src: string;
  alt: string;
  label: string;
  region: string;
}

export const TRAVEL_MEDIA = {
  heroExpedition: {
    src: heroScenicExpedition,
    alt: 'Panoramic high-altitude Himalayan mountain pass highway winding into a golden sunset sky',
    label: 'High-Pass Alpine Expedition',
    region: 'Himalayan Circuit',
  },
  rajasthanFort: {
    src: rajasthanHeritageFort,
    alt: 'Golden sandstone Rajasthan heritage fort and arches overlooking a sunlit desert courtyard',
    label: 'Heritage Palaces & Forts',
    region: 'Jaipur & Pushkar',
  },
  udaipurPalace: {
    src: destUdaipurPalace,
    alt: 'Illuminated marble heritage palace reflecting over tranquil waters at twilight in Udaipur',
    label: 'Lakeside Royal Dusk',
    region: 'Udaipur',
  },
  spitiMountains: {
    src: destSpitiMountains,
    alt: 'Scenic mountain canyon highway hugging an emerald alpine river beneath snow-dusted peaks',
    label: 'Mountain Valleys & Passes',
    region: 'Spiti & Himalayas',
  },
  goaCoast: {
    src: destGoaTropicalCoast,
    alt: 'Golden coastal beach cove framed by tropical palms and warm sunset surf',
    label: 'Tropical Beaches & Coves',
    region: 'Goa & Konkan',
  },
  skylineTwilight: {
    src: destSkylineTwilight,
    alt: 'Modern waterfront city skyline and architectural bridge glowing during twilight blue hour',
    label: 'Urban Skylines & Nightlife',
    region: 'Metro Stops',
  },
  coastalRoadtrip: {
    src: destCoastalRoadtrip,
    alt: 'Expedition SUV parked at a cliffside coastal overlook with dramatic ocean sunset hues',
    label: 'Coastal Highway Road Trips',
    region: 'West Coast Drive',
  },
} as const;

const DESTINATION_GALLERY: TravelMediaItem[] = [
  TRAVEL_MEDIA.rajasthanFort,
  TRAVEL_MEDIA.udaipurPalace,
  TRAVEL_MEDIA.spitiMountains,
  TRAVEL_MEDIA.goaCoast,
  TRAVEL_MEDIA.coastalRoadtrip,
  TRAVEL_MEDIA.skylineTwilight,
];

function matchDestinationTheme(text: string): TravelMediaItem | null {
  const lower = text.toLowerCase();
  if (/\b(udaipur|pichola|palace|lake|nainital|alleppey|backwater)\b/.test(lower)) {
    return TRAVEL_MEDIA.udaipurPalace;
  }
  if (/\b(rajasthan|jaipur|jodhpur|jaisalmer|ajmer|pushkar|bikaner|agra|varanasi|amritsar)\b/.test(lower)) {
    return TRAVEL_MEDIA.rajasthanFort;
  }
  if (
    /\b(rishikesh|ganga|haridwar|spiti|leh|ladakh|manali|shimla|kaza|mountain|himalaya|sikkim|kasol|darjeeling|munnar|coorg|mussoorie|dehradun|auli|kashmir|srinagar)\b/.test(
      lower
    )
  ) {
    return TRAVEL_MEDIA.spitiMountains;
  }
  if (/\b(goa|beach|coast|kerala|varkala|pondicherry|andaman|island|bali|phuket|maldives|gokarna|kochi)\b/.test(lower)) {
    return TRAVEL_MEDIA.goaCoast;
  }
  if (/\b(road|drive|highway|konkan|coastal|suv|car)\b/.test(lower)) {
    return TRAVEL_MEDIA.coastalRoadtrip;
  }
  if (
    /\b(mumbai|delhi|bengaluru|bangalore|singapore|tokyo|dubai|london|paris|new york|bangkok|city|skyline|hyderabad|chennai|kolkata)\b/.test(
      lower
    )
  ) {
    return TRAVEL_MEDIA.skylineTwilight;
  }
  return null;
}

export function pickTripCoverImage(
  trip: { joinCode?: string; name?: string; origin?: string; destination?: string },
  index = 0
): TravelMediaItem {
  // Prioritize actual destination first so origin never overrides destination look
  const destMatch = trip.destination ? matchDestinationTheme(trip.destination) : null;
  if (destMatch) return destMatch;

  if (trip.joinCode?.toUpperCase() === 'RAJ-2026') {
    return TRAVEL_MEDIA.rajasthanFort;
  }

  const nameMatch = trip.name ? matchDestinationTheme(trip.name) : null;
  if (nameMatch) return nameMatch;

  return DESTINATION_GALLERY[Math.abs(index) % DESTINATION_GALLERY.length];
}

export function normalizeClientDestKey(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

const clientImageCache = new Map<string, DestinationImageInfo>();
const clientPendingRequests = new Map<string, Promise<DestinationImageInfo | null>>();

async function fetchDestinationImageCached(destination: string): Promise<DestinationImageInfo | null> {
  const key = normalizeClientDestKey(destination);
  if (!key) return null;

  const existing = clientImageCache.get(key);
  if (existing) return existing;

  const pending = clientPendingRequests.get(key);
  if (pending) return pending;

  const promise = (async () => {
    try {
      const res = await fetch(`/api/destination-image?destination=${encodeURIComponent(destination.trim())}`);
      if (!res.ok) return null;
      const json = (await res.json()) as DestinationImageInfo;
      clientImageCache.set(key, json);
      return json;
    } catch {
      return null;
    } finally {
      clientPendingRequests.delete(key);
    }
  })();

  clientPendingRequests.set(key, promise);
  return promise;
}

export function useDestinationImages(
  trips: Array<{ destination: string; coverImageUrl?: string; coverImageAlt?: string; coverImageAttribution?: string }>
): Record<string, DestinationImageInfo> {
  const [resolvedMap, setResolvedMap] = useState<Record<string, DestinationImageInfo>>(() => {
    const initial: Record<string, DestinationImageInfo> = {};
    for (const [k, v] of clientImageCache.entries()) {
      initial[k] = v;
    }
    return initial;
  });

  const destinationsSignature = trips
    .map((t) => `${normalizeClientDestKey(t.destination)}::${t.coverImageUrl || ''}`)
    .join('|');

  useEffect(() => {
    let cancelled = false;
    const toFetch: string[] = [];
    const seededUpdates: Record<string, DestinationImageInfo> = {};

    for (const t of trips) {
      const dest = String(t.destination || '').trim();
      const key = normalizeClientDestKey(dest);
      if (!key) continue;

      if (t.coverImageUrl && !clientImageCache.has(key)) {
        const info: DestinationImageInfo = {
          destination: dest,
          imageUrl: t.coverImageUrl,
          altText: t.coverImageAlt || `${dest} destination photograph`,
          attribution: t.coverImageAttribution || 'Wikimedia Commons',
          source: 'wikivoyage',
          cached: true,
        };
        clientImageCache.set(key, info);
        seededUpdates[key] = info;
      } else if (!clientImageCache.has(key) && !toFetch.some((d) => normalizeClientDestKey(d) === key)) {
        toFetch.push(dest);
      }
    }

    if (Object.keys(seededUpdates).length > 0) {
      setResolvedMap((prev) => ({ ...prev, ...seededUpdates }));
    }

    if (toFetch.length === 0) return;

    // Fetch uncached destination photos cleanly without blocking UI
    void Promise.all(
      toFetch.map(async (dest) => {
        const result = await fetchDestinationImageCached(dest);
        if (result && !cancelled) {
          const k = normalizeClientDestKey(dest);
          setResolvedMap((prev) => ({ ...prev, [k]: result }));
        }
      })
    );

    return () => {
      cancelled = true;
    };
  }, [destinationsSignature]);

  return resolvedMap;
}

export function useSingleDestinationImage(destination?: string | null): DestinationImageInfo | null {
  const cleanDest = String(destination || '').trim();
  const key = normalizeClientDestKey(cleanDest);
  const [info, setInfo] = useState<DestinationImageInfo | null>(() =>
    key ? clientImageCache.get(key) || null : null
  );

  useEffect(() => {
    if (!cleanDest || !key) {
      setInfo(null);
      return;
    }
    const cached = clientImageCache.get(key);
    if (cached) {
      setInfo(cached);
      return;
    }
    let cancelled = false;
    void fetchDestinationImageCached(cleanDest).then((res) => {
      if (!cancelled && res) {
        setInfo(res);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [cleanDest, key]);

  return info;
}
