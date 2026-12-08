import { GoogleGenAI, Type } from '@google/genai';
import {
  getCachedDestinationImage,
  getCachedStopGuide,
  setCachedDestinationImage,
  setCachedStopGuide,
} from './db.ts';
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
const inFlightThumbnails = new Map<string, Promise<string | undefined>>();

export class GuideGenerationError extends Error {
  status: number;
  constructor(message: string, status = 503) {
    super(message);
    this.status = status;
  }
}

async function safeFetchJson(url: string, timeoutMs = 6500): Promise<Record<string, any> | null> {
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
    return (await res.json()) as Record<string, any>;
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
  const exactPages = Object.values(exactJson?.query?.pages || {}) as Array<Record<string, any>>;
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
  const searchPages = (Object.values(searchJson?.query?.pages || {}) as Array<Record<string, any>>).sort(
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
  const exactPages = Object.values(exactJson?.query?.pages || {}) as Array<Record<string, any>>;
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
  const searchPages = (Object.values(searchJson?.query?.pages || {}) as Array<Record<string, any>>).sort(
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
  const files = (Object.values(json?.query?.pages || {}) as Array<Record<string, any>>).sort(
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

async function resolveCommonsFileName(fileName: string, width = 800): Promise<string | undefined> {
  const cleaned = fileName.replace(/^File:/i, '').trim();
  if (!cleaned) return undefined;
  const cacheKey = `file:${cleaned.toLowerCase()}`;
  const pending = inFlightThumbnails.get(cacheKey);
  if (pending) return pending;

  const task = (async () => {
    const cached = await getCachedDestinationImage(cacheKey);
    if (cached && cached.imageUrl) return cached.imageUrl;

    const url = `https://commons.wikimedia.org/w/api.php?action=query&format=json&titles=${encodeURIComponent(
      `File:${cleaned}`
    )}&prop=imageinfo&iiprop=url|mime&iiurlwidth=${width}`;
    const json = await safeFetchJson(url, 3000);
    const pages = Object.values(json?.query?.pages || {}) as Array<Record<string, any>>;
    for (const p of pages) {
      const info = p.imageinfo?.[0];
      const thumb = String(info?.thumburl || info?.url || '');
      const mime = String(info?.mime || '');
      if (/^image\/(jpeg|webp|png)$/i.test(mime) && thumb.startsWith('https://')) {
        await setCachedDestinationImage({
          destination: cacheKey,
          imageUrl: thumb,
          altText: cleaned,
          source: 'commons',
          attribution: 'Wikimedia Commons',
        });
        return thumb;
      }
    }
    return undefined;
  })();

  inFlightThumbnails.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightThumbnails.delete(cacheKey);
  }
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

async function resolvePlaceThumbnail(
  placeName: string,
  destinationName: string,
  allowNetwork = true
): Promise<string | undefined> {
  if (!allowNetwork || process.env.TRIPSPLIT_OFFLINE_TESTS === '1') return undefined;
  const cleanName = placeName.trim();
  if (!cleanName) return undefined;
  const isSyntheticSummaryTitle = /\b(Highlights|Landmarks & Sightseeing|Experiences & Trails|Local Dining)\b/i.test(
    cleanName
  );
  const queryTitle = isSyntheticSummaryTitle ? destinationName.trim() : cleanName;
  const cacheKey = `place:${queryTitle.toLowerCase()}::${destinationName.toLowerCase()}`;
  const pending = inFlightThumbnails.get(cacheKey);
  if (pending) return pending;

  const task = (async () => {
    const cached = await getCachedDestinationImage(cacheKey);
    if (cached && cached.imageUrl) {
      return cached.imageUrl;
    }

    const wp =
      (await lookupWikipediaImage(queryTitle, isSyntheticSummaryTitle)) ||
      (isSyntheticSummaryTitle
        ? null
        : await lookupWikipediaImage(`${queryTitle} ${destinationName}`, false));
    if (wp?.imageUrl) {
      await setCachedDestinationImage({
        destination: cacheKey,
        imageUrl: wp.imageUrl,
        altText: cleanName,
        source: 'wikipedia',
        attribution: 'Wikipedia / Wikimedia Commons',
      });
      return wp.imageUrl;
    }

    const cm = await lookupCommonsImage(`${queryTitle} ${isSyntheticSummaryTitle ? 'scenic' : destinationName}`, 640);
    if (cm?.imageUrl) {
      await setCachedDestinationImage({
        destination: cacheKey,
        imageUrl: cm.imageUrl,
        altText: cleanName,
        source: 'commons',
        attribution: cm.attribution,
      });
      return cm.imageUrl;
    }
    return undefined;
  })();

  inFlightThumbnails.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightThumbnails.delete(cacheKey);
  }
}

interface CuratedDestinationGuide {
  estimatedTravelTime?: string;
  overview: string;
  travelTips: string[];
  categories: GuideCategories;
}

const CURATED_DESTINATION_GUIDES: Record<string, CuratedDestinationGuide> = {
  jaipur: {
    estimatedTravelTime: '4.5 to 5.5 hours by train from Delhi',
    overview:
      'Pink City heritage hub • Historic Rajput forts & astronomical observatory • Vibrant Old City bazaars & traditional street food',
    travelTips: [
      'Start Amber Fort and Hawa Mahal before 08:30 AM to beat midday crowds and get warm morning light.',
      'Combine Johari Bazaar and Bapu Bazaar on foot in the late afternoon; carry small UPI/cash for kachori stalls.',
      'Nahargarh Fort road offers dramatic sunset views over the illuminated walled city.',
    ],
    categories: {
      attractions: [
        {
          name: 'Amber Fort (Amer Palace)',
          description: 'Hilltop red-sandstone fortress overlooking Maota Lake.',
          points: [
            'Famous for Sheesh Mahal (Mirror Palace) and royal courtyards',
            'Sweeping views over Maota Lake and rugged Aravalli hills',
            'Composite ticket available covering Nahargarh and Jantar Mantar',
          ],
          bestTimeOrHours: '08:00 AM – 05:30 PM (arrive early morning)',
          travelTip: 'Book a composite ticket if also visiting Nahargarh and Jantar Mantar.',
          locationNote: 'Amer, ~11 km north of Jaipur center',
        },
        {
          name: 'Hawa Mahal',
          description: 'Five-storey pink sandstone facade in the heart of the Old City.',
          points: [
            '953 honeycomb jharokha windows built for cool mountain breeze',
            'Iconic sunrise photo angle from Sireh Deori Bazaar across the street',
            'Rooftop cafes directly opposite offer full facade panoramas',
          ],
          bestTimeOrHours: '09:00 AM – 05:00 PM (sunrise photo across the street)',
          travelTip: 'Enter from the rear courtyard off Sireh Deori Bazaar; grab rooftop chai opposite the facade.',
          locationNote: 'Badi Choupad, Pink City',
        },
        {
          name: 'Jantar Mantar & City Palace',
          description: 'UNESCO World Heritage royal observatory and active palace museum.',
          points: [
            'Houses the world’s largest stone sundial (Samrat Yantra)',
            'Mubarak Mahal royal textiles and ceremonial armor collections',
            'Audio guide recommended to understand the geometric astronomy instruments',
          ],
          bestTimeOrHours: '09:00 AM – 05:00 PM',
          travelTip: 'Hire an audio guide or certified guide at Jantar Mantar to understand how the Samrat Yantra works.',
          locationNote: 'Jaleb Chowk, Old City',
        },
      ],
      hiddenGems: [
        {
          name: 'Panna Meena Ka Kund',
          description: 'Geometric 16th-century stepwell tucked quietly behind Amber.',
          points: [
            'Symmetrical crisscrossed yellow stone stairways and gazebos',
            'Quiet morning photo stop free from heavy tourist buses',
            'Located just 1 km behind Amber town',
          ],
          bestTimeOrHours: 'Early morning 07:00 – 09:30 AM',
          travelTip: 'Combine right after Amber Fort; photography from the upper terrace is free.',
          locationNote: 'Near Amber Fort, Amer',
        },
        {
          name: 'Galta Ji (Monkey Temple)',
          description: 'Hillside sandstone temple complex inside a rocky mountain gorge.',
          points: [
            'Natural mountain springs feeding sacred tiered stone kunds',
            'Panoramic sunset viewpoint overlooking the eastern Jaipur valley',
            'Keep snacks and loose sunglasses zipped inside your bag',
          ],
          bestTimeOrHours: 'Late afternoon 04:00 – 06:00 PM',
          travelTip: 'Keep food and loose sunglasses packed in your bag near the resident macaques.',
          locationNote: 'Khania-Balaji, eastern hills',
        },
      ],
      sightseeing: [
        {
          name: 'Nahargarh Fort & Padao Sunset Deck',
          description: 'Aravalli ridge fort commanding 180-degree panoramas across Jaipur.',
          points: [
            'Dramatic sunset viewpoint looking over Jaipur’s pink grid',
            'Padao open-air deck and rooftop battlements',
            'Arrange return cab beforehand as dusk ride availability drops',
          ],
          bestTimeOrHours: '05:00 PM – 07:00 PM for sunset',
          travelTip: 'Arrange a return cab beforehand, as rideshare availability drops at the top after dusk.',
          locationNote: 'Aravalli Hills ridge',
        },
        {
          name: 'Jal Mahal Lakefront Promenade',
          description: '18th-century palace appearing to float in Man Sagar Lake.',
          points: [
            'Four submerged storeys with the top pavilion visible above water',
            'Scenic lakeside promenade stroll along the Amer highway',
            'Beautifully illuminated after sunset',
          ],
          bestTimeOrHours: 'Sunrise or dusk (exterior view only)',
          travelTip: 'Stop briefly on the way between Amer and the Pink City.',
          locationNote: 'Amer Road',
        },
      ],
      restaurants: [
        {
          name: 'Laxmi Misthan Bhandar (LMB)',
          description: 'Historic Johari Bazaar vegetarian dining landmark since 1954.',
          points: [
            'Royal Rajasthani vegetarian thalis served with traditional hospitality',
            'Fresh malai ghewar and mawa kachori sweet counter',
            'Centrally located in the Old City jewelry bazaar',
          ],
          bestTimeOrHours: '08:00 AM – 10:30 PM',
          travelTip: 'Pick up boxed dry-fruit ghewar at the sweet counter or sit inside for the royal thali.',
          locationNote: 'Johari Bazaar',
        },
        {
          name: 'Rawat Mishthan Bhandar',
          description: 'Jaipur favorite for freshly fried, piping-hot savories.',
          points: [
            'Famous across Rajasthan for crisp, spiced Pyaz Kachori',
            'Generous onion-fennel filling in flaky deep-fried pastry',
            'Quick morning takeaway stop convenient to the railway station',
          ],
          bestTimeOrHours: '07:00 AM – 09:30 PM (best fresh in morning)',
          travelTip: 'Visit the Station Road branch early for hot kachoris straight from the kadhai.',
          locationNote: 'Sindhi Camp / Station Road',
        },
        {
          name: 'Lassiwala (Shop 312, MI Road)',
          description: 'Legendary morning lassi stall operating on MI Road.',
          points: [
            'Thick, slow-churned sweet and salted curd lassi',
            'Served in traditional disposable earthenware kulhads',
            'Look specifically for Shop 312; often sells out by early afternoon',
          ],
          bestTimeOrHours: '07:00 AM – 04:00 PM (often sells out early)',
          travelTip: 'Look specifically for Shop No. 312 (Kishanlal Govind Narain Agarwal) on MI Road.',
          locationNote: 'MI Road',
        },
      ],
      localDishes: [
        {
          name: 'Dal Baati Churma',
          description: 'Rajasthan signature three-part culinary comfort meal.',
          points: [
            'Baked whole-wheat baati spheres crushed in pure desi ghee',
            'Served with slow-simmered panchmel lentils and sweet crumbled churma',
            'Accompanied by fiery red garlic chutney and sliced raw onions',
          ],
          bestTimeOrHours: 'Lunch or traditional dinner',
          travelTip: 'Order a single thali to share if you also want space for street snacks.',
        },
        {
          name: 'Pyaz Kachori',
          description: 'Flaky deep-fried pastry with caramelized onion-fennel filling.',
          points: [
            'Crisp golden crust seasoned with crushed coriander and spices',
            'Served hot with sweet tamarind and spicy mint chutneys',
            'The standard morning breakfast snack throughout Jaipur',
          ],
          bestTimeOrHours: 'Morning breakfast 08:00 – 11:00 AM',
          travelTip: 'Eat fresh and hot on-site rather than packing for later.',
        },
        {
          name: 'Malai Ghewar',
          description: 'Honeycomb pastry soaked in saffron syrup and cream.',
          points: [
            'Crisp porous disc prepared from ghee and refined flour',
            'Topped with thick malai rabri and crushed pistachios',
            'Traditional desert specialty best enjoyed fresh',
          ],
          bestTimeOrHours: 'Midday or evening sweet stop',
          travelTip: 'Ask for plain ghewar if packing for travel; malai ghewar is best eaten the same day.',
        },
      ],
    },
  },
  udaipur: {
    estimatedTravelTime: '5.5 to 6.5 hours by road from Pushkar',
    overview:
      'Lakeside heritage city • Marble palaces & serene sunset ghats on Lake Pichola • Authentic Mewari cuisine & hillside viewpoints',
    travelTips: [
      'Walk the narrow lanes around Lal Ghat and Gangaur Ghat in the evening when lakeside havelis light up.',
      'Pre-book sunset boat rides on Lake Pichola during winter peak months.',
      'Most Old City lanes are tight for large SUVs; rely on walking or auto-rickshaws inside the walled area.',
    ],
    categories: {
      attractions: [
        {
          name: 'City Palace Complex',
          description: 'Sprawling 400-year-old Mewar royal palace overlooking Lake Pichola.',
          points: [
            'Mor Chowk peacock mosaics and mirrored royal courtyards',
            'Overlooks Lake Pichola with Lake Palace view',
            'Enter via Badi Pol early to beat tour groups',
          ],
          bestTimeOrHours: '09:30 AM – 05:30 PM',
          travelTip: 'Enter via Badi Pol in the morning before tour buses arrive.',
          locationNote: 'Old City, east bank of Lake Pichola',
        },
        {
          name: 'Jagdish Temple',
          description: '17th-century Indo-Aryan carved marble temple near the palace.',
          points: [
            'Detailed stone carvings of dancers, elephants, and deities',
            'Rises 79 feet above Old City bazaar steps',
            'Evening aarti bells create a captivating atmosphere',
          ],
          bestTimeOrHours: 'Morning aarti ~05:30 AM or evening ~07:00 PM',
          travelTip: 'Pause on the steps outside at dusk to hear evening bells echo down the market.',
          locationNote: 'Jagdish Chowk',
        },
        {
          name: 'Saheliyon Ki Bari',
          description: 'Historic royal courtyard garden with marble fountains.',
          points: [
            'Gravity-fed fountains fed directly from Fateh Sagar Lake',
            'Lotus pools, marble pavilions, and shaded flower avenues',
            'Relaxed 45-minute stop easily paired with lakeside walks',
          ],
          bestTimeOrHours: '09:00 AM – 07:00 PM',
          travelTip: 'Easy 45-minute stop paired with Fateh Sagar Lake nearby.',
          locationNote: 'Panchwati, north of Fateh Sagar',
        },
      ],
      hiddenGems: [
        {
          name: 'Bahubali Hills (Badi Lake)',
          description: 'Hillside viewpoint above quiet Lake Badi away from city bustle.',
          points: [
            'Gentle 15-minute rocky hike to panoramic lake summit',
            'Calm waters and surrounding Aravalli hill views',
            'Best visited at sunrise for gentle light and quiet trails',
          ],
          bestTimeOrHours: 'Sunrise 06:15 – 08:00 AM or sunset',
          travelTip: 'Wear sturdy shoes for the rocky hilltop path and carry drinking water.',
          locationNote: 'Badi Village, ~12 km from Old City',
        },
        {
          name: 'Bagore Ki Haveli Evening Dharohar Dance',
          description: '18th-century waterfront mansion hosting authentic folk arts.',
          points: [
            'Live Rajasthani folk music, puppetry, and brass pot balance dance',
            'Held in open-air courtyards beside Gangaur Ghat',
            'Tickets sell out quickly; queue at the counter by 06:00 PM',
          ],
          bestTimeOrHours: 'Show daily 07:00 – 08:00 PM (tickets sell out)',
          travelTip: 'Queue by 06:00 PM at the ticket counter for courtyard seating.',
          locationNote: 'Gangaur Ghat',
        },
      ],
      sightseeing: [
        {
          name: 'Lake Pichola & Ambrai Ghat',
          description: 'Iconic waterfront view looking across to Taj Lake Palace.',
          points: [
            'Golden-hour reflections of the illuminated City Palace facade',
            'Footbridge crossing from Gangaur Ghat makes for a scenic walk',
            'Waterfront steps perfect for calm evening breezes',
          ],
          bestTimeOrHours: '05:30 PM – 07:30 PM',
          travelTip: 'Cross Daiji footbridge from Gangaur Ghat at golden hour for postcard reflections.',
          locationNote: 'Ambapole / Hanumanghat',
        },
        {
          name: 'Karni Mata Ropeway / Sajjangarh Monsoon Palace',
          description: 'Hilltop viewpoints offering 360-degree views across Udaipur lakes.',
          points: [
            'Bird’s-eye views over Lake Pichola, Fateh Sagar, and Aravalli ranges',
            'Sunset view from the hilltop Monsoon Palace ramparts',
            'Quick cable car ride from Dudh Talai park',
          ],
          bestTimeOrHours: '04:30 PM – 06:30 PM',
          travelTip: 'Check ropeway wait times on weekends or take a cab up to Sajjangarh.',
          locationNote: 'Dudh Talai / Bansdara Peak',
        },
      ],
      restaurants: [
        {
          name: 'Ambrai Restaurant',
          description: 'Open-air lakeside dining deck directly facing City Palace.',
          points: [
            'Water-level tables looking straight at the illuminated palace facade',
            'Traditional Mewari curries and tandoori specialties',
            'Advance reservations essential for lakeside tables',
          ],
          bestTimeOrHours: 'Lunch & Dinner (reserve waterfront tables ahead)',
          travelTip: 'Book a sunset dinner slot a day in advance for lake-edge seating.',
          locationNote: 'Amet Haveli, Chandpole',
        },
        {
          name: 'Natraj Dining Hall & Restaurant',
          description: 'Long-running local spot serving unlimited homestyle thalis.',
          points: [
            'Unlimited authentic Gujarati and Rajasthani vegetarian thalis',
            'Fast-paced, friendly service near the railway station',
            'Arrive early for lunch or dinner to avoid waiting lines',
          ],
          bestTimeOrHours: '11:30 AM – 03:30 PM & 07:00 PM – 10:30 PM',
          travelTip: 'Arrive slightly before 01:00 PM or 08:00 PM to skip the queue.',
          locationNote: 'Bapu Bazaar / Station Road',
        },
        {
          name: 'Jheel’s Ginger Coffee Bar & Bakery',
          description: 'Lakefront cafe at Gangaur Ghat with water views.',
          points: [
            'Rooftop and waterfront seating right above the lake',
            'Freshly brewed espresso, pastries, and wood-fired pizza',
            'Peaceful early morning coffee spot before city streets awaken',
          ],
          bestTimeOrHours: '07:30 AM – 10:30 PM',
          travelTip: 'Great calm spot for morning coffee right after a walk along Gangaur Ghat.',
          locationNote: 'Gangaur Ghat Marg',
        },
      ],
      localDishes: [
        {
          name: 'Gatte Ki Sabzi & Mewari Thali',
          description: 'Steamed gram-flour dumplings in spiced yogurt curry.',
          points: [
            'Tender gram-flour cylinders simmered in tangy spiced gravy',
            'Served with bajra or whole-wheat rotis and garlic chutney',
            'Pinnacle of traditional Mewari vegetarian home cooking',
          ],
          bestTimeOrHours: 'Lunch or dinner',
          travelTip: 'Pair with garlic chutney (lahsun ki chutney) for authentic Mewari heat.',
        },
        {
          name: 'Mirchi Bada & Kadhi Kachori',
          description: 'Crisp fried snacks sold at Old City street stalls.',
          points: [
            'Mild green chillies stuffed with spiced potato and gram flour batter',
            'Flaky dal kachoris drenched in hot turmeric yogurt kadhi',
            'Best eaten hot from kadhai at Chetak Circle street stalls',
          ],
          bestTimeOrHours: 'Morning or 04:00 PM tea snack',
          travelTip: 'Found fresh at street stalls around Chetak Circle and Hathi Pol.',
        },
        {
          name: 'Kulhad Coffee at Fateh Sagar',
          description: 'Lakeside evening coffee served in earthen clay cups.',
          points: [
            'Frothy hot coffee served in terracotta cups along the promenade',
            'Best paired with spicy pav bhaji from Mumbaiya Bazaar stalls',
            'Popular local sunset and post-dinner gathering spot',
          ],
          bestTimeOrHours: '05:30 PM – 09:00 PM',
          travelTip: 'Pair with butter pav bhaji along Mumbaiya Bazaar by the lake.',
        },
      ],
    },
  },
  rishikesh: {
    estimatedTravelTime: '5.5 to 6.5 hours by highway from Delhi',
    overview:
      'Nestled where the emerald Ganga leaves the Himalayan foothills, Rishikesh pairs riverfront ghats, evening Ganga Aarti, suspension bridges, and riverside cafes.',
    travelTips: [
      'Most cafes in Tapovan and Laxman Jhula are completely vegetarian and alcohol-free; carry comfortable walking shoes.',
      'Attend Triveni Ghat or Parmarth Niketan Ganga Aarti by 05:15 PM in winter to get riverside steps.',
      'Confirm whether Laxman Jhula pedestrian bridge or nearby Ram Jhula / Janaki Setu is open during riverfront works.',
    ],
    categories: {
      attractions: [
        {
          name: 'Triveni Ghat & Ganga Aarti',
          description:
            'Sacred confluence ghat hosting dusk lamp-lighting, Vedic chanting, and floating diyas along the Ganga.',
          bestTimeOrHours: 'Aarti around 05:30 PM – 06:30 PM (seasonal)',
          travelTip: 'Arrive 30 minutes early and keep footwear neatly at the ghat stalls.',
          locationNote: 'Mayakund, central Rishikesh',
        },
        {
          name: 'Chaurasi Kutia (Beatles Ashram)',
          description:
            'Forest-ringed 1968 meditation ashram inside Rajaji Reserve featuring stone igloo domes, murals, and quiet jungle paths.',
          bestTimeOrHours: '09:00 AM – 04:00 PM',
          travelTip: 'Bring water and walk from Swargashram along the quiet eastern bank.',
          locationNote: 'Swargashram, east bank',
        },
        {
          name: 'Parmarth Niketan Ashram',
          description:
            'Serene riverfront ashram complex renowned for peaceful gardens and its sunset Ganga Aarti led by chanting students.',
          bestTimeOrHours: 'Daytime visits; evening Aarti ~05:30 – 06:30 PM',
          travelTip: 'Walk across Ram Jhula or Janaki Setu to reach Swargashram on foot.',
          locationNote: 'Swargashram',
        },
      ],
      hiddenGems: [
        {
          name: 'Neer Garh Waterfall',
          description:
            'Multi-tiered forest waterfall with cool turquoise plunge pools a short trek up from Badrinath Highway.',
          bestTimeOrHours: '08:00 AM – 04:00 PM',
          travelTip: 'Hike up to the second higher tier for quieter pools and fewer crowds.',
          locationNote: '5 km north of Laxman Jhula',
        },
        {
          name: 'Vashishta Gufa (Cave)',
          description:
            'Peaceful ancient riverside meditation cave tucked below pine cliffs with pristine white-sand riverbanks.',
          bestTimeOrHours: '07:00 AM – 06:00 PM',
          travelTip: 'Located ~22 km upstream toward Devprayag; combine with a scenic river drive.',
          locationNote: 'Gular Dogi, Badrinath Road',
        },
      ],
      sightseeing: [
        {
          name: 'Ram Jhula & Janaki Setu River Walk',
          description:
            'Iconic pedestrian suspension bridges spanning the turquoise Ganga with panoramic Himalayan foothill views.',
          bestTimeOrHours: 'Sunrise 06:30 AM or golden hour 04:30 PM',
          travelTip: 'Janaki Setu gives wide unobstructed views of both the river and nearby bridges.',
          locationNote: 'Muni Ki Reti / Swargashram',
        },
        {
          name: 'Kunjapuri Devi Temple Sunrise Ridge',
          description:
            'High mountain ridge at 1,676 m overlooking Garhwal snow peaks on one side and the winding Ganga valley below.',
          bestTimeOrHours: '05:30 AM – 07:30 AM sunrise',
          travelTip: 'Bring a warm windproof jacket even in warmer months—morning winds are brisk.',
          locationNote: '25 km uphill from Tapovan',
        },
      ],
      restaurants: [
        {
          name: 'Chotiwala Restaurant',
          description:
            'Iconic Swargashram riverside eatery operating since 1958, famed for North Indian thalis, poori bhaji, and classic lassi.',
          bestTimeOrHours: '08:00 AM – 10:00 PM',
          travelTip: 'Great hearty lunch stop right after walking across Ram Jhula.',
          locationNote: 'Swargashram',
        },
        {
          name: 'Little Buddha Cafe',
          description:
            'Treehouse-style wooden deck perched over the Ganga serving wood-fired bowls, masala chai, and banana pancakes.',
          bestTimeOrHours: '08:00 AM – 10:00 PM',
          travelTip: 'Grab a rail-side floor cushion overlooking the river bends.',
          locationNote: 'Laxman Jhula',
        },
        {
          name: 'Ganga Beach Cafe / Freedom Cafe',
          description:
            'Relaxed open-air cliffside cafes known for fresh smoothies, Israeli platters, and calm sunset river views.',
          bestTimeOrHours: '08:30 AM – 10:00 PM',
          travelTip: 'Ideal morning breakfast spot before rafting or waterfall hikes.',
          locationNote: 'Laxman Jhula riverfront',
        },
      ],
      localDishes: [
        {
          name: 'Aloo Puri & Garhwali Thali',
          description:
            'Crisp puffy wheat puris with spiced potato curry, or regional mountain lentils (gahat/kafuli) with mandua roti.',
          bestTimeOrHours: 'Morning breakfast or lunch',
          travelTip: 'Ask local dhabas in Muni Ki Reti for Garhwali regional specials.',
        },
        {
          name: 'Ayurvedic Ginger Lemon Honey Tea',
          description:
            'Steaming mountain herbal infusion served in nearly every ghat-side cafe after early morning walks.',
          bestTimeOrHours: 'Morning or after river rafting',
          travelTip: 'Pairs wonderfully with hot vegetable momos.',
        },
        {
          name: 'Saffron Kulhad Lassi & Jalebi',
          description:
            'Thick sweet yogurt lassi paired with crisp hot jalebi near Triveni Ghat and Ram Jhula.',
          bestTimeOrHours: 'Morning or post-Aarti evening',
          travelTip: 'Great quick energy snack while exploring the ghats on foot.',
        },
      ],
    },
  },
  manali: {
    estimatedTravelTime: '6.5 to 8 hours by scenic highway from Chandigarh',
    overview:
      'Set in the upper Kullu Valley along the rushing Beas River, Manali pairs cedar forests, ancient timber temples, snow-capped mountain passes, and Old Manali cafes.',
    travelTips: [
      'Stay or walk in Old Manali for cedar-lined lanes and mountain cafes while keeping Mall Road accessible by auto.',
      'Check Atal Tunnel & Rohtang permit advisories a day prior if heading to Sissu or Solang in winter snow.',
      'Layer up after 04:30 PM as valley temperatures drop swiftly once the sun dips behind the peaks.',
    ],
    categories: {
      attractions: [
        {
          name: 'Hadimba Devi Temple',
          description:
            '1553 pagoda-style cedarwood temple set quietly inside towering Dhungri deodar forest.',
          bestTimeOrHours: '08:00 AM – 06:00 PM',
          travelTip: 'Visit before 09:00 AM for peaceful forest light before group buses arrive.',
          locationNote: 'Dhungri Forest, Manali',
        },
        {
          name: 'Solang Valley & Atal Tunnel Scenic Drive',
          description:
            'Broad alpine meadow framed by glaciers offering cable-car views and seamless access through Atal Tunnel into Lahaul.',
          bestTimeOrHours: '08:30 AM – 04:00 PM',
          travelTip: 'Leave Manali by 07:30 AM to beat Solang highway congestion.',
          locationNote: '14 km north of Manali',
        },
        {
          name: 'Manu Temple (Old Manali)',
          description:
            'Ancient stone-and-timber shrine at the top of Old Manali village overlooking terraced apple orchards.',
          bestTimeOrHours: '06:00 AM – 05:00 PM',
          travelTip: 'Walk up through Old Manali’s narrow village paths rather than driving.',
          locationNote: 'Old Manali upper village',
        },
      ],
      hiddenGems: [
        {
          name: 'Jogini Waterfall Trail',
          description:
            'Scenic 45-minute village and pine-forest trail starting behind Vashisht Temple leading to cascading mountain falls.',
          bestTimeOrHours: '08:00 AM – 03:30 PM',
          travelTip: 'Wear grippy sneakers; parts of the stone path stay damp from mist.',
          locationNote: 'Vashisht Village (~4 km from Mall Road)',
        },
        {
          name: 'Naggar Castle & Roerich Art Gallery',
          description:
            '15th-century Himalayan wood-and-stone castle across the valley with sweeping views over Kullu apple orchards.',
          bestTimeOrHours: '09:00 AM – 05:00 PM',
          travelTip: 'Combine with Jana Waterfall along the quiet left-bank road.',
          locationNote: 'Naggar, ~21 km south of Manali',
        },
      ],
      sightseeing: [
        {
          name: 'Sissu Lake & Waterfall (via Atal Tunnel)',
          description:
            'Stark Lahaul valley glacial amphitheater just beyond the 9 km Atal Tunnel with dramatic cliffs and waterfalls.',
          bestTimeOrHours: '09:00 AM – 03:30 PM',
          travelTip: 'Always carry an extra fleece—Lahaul winds are noticeably colder than Manali.',
          locationNote: 'Lahaul Valley (~38 km from Manali)',
        },
        {
          name: 'Vashisht Hot Springs & Valley Overlook',
          description:
            'Natural sulfur thermal springs inside a historic stone temple courtyard looking out over Beas valley peaks.',
          bestTimeOrHours: 'Morning 07:00 – 11:00 AM',
          travelTip: 'Great relaxing soak after returning from Solang or Jogini trek.',
          locationNote: 'Vashisht',
        },
      ],
      restaurants: [
        {
          name: 'Johnson’s Cafe',
          description:
            'Manali classic known for fresh grilled Himalayan river trout, cedar garden seating, and warm fireplace nights.',
          bestTimeOrHours: '09:00 AM – 11:00 PM',
          travelTip: 'Order the local Kullu baked trout with herb butter.',
          locationNote: 'Circuit House Road',
        },
        {
          name: 'Cafe 1947',
          description:
            'Iconic riverside stone-and-wood cafe by the Manalsu stream famous for wood-fired pizza and live acoustic nights.',
          bestTimeOrHours: '12:00 PM – 11:00 PM',
          travelTip: 'Ask for outdoor tables right beside the boulder-strewn stream.',
          locationNote: 'Old Manali bridge',
        },
        {
          name: 'The Lazy Dog Lounge',
          description:
            'Lively riverside deck along the Manalsu River serving Himachali platters, momos, and mountain comfort food.',
          bestTimeOrHours: '11:00 AM – 11:30 PM',
          travelTip: 'Great late-afternoon lunch spot in Old Manali.',
          locationNote: 'Manu Temple Road, Old Manali',
        },
      ],
      localDishes: [
        {
          name: 'Himachali Siddu with Desi Ghee',
          description:
            'Steamed fermented wheat buns stuffed with spiced walnuts, poppy seeds, or lentils, served hot with walnut chutney and ghee.',
          bestTimeOrHours: 'Lunch or evening street snack',
          travelTip: 'Try freshly steamed siddu at Vashisht stalls or local dhabas.',
        },
        {
          name: 'Kullu Pan-Seared Himalayan Trout',
          description:
            'Fresh cold-water rainbow trout caught locally in Kullu streams, pan-seared simply with garlic, butter, and mountain herbs.',
          bestTimeOrHours: 'Lunch or dinner',
          travelTip: 'Best enjoyed fresh in Circuit House Road or Naggar kitchens.',
        },
        {
          name: 'Tibetan Thukpa & Steamed Momos',
          description:
            'Steaming hand-pulled noodle soup and thin-wrapped dumplings served with fiery red chilli garlic sauce.',
          bestTimeOrHours: 'Chilly evenings',
          travelTip: 'Walk Mall Road’s Tibetan food lanes after sunset.',
        },
      ],
    },
  },
  goa: {
    estimatedTravelTime: '1.5 hours by flight or scenic overnight Konkan train',
    overview:
      'India’s coastal paradise blends palm-fringed Arabian Sea coves, Portuguese-era Latin quarters in Fontainhas, spice plantations, and Goan seafood shacks.',
    travelTips: [
      'Split your itinerary intentionally: North Goa (Chapora, Assagao, Anjuna) for cafes/forts and South Goa (Palolem, Agonda, Cabo de Rama) for calm beaches.',
      'Rent scooters or pre-booked cabs cleanly via licensed vendors since rideshare apps do not operate uniformly across Goa.',
      'Beach shacks typically stay active October through May; heritage cafes in Panaji and Assagao run year-round.',
    ],
    categories: {
      attractions: [
        {
          name: 'Fontainhas Latin Quarter & Panaji Heritage Walk',
          description:
            'Pastel ochre-and-indigo Portuguese townhouses with tiled roofs, old bakeries, and quiet cobblestone lanes.',
          bestTimeOrHours: '08:00 AM – 11:00 AM or 04:30 PM – 06:30 PM',
          travelTip: 'Please walk quietly through residential lanes and respect homeowner privacy when taking photos.',
          locationNote: 'Panaji (Panjim)',
        },
        {
          name: 'Basilica of Bom Jesus & Old Goa',
          description:
            'UNESCO World Heritage 16th-century laterite church complex housing ornate baroque altars and expansive lawns.',
          bestTimeOrHours: '09:00 AM – 06:30 PM (Sunday morning mass hours differ)',
          travelTip: 'Cross the road to Se Cathedral right afterward to complete the Old Goa circuit.',
          locationNote: 'Old Goa (~10 km east of Panaji)',
        },
        {
          name: 'Aguada Fort & Lighthouse',
          description:
            '17th-century coastal Portuguese sea fort guarding the Mandovi estuary where river meets the Arabian Sea.',
          bestTimeOrHours: '09:30 AM – 06:00 PM',
          travelTip: 'Visit Lower Aguada (Sinquerim side) for unobstructed ocean waves against the ramparts.',
          locationNote: 'Candolim / Sinquerim, North Goa',
        },
      ],
      hiddenGems: [
        {
          name: 'Cabo de Rama Fort & Pebble Cove',
          description:
            'Quiet cliffside fort ruins overlooking a dramatic palm-lined South Goa bay far from commercial beach strips.',
          bestTimeOrHours: '04:00 PM – 06:30 PM',
          travelTip: 'Drive slightly south afterward to Cola or Agonda for quiet coastal dinner.',
          locationNote: 'Canacona, South Goa',
        },
        {
          name: 'Divar Island Backwater Ferry',
          description:
            'Short free car-and-foot ferry crossing from Old Goa into sleepy emerald paddy fields, old chapels, and riverside roads.',
          bestTimeOrHours: 'Morning 08:00 AM – 11:30 AM',
          travelTip: 'Catch the Ribandar or Old Goa ferry for a peaceful 1-hour scooter loop.',
          locationNote: 'Mandovi River, near Old Goa',
        },
      ],
      sightseeing: [
        {
          name: 'Chapora Fort Sunset Cliff',
          description:
            'Red laterite hilltop fort overlooking Vagator Beach’s crescent cove and sweeping Arabian Sea horizon.',
          bestTimeOrHours: '05:00 PM – 06:45 PM',
          travelTip: 'Walk up 15 minutes from the parking lane in grippy sandals.',
          locationNote: 'Vagator, North Goa',
        },
        {
          name: 'Palolem & Agonda Coastal Bays',
          description:
            'Golden crescent beaches framed by lush coconut palms, calm swimming tides, and wooden sunset cabanas.',
          bestTimeOrHours: 'Sunrise kayaking or sunset walks',
          travelTip: 'Early morning kayak rides at Palolem often spot calm dolphins offshore.',
          locationNote: 'Canacona, South Goa',
        },
      ],
      restaurants: [
        {
          name: 'Vinayak Family Restaurant',
          description:
            'Beloved Assagao courtyard spot serving crisp rava-fried fish thalis, crab xacuti, and authentic Goan home cooking.',
          bestTimeOrHours: '12:00 PM – 03:30 PM & 07:00 PM – 10:30 PM',
          travelTip: 'Lunch thalis get busy around 01:30 PM—arrive right at 12:30 PM.',
          locationNote: 'Assagao, North Goa',
        },
        {
          name: 'Ritz Classic (Panaji)',
          description:
            'Longstanding Panaji institution famous for generous Goan fish curry thalis, Chonak rava fry, and sol kadi.',
          bestTimeOrHours: '11:30 AM – 03:30 PM & 07:00 PM – 10:30 PM',
          travelTip: 'Ask for kingfish or pomfret thali with chilled kokum sol kadi.',
          locationNote: 'Panaji',
        },
        {
          name: 'Confeitaria 31 de Janeiro',
          description:
            'Old-world Fontainhas wood-oven bakery running since 1930, famed for warm Goan poi, bebinca, and coconut tarts.',
          bestTimeOrHours: '07:30 AM – 07:30 PM',
          travelTip: 'Pick up fresh morning bread rolls and plum cake before walking Fontainhas.',
          locationNote: 'Fontainhas, Panaji',
        },
      ],
      localDishes: [
        {
          name: 'Goan Fish Curry & Rice (Xitt Kodi)',
          description:
            'Velvety coconut, tamarind, and Kashmiri chilli curry simmered with fresh catch and served with parboiled red Goan rice.',
          bestTimeOrHours: 'Afternoon Goan Thali lunch',
          travelTip: 'Finish with tangy pink kokum-coconut Sol Kadi to cool the palate.',
        },
        {
          name: 'Ros Omelette & Fresh Poi',
          description:
            'Spiced masala omelette drenched in aromatic coconut xacuti gravy and mopped up with soft hollow Goan poi bread.',
          bestTimeOrHours: 'Evening street snack 06:00 – 10:00 PM',
          travelTip: 'Best found at evening street carts in Panaji, Mapusa, and Margao.',
        },
        {
          name: 'Bebinca & Serradura',
          description:
            'Seven-layered spiced coconut milk pudding caramelized gently over coconut-shell embers, or chilled sawdust cream pudding.',
          bestTimeOrHours: 'Dessert after lunch or bakery stop',
          travelTip: 'Buy sealed traditional bebinca from heritage Panaji bakeries.',
        },
      ],
    },
  },
  delhi: {
    estimatedTravelTime: 'Origin Departure Hub',
    overview:
      'A layered capital of Mughal sandstone gardens, tree-lined Lutyens avenues, indie art alleys, and legendary Old Delhi street kitchens.',
    travelTips: [
      'Use the Delhi Metro (Yellow/Violet lines) to skip cross-city traffic between Old Delhi, Connaught Place, and Qutub Minar.',
      'Wear easy slip-on shoes when visiting Gurudwara Bangla Sahib or Jama Masjid.',
      'Pair Humayun’s Tomb with adjoining Sunder Nursery for a relaxed half-day heritage walk.',
    ],
    categories: {
      attractions: [
        {
          name: 'Humayun’s Tomb',
          description:
            '16th-century Persian-inspired Charbagh garden mausoleum that served as architectural inspiration for the Taj Mahal.',
          bestTimeOrHours: '06:00 AM – 06:00 PM (golden hour best)',
          travelTip: 'Walk straight across into Sunder Nursery right next door afterward.',
          locationNote: 'Nizamuddin East',
        },
        {
          name: 'Qutub Minar Complex',
          description:
            '72.5-meter fluted red sandstone minaret surrounded by carved Indo-Islamic arches and the rust-resistant Iron Pillar.',
          bestTimeOrHours: '07:00 AM – 09:00 PM (illuminated after dusk)',
          travelTip: 'Take the Yellow Line Metro to Qutab Minar station.',
          locationNote: 'Mehrauli',
        },
        {
          name: 'Red Fort & Jama Masjid Corridor',
          description:
            'Monumental Mughal citadel and grand sandstone mosque anchoring the energetic lanes of Shahjahanabad.',
          bestTimeOrHours: '09:30 AM – 04:30 PM (Red Fort closed Mondays)',
          travelTip: 'Ride a cycle rickshaw through Chandni Chowk between Red Fort and Khari Baoli.',
          locationNote: 'Old Delhi',
        },
      ],
      hiddenGems: [
        {
          name: 'Lodhi Art District & Lodhi Garden',
          description:
            'India’s first open-air street art district featuring towering murals beside 15th-century Sayyid and Lodi tombs.',
          bestTimeOrHours: 'Morning 07:00 – 10:30 AM or late afternoon',
          travelTip: 'Walk Khanna Market to Jor Bagh Metro through the painted blocks.',
          locationNote: 'Lodhi Colony',
        },
        {
          name: 'Agrasen Ki Baoli',
          description:
            'Quiet 14th-century 108-step red stone stepwell tucked unexpectedly behind modern Connaught Place towers.',
          bestTimeOrHours: '09:00 AM – 05:30 PM',
          travelTip: 'Free entry; best visited on a weekday morning.',
          locationNote: 'Hailey Road, near Connaught Place',
        },
      ],
      sightseeing: [
        {
          name: 'Sunder Nursery Heritage Park',
          description:
            '90-acre botanical oasis dotted with Mughal pavilions, lotus ponds, and weekend organic markets.',
          bestTimeOrHours: '07:00 AM – 07:00 PM',
          travelTip: 'Grab coffee on the park lawn terrace overlooking the tombs.',
          locationNote: 'Nizamuddin West',
        },
        {
          name: 'Kartavya Path & India Gate',
          description:
            'Tree-lined ceremonial boulevard stretching from Rashtrapati Bhavan to the illuminated sandstone war memorial.',
          bestTimeOrHours: 'Evening 06:00 – 09:30 PM',
          travelTip: 'Cool evening stroll spot once daytime heat settles.',
          locationNote: 'Central Vista',
        },
      ],
      restaurants: [
        {
          name: 'Karim’s (Old Delhi)',
          description:
            'Historic 1913 Mughal-recipe kitchen in Gali Kababian near Jama Masjid famous for slow-cooked mutton burra and tandoori roti.',
          bestTimeOrHours: '09:00 AM – 12:00 AM',
          travelTip: 'Arrive slightly off-peak (around 03:30 PM or early dinner) for faster table turnover.',
          locationNote: 'Gali Kababian, Jama Masjid',
        },
        {
          name: 'Sita Ram Diwan Chand',
          description:
            'Paharganj icon beloved across Delhi for pillowy paneer-stuffed Chole Bhature with spiced pickled green chillies.',
          bestTimeOrHours: '08:00 AM – 05:30 PM',
          travelTip: 'Go before 11:00 AM for freshly fried bhaturas.',
          locationNote: 'Paharganj',
        },
        {
          name: 'Andhra Bhavan Canteen',
          description:
            'No-frills state bhavan mess near India Gate renowned for unlimited traditional Andhra vegetarian thalis and Sunday biryani.',
          bestTimeOrHours: '12:00 PM – 03:00 PM & 07:30 PM – 10:00 PM',
          travelTip: 'Expect a lively local lunch crowd; service is remarkably brisk.',
          locationNote: 'Ashoka Road',
        },
      ],
      localDishes: [
        {
          name: 'Chole Bhature',
          description:
            'Dark tea-spiced chickpea curry paired with puffed golden leavened flatbread and tangy amla pickle.',
          bestTimeOrHours: 'Morning brunch 08:30 – 11:30 AM',
          travelTip: 'Wash down with salted jeera lassi.',
        },
        {
          name: 'Old Delhi Bedmi Puri & Aloo Sabzi',
          description:
            'Crisp urad-dal spiced whole wheat puris served with bubbling hing-flavored potato curry and carrot pickle.',
          bestTimeOrHours: 'Early morning 07:30 – 10:30 AM',
          travelTip: 'Best paired with hot nagori halwa at Chawri Bazar corners.',
        },
        {
          name: 'Daulat Ki Chaat (Winter Special)',
          description:
            'Airy saffron-infused milk foam whipped overnight in winter dew and topped with pistachio and khoya.',
          bestTimeOrHours: 'Winter mornings (Nov – Feb)',
          travelTip: 'Look for brass-bowl vendors in Kinari Bazaar and Dariba Kalan.',
        },
      ],
    },
  },
  ajmer: {
    estimatedTravelTime: '2 to 2.5 hours by road from Jaipur',
    overview:
      'Set in a bowl of Aravalli hills around Ana Sagar Lake, Ajmer pairs centuries-old Sufi heritage, marble lakeside pavilions, and lively bazaar snacks.',
    travelTips: [
      'Dress modestly and cover your head when entering the Dargah Sharif courtyard; leave phones/cameras secure if crowded.',
      'Ana Sagar’s Baradari marble pavilions are calmest near sunset.',
      'Ajmer is just 35–40 minutes over Nag Pahar hills from Pushkar—ideal as a half-day stopover.',
    ],
    categories: {
      attractions: [
        {
          name: 'Ajmer Sharif Dargah',
          description:
            'Revered 13th-century Sufi shrine of Khwaja Moinuddin Chishti featuring marble courtyards, silver doors, and qawwali evenings.',
          bestTimeOrHours: '05:00 AM – 09:00 PM (avoid peak Friday noon rush)',
          travelTip: 'Use official shoe-keeping counters outside Nizam Gate.',
          locationNote: 'Dargah Bazaar',
        },
        {
          name: 'Adhai Din Ka Jhonpra',
          description:
            'Striking 12th-century Indo-Islamic sandstone arcade blending intricately carved pillars and towering arched screens.',
          bestTimeOrHours: '07:00 AM – 07:00 PM',
          travelTip: 'Quiet morning architectural gem a 10-minute walk past Dargah Bazaar.',
          locationNote: 'Lakhan Kothri',
        },
        {
          name: 'Nareli Jain Temple',
          description:
            'Ornate white-and-pink marble Digambar Jain temple set peacefully among hills on Ajmer’s outskirts.',
          bestTimeOrHours: '06:30 AM – 07:30 PM',
          travelTip: 'Great peaceful stop on the highway side toward Jaipur.',
          locationNote: 'Nareli, 7 km east',
        },
      ],
      hiddenGems: [
        {
          name: 'Taragarh Hill Fort',
          description:
            'Steep winding hilltop fortress ruins above Ajmer offering sweeping panoramic views over the lake and city.',
          bestTimeOrHours: 'Morning 07:30 – 10:30 AM',
          travelTip: 'Take a local cab up the steep hill road rather than walking in heat.',
          locationNote: 'Taragarh Hill',
        },
        {
          name: 'Soniji Ki Nasiyan (Red Temple)',
          description:
            '19th-century temple museum housing an intricate two-storey gold-plated wooden diorama of the Jain cosmos.',
          bestTimeOrHours: '08:30 AM – 04:30 PM',
          travelTip: 'Modest entry fee for the Golden Hall gallery.',
          locationNote: 'Prithviraj Marg',
        },
      ],
      sightseeing: [
        {
          name: 'Ana Sagar Lake & Baradari Pavilions',
          description:
            '12th-century artificial lake ringed by Mughal white marble pavilions built by Shah Jahan.',
          bestTimeOrHours: '05:00 PM – 07:00 PM sunset',
          travelTip: 'Stroll the Chopati promenade along the water edge.',
          locationNote: 'Ana Sagar Circular Road',
        },
      ],
      restaurants: [
        {
          name: 'Mango Masala',
          description:
            'Clean, reliable local vegetarian restaurant popular with families for North Indian curries, thalis, and chaat.',
          bestTimeOrHours: '11:00 AM – 11:00 PM',
          travelTip: 'Easy sit-down lunch stop before heading over the hills to Pushkar.',
          locationNote: 'Civil Lines',
        },
        {
          name: 'Shankar Chaat & Kadhi Kachori Stalls',
          description:
            'Naya Bazaar morning favorite serving crispy dal kachori ladled with hot spiced besan kadhi.',
          bestTimeOrHours: '07:30 AM – 02:00 PM',
          travelTip: 'Try Ajmer’s signature kadhi kachori while walking Naya Bazaar.',
          locationNote: 'Naya Bazaar / Station Road',
        },
      ],
      localDishes: [
        {
          name: 'Ajmer Kadhi Kachori',
          description:
            'Ajmer’s beloved street breakfast: crunchy moong-dal kachori drowned in hot, tangy turmeric-gram flour kadhi.',
          bestTimeOrHours: '07:30 AM – 11:00 AM',
          travelTip: 'Ask for extra green chutney on top.',
        },
        {
          name: 'Sohan Halwa',
          description:
            'Caramelized wheat, ghee, and saffron brittle studded with almonds and pistachios sold around Dargah Bazaar.',
          bestTimeOrHours: 'Available all day',
          travelTip: 'Packs well for long road trips in sealed tins.',
        },
      ],
    },
  },
  pushkar: {
    estimatedTravelTime: '35 to 45 minutes across Nag Pahar from Ajmer',
    overview:
      'Cradled around a sacred lake and 52 stone bathing ghats, Pushkar mixes peaceful temple bells, sunset hilltop ropeways, desert camel trails, and rooftop bakeries.',
    travelTips: [
      'Pushkar is strictly vegetarian and alcohol-free around the town and lake.',
      'Remove shoes and avoid photography directly at bathing rituals on sacred ghats.',
      'Catch the Savitri Mata ropeway 45 minutes before sunset for panoramic desert-and-lake vistas.',
    ],
    categories: {
      attractions: [
        {
          name: 'Pushkar Lake & 52 Bathing Ghats',
          description:
            'Sacred oval lake ringed by whitewashed marble ghats where twilight lamps and chants reflect across calm water.',
          bestTimeOrHours: 'Sunrise 06:15 AM or evening aarti 06:00 PM',
          travelTip: 'Gau Ghat and Varaha Ghat are spacious and peaceful for evening reflection.',
          locationNote: 'Central Pushkar',
        },
        {
          name: 'Jagatpita Brahma Mandir',
          description:
            'Rare 14th-century red-spired temple dedicated to Lord Brahma sitting just steps from the lakeside bazaar.',
          bestTimeOrHours: '06:00 AM – 08:30 PM',
          travelTip: 'Lockers are available right outside for bags and phones.',
          locationNote: 'Brahma Temple Road',
        },
      ],
      hiddenGems: [
        {
          name: 'Rangji Temple (Old & New)',
          description:
            'Striking South Indian Dravidian-style gopuram tower blended seamlessly with Rajput sandstone courtyards.',
          bestTimeOrHours: '06:00 AM – 07:00 PM',
          travelTip: 'Notice the dramatic contrast between its Dravidian entrance and Rajasthan streets.',
          locationNote: 'Sadar Bazaar',
        },
        {
          name: 'Old Pushkar Lake Dunes Walk',
          description:
            'Quiet golden sand dunes west of town offering peaceful sunset walks without fairground bustle.',
          bestTimeOrHours: '04:30 PM – 06:30 PM',
          travelTip: 'Ideal 20-minute sunset stroll past the rose farms.',
          locationNote: 'Western outskirts, Pushkar',
        },
      ],
      sightseeing: [
        {
          name: 'Savitri Mata Temple Hill & Ropeway',
          description:
            'Ratnagiri hill summit temple reachable by a quick 6-minute cable car with 360-degree views of Pushkar Lake and sand dunes.',
          bestTimeOrHours: '06:30 AM – 07:30 PM (best at sunset)',
          travelTip: 'Buy round-trip ropeway tickets early if visiting on weekends.',
          locationNote: 'Ratnagiri Hill',
        },
      ],
      restaurants: [
        {
          name: 'Sarweshwar Halwai (Malpua Lane)',
          description:
            'Traditional sweet shop famed for hot crisp rabri malpua fried fresh in ghee near the bazaar.',
          bestTimeOrHours: '08:00 AM – 09:00 PM',
          travelTip: 'Ask for malpua topped warm with thick cardamom rabri.',
          locationNote: 'Main Market / Halwai Gali',
        },
        {
          name: 'Sunset Cafe (Jaipur Ghat)',
          description:
            'Breezy ghat-side terrace right above the water serving masala chai, falafel bowls, and panoramic dusk views.',
          bestTimeOrHours: '08:00 AM – 10:30 PM',
          travelTip: 'Arrive by 05:30 PM for front-row sunset seats above Jaipur Ghat.',
          locationNote: 'Jaipur Ghat',
        },
        {
          name: 'Laughing Buddha Cafe',
          description:
            'Popular rooftop garden cafe offering wood-fired pizzas, hummus platters, and fresh rose-infused drinks.',
          bestTimeOrHours: '08:30 AM – 11:00 PM',
          travelTip: 'Great relaxed dinner spot after evening ghat walks.',
          locationNote: 'Panch Kund Road',
        },
      ],
      localDishes: [
        {
          name: 'Rabri Malpua',
          description:
            'Crisp, syrup-soaked wheat pancakes layered generously with rich saffron-pistachio reduced milk.',
          bestTimeOrHours: 'Afternoon or evening treat',
          travelTip: 'Pushkar’s most iconic sweet specialty—split one portion between two.',
        },
        {
          name: 'Dal Baati & Rose Gulkand Lassi',
          description:
            'Wholesome baked wheat baati paired with fragrant rose-petal preserve lassi made from local Pushkar roses.',
          bestTimeOrHours: 'Lunchtime',
          travelTip: 'Look for fresh Damask rose gulkand shops in Sadar Bazaar.',
        },
      ],
    },
  },
};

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

  const pages = (Object.values(wpRes?.query?.pages || {}) as Array<Record<string, any>>).sort(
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
    const nomRes = await safeFetchJson(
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
    .filter((x) => x && typeof x === 'object' && typeof (x as any).name === 'string')
    .slice(0, max)
    .map((x: any) => {
      const name = String(x.name || '').trim().slice(0, 100);
      const desc = String(x.description || '').trim().slice(0, 120) || name;
      const points = Array.isArray(x.points) && x.points.length > 0
        ? x.points.map((p: any) => String(p).trim()).filter(Boolean).slice(0, 2)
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

function parseJsonFromGeminiText(rawText: string): Record<string, any> {
  const cleaned = rawText
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  if (!cleaned) return {};
  try {
    return JSON.parse(cleaned) as Record<string, any>;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, any>;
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
      let response: any = null;
      let parsed: Record<string, any> = {};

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
    } catch (err: any) {
      const msg = String(err?.message || err || '');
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
