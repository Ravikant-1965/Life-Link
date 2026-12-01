const NEWS_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const FEED_TIMEOUT_MS = 8000;
const MAX_RETURNED_ARTICLES = 24;

const RSS_FEEDS = [
    {
        id: 'bbc-health',
        sourceName: 'BBC Health',
        defaultCategory: 'Public Health',
        url: 'https://feeds.bbci.co.uk/news/health/rss.xml'
    },
    {
        id: 'nyt-health',
        sourceName: 'The New York Times Health',
        defaultCategory: 'Medical Research',
        url: 'https://rss.nytimes.com/services/xml/rss/nyt/Health.xml'
    },
    {
        id: 'kff-health',
        sourceName: 'KFF Health News',
        defaultCategory: 'Medical Research',
        url: 'https://kffhealthnews.org/feed/'
    },
    {
        id: 'npr-health',
        sourceName: 'NPR Health',
        defaultCategory: 'Public Health',
        url: 'https://feeds.npr.org/103537970/rss.xml'
    },
    {
        id: 'news-medical',
        sourceName: 'News-Medical',
        defaultCategory: 'Medical Research',
        url: 'https://www.news-medical.net/syndication.axd?format=rss'
    },
    {
        id: 'who-news',
        sourceName: 'World Health Organization',
        defaultCategory: 'Public Health',
        url: 'https://www.who.int/rss-feeds/news-english.xml'
    },
    {
        id: 'medlineplus',
        sourceName: 'MedlinePlus (NIH)',
        defaultCategory: 'Medical Research',
        url: 'https://medlineplus.gov/feeds/whatsnew.xml'
    }
];

const GOOGLE_HEALTH_FALLBACK_FEED = {
    id: 'google-health',
    sourceName: 'Google Health News',
    defaultCategory: 'Medical Research',
    url: 'https://news.google.com/rss/headlines/section/topic/HEALTH?hl=en-US&gl=US&ceid=US:en'
};

const CURATED_FALLBACK_ARTICLES = [
    {
        id: 'news-1',
        title: 'Global Guidelines on Rapid Emergency Triage & Allergy Screening',
        category: 'Emergency Medicine',
        tag: 'Critical Care',
        date: 'October 2026',
        readTime: '3 min read',
        source: 'World Health Organization',
        summary: 'New clinical protocols emphasize immediate verification of drug allergies and blood types in trauma bays before antibiotic administration, cutting adverse reactions by 42%.',
        impact: 'Relevant for patients with Penicillin, NSAID, or food allergies.',
        promptSuggestion: 'Explain how emergency doctors use my allergy records during rapid triage.',
        url: 'https://www.who.int/news-room'
    },
    {
        id: 'news-2',
        title: 'AI Vector Search in Personal Health: Transforming Emergency Record Retrieval',
        category: 'Health Tech',
        tag: 'AI & Diagnostics',
        date: 'October 2026',
        readTime: '4 min read',
        source: 'Digital Health Journal',
        summary: 'Retrieval-Augmented Generation (RAG) models connected to patient encrypted records enable verified emergency teams to query complex medical histories in natural language within seconds.',
        impact: 'Directly powers LifeLink RAG medical assistant capabilities.',
        promptSuggestion: 'How does LifeLink protect my medical documents while enabling AI search?',
        url: ''
    },
    {
        id: 'news-3',
        title: 'Cardiovascular Risk Prevention: New Blood Biomarker Recommendations',
        category: 'Cardiology',
        tag: 'Preventive Care',
        date: 'September 2026',
        readTime: '5 min read',
        source: 'Cardiology Review',
        summary: 'Comprehensive lifestyle profiling alongside early lipid and inflammatory marker testing helps identify cardiac vulnerabilities a decade earlier than conventional metrics.',
        impact: 'Recommended for adults managing chronic blood pressure or metabolic conditions.',
        promptSuggestion: 'What preventive cardiac checks are recommended for my age and health profile?',
        url: ''
    },
    {
        id: 'news-4',
        title: 'Digital Medication Tracking Reduces Polypharmacy Interactions in Ambulatory Care',
        category: 'Pharmacology',
        tag: 'Patient Safety',
        date: 'September 2026',
        readTime: '4 min read',
        source: 'Clinical Pharmacology Journal',
        summary: 'Photo-documented medication logs allow emergency physicians to spot conflicting prescriptions, expired regimens, and dosage discrepancies in real time.',
        impact: 'Relevant for patients with 2 or more daily prescription medications.',
        promptSuggestion: 'Review my uploaded medication photos and list potential side-effects.',
        url: ''
    },
    {
        id: 'news-5',
        title: 'Organ Donor Registry Integration: Accelerating Life-Saving Crossmatches',
        category: 'Transplantology',
        tag: 'Public Health',
        date: 'August 2026',
        readTime: '3 min read',
        source: 'National Organ Procurement Alliance',
        summary: 'Real-time verified organ donor status on portable health IDs facilitates immediate coordination between trauma centers and procurement networks.',
        impact: 'Directly linked to your LifeLink organ donor status setting.',
        promptSuggestion: 'How is my organ donor preference verified by hospital teams?',
        url: ''
    }
];

let newsCache = {
    expiresAt: 0,
    payload: null
};

const ENTITY_MAP = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    rsquo: "'",
    lsquo: "'",
    rdquo: '"',
    ldquo: '"',
    ndash: '–',
    mdash: '—',
    hellip: '...'
};

function decodeEntities(str) {
    if (!str) return '';
    return String(str)
        .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
            const code = parseInt(hex, 16);
            return Number.isFinite(code) ? String.fromCodePoint(code) : '';
        })
        .replace(/&#(\d+);/g, (_, dec) => {
            const code = parseInt(dec, 10);
            return Number.isFinite(code) ? String.fromCodePoint(code) : '';
        })
        .replace(/&([a-zA-Z]+);/g, (full, name) => ENTITY_MAP[name.toLowerCase()] ?? full);
}

function stripCdataAndHtml(raw) {
    if (!raw) return '';
    let text = String(raw)
        .replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/i, '$1')
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1');
    text = decodeEntities(text);
    text = text.replace(/<[^>]*>/g, ' ');
    text = decodeEntities(text);
    return text.replace(/\s+/g, ' ').trim();
}

function extractXmlTag(block, tagName) {
    const regex = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'i');
    const match = block.match(regex);
    return match ? match[1].trim() : '';
}

function truncateSummary(text, maxLen = 240) {
    const clean = (text || '').trim();
    if (!clean) return 'Click "Read Article" to view the full clinical briefing from the original publisher.';
    if (clean.length <= maxLen) return clean;
    const sliced = clean.slice(0, maxLen);
    const lastSpace = sliced.lastIndexOf(' ');
    return `${(lastSpace > 120 ? sliced.slice(0, lastSpace) : sliced).trim()}...`;
}

function estimateReadTime(text) {
    const words = String(text || '').trim().split(/\s+/).filter(Boolean).length;
    const mins = Math.max(2, Math.min(8, Math.ceil(words / 45) + 1));
    return `${mins} min read`;
}

function formatPublishedDate(dateStr) {
    if (!dateStr) return { label: 'Recent', timestamp: 0 };
    const parsed = new Date(dateStr);
    if (Number.isNaN(parsed.getTime())) {
        return { label: 'Recent', timestamp: 0 };
    }
    const label = parsed.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric'
    });
    return { label, timestamp: parsed.getTime() };
}

const CATEGORY_RULES = [
    {
        category: 'Emergency Medicine',
        tag: 'Critical Care',
        impact: 'Relevant for urgent trauma readiness, allergy safety, and acute care awareness.',
        keywords: ['emergency', 'trauma', 'triage', 'outbreak', 'icu', 'ambulance', 'allergy', 'allergies', 'anaphylaxis', 'stroke', 'sepsis', 'resuscitation', 'first aid', 'poisoning', 'measles', 'ebola', 'cholera']
    },
    {
        category: 'Cardiology',
        tag: 'Heart & Metabolic',
        impact: 'Important if you track blood pressure, cholesterol, or cardiovascular health.',
        keywords: ['heart', 'cardiac', 'cardiovascular', 'hypertension', 'blood pressure', 'cholesterol', 'arrhythmia', 'artery', 'coronary', 'diabetes', 'metabolic', 'obesity']
    },
    {
        category: 'Pharmacology',
        tag: 'Medications & Safety',
        impact: 'Useful context for prescription safety, drug approvals, and medication tracking.',
        keywords: ['drug', 'drugs', 'medication', 'medications', 'medicine', 'vaccine', 'vaccines', 'antibiotic', 'antibiotics', 'fda', 'prescription', 'prescriptions', 'dosage', 'pill', 'pills', 'therapy', 'treatment', 'recall', 'insulin', 'glp-1', 'ozempic', 'pharmacy', 'pharmacies']
    },
    {
        category: 'Health Tech',
        tag: 'AI & Digital Health',
        impact: 'Highlights new diagnostics, digital records, and medical technology advancements.',
        keywords: ['ai', 'artificial intelligence', 'algorithm', 'wearable', 'telehealth', 'digital health', 'imaging', 'mri', 'diagnostic', 'diagnostics', 'robot', 'genomic', 'sensor', 'blood test', 'screening']
    },
    {
        category: 'Medical Research',
        tag: 'Clinical Science',
        impact: 'Summarizes emerging clinical evidence you can review with Life-Link.',
        keywords: ['study', 'research', 'scientists', 'researchers', 'clinical', 'cancer', 'alzheimer', 'brain', 'gene', 'immune', 'biomarker', 'hiv', 'trial']
    }
];

function matchesWholeKeyword(haystack, keyword) {
    const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(haystack);
}

function classifyArticle(title, summary, fallbackCategory = 'Public Health') {
    const haystack = `${title} ${summary}`;
    for (const rule of CATEGORY_RULES) {
        if (rule.keywords.some((kw) => matchesWholeKeyword(haystack, kw))) {
            return {
                category: rule.category,
                tag: rule.tag,
                impact: rule.impact
            };
        }
    }
    return {
        category: fallbackCategory,
        tag: fallbackCategory === 'Medical Research' ? 'Clinical Science' : 'Health Advisory',
        impact: 'Stay informed on verified public health guidance and discuss how it relates to your profile.'
    };
}

function sanitizeImageUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    let decoded = decodeEntities(
        rawUrl
            .replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/i, '$1')
            .trim()
    );
    if (!/^https?:\/\//i.test(decoded)) return '';
    if (/(republication-pixel|npr-rss-pixel|\/tracking\/|pixel\.|spacer|1x1|doubleclick|googlesyndication|google-analytics|feedburner|beacon|tracker|\.ico(\?|$)|\.svg(\?|$))/i.test(decoded)) {
        return '';
    }
    if (decoded.includes('ichef.bbci.co.uk/ace/standard/240/')) {
        decoded = decoded.replace('/ace/standard/240/', '/ace/standard/624/');
    }
    return decoded;
}

function extractImageUrlFromRssItem(block, rawDesc, rawContent) {
    // 1. <media:content url="...">
    const mediaContents = [...block.matchAll(/<media:content\b([^>]*)>/gi)];
    for (const m of mediaContents) {
        const attrs = m[1] || '';
        if (/\b(?:type|medium)=["'](?:video|audio)\b/i.test(attrs)) continue;
        const urlMatch = attrs.match(/\burl=["']([^"']+)["']/i);
        const clean = sanitizeImageUrl(urlMatch?.[1]);
        if (clean) return clean;
    }

    // 2. <enclosure url="..." type="image/...">
    const enclosures = [...block.matchAll(/<enclosure\b([^>]*)>/gi)];
    for (const m of enclosures) {
        const attrs = m[1] || '';
        const typeMatch = attrs.match(/\btype=["']([^"']+)["']/i);
        if (typeMatch && !/^image\//i.test(typeMatch[1])) continue;
        const urlMatch = attrs.match(/\burl=["']([^"']+)["']/i);
        const clean = sanitizeImageUrl(urlMatch?.[1]);
        if (clean) return clean;
    }

    // 3. First non-tracking <img> inside content:encoded or description
    for (const htmlSource of [rawContent, rawDesc]) {
        if (!htmlSource) continue;
        const decodedHtml = decodeEntities(String(htmlSource).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1'));
        const imgTags = [...decodedHtml.matchAll(/<img\b([^>]*)>/gi)];
        for (const tag of imgTags) {
            const attrs = tag[1] || '';
            if (/\b(?:width|height)=["']?1(?:px)?["']?(?:\s|$)/i.test(attrs)) continue;
            if (/\bid=["'][^"']*pixel/i.test(attrs)) continue;
            const srcMatch = attrs.match(/\bsrc=["']([^"']+)["']/i);
            const clean = sanitizeImageUrl(srcMatch?.[1]);
            if (clean) return clean;
        }
    }

    // 4. <media:thumbnail url="...">
    const thumbMatch = block.match(/<media:thumbnail\b[^>]*\burl=["']([^"']+)["']/i);
    return sanitizeImageUrl(thumbMatch?.[1]);
}

function buildNormalizedArticle({ id, feedId, title, rawSummary, url, source, publishedAt, defaultCategory, imageUrl }) {
    const cleanTitle = stripCdataAndHtml(title);
    if (!cleanTitle || cleanTitle.length < 12) return null;

    let displayTitle = cleanTitle;
    let displaySource = source;

    // Google News RSS titles end with " - Publisher Name"
    if (feedId === 'google-health' || (displaySource && cleanTitle.endsWith(` - ${displaySource}`))) {
        const splitIdx = cleanTitle.lastIndexOf(' - ');
        if (splitIdx > 15) {
            displayTitle = cleanTitle.slice(0, splitIdx).trim();
            const extractedSource = cleanTitle.slice(splitIdx + 3).trim();
            if ((!displaySource || displaySource === 'Google Health News') && extractedSource && extractedSource.length <= 60) {
                displaySource = extractedSource;
            }
        }
    }

    let cleanedSummaryText = stripCdataAndHtml(rawSummary);
    if (feedId === 'google-health') {
        const decodedHtml = decodeEntities(String(rawSummary || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1'));
        const liMatches = [...decodedHtml.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)];
        if (liMatches.length > 0) {
            const firstDifferent = liMatches
                .map((m) => stripCdataAndHtml(m[1]))
                .find((txt) => txt && !txt.toLowerCase().startsWith(displayTitle.slice(0, 30).toLowerCase()));
            cleanedSummaryText = firstDifferent
                ? `Published by ${displaySource}. Related coverage: ${firstDifferent}`
                : `Published by ${displaySource}. Read the original article or discuss key clinical findings with Life-Link.`;
        } else if (cleanedSummaryText.startsWith(displayTitle)) {
            cleanedSummaryText = cleanedSummaryText
                .slice(displayTitle.length)
                .replace(new RegExp(`^\\s*[-–|:]?\\s*(?:${displaySource.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})?\\s*`, 'i'), '')
                .trim();
        }
        if (!cleanedSummaryText || cleanedSummaryText.length < 25) {
            cleanedSummaryText = `Published by ${displaySource}. Read the original article or click Discuss with Life-Link for an overview.`;
        }
    }

    const cleanSummary = truncateSummary(cleanedSummaryText);
    const { category, tag, impact } = classifyArticle(displayTitle, cleanSummary, defaultCategory);
    const { label: dateLabel, timestamp } = formatPublishedDate(publishedAt);

    return {
        id,
        title: displayTitle,
        category,
        tag,
        date: dateLabel,
        readTime: estimateReadTime(`${displayTitle} ${cleanSummary}`),
        source: displaySource,
        summary: cleanSummary,
        impact,
        promptSuggestion: `Explain "${displayTitle}" in plain language and summarize the key clinical takeaways.`,
        url: (url || '').trim(),
        imageUrl: sanitizeImageUrl(imageUrl),
        _timestamp: timestamp
    };
}

function parseRssFeed(xmlText, feedMeta) {
    if (!xmlText || typeof xmlText !== 'string') return [];
    const items = [];
    const itemRegex = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
    let match;
    let index = 0;

    while ((match = itemRegex.exec(xmlText)) !== null && items.length < 10) {
        const block = match[1];
        const rawTitle = extractXmlTag(block, 'title');
        const rawLink = extractXmlTag(block, 'link') || extractXmlTag(block, 'guid');
        const rawDesc = extractXmlTag(block, 'description');
        const rawContent = extractXmlTag(block, 'content:encoded');
        const rawDate = extractXmlTag(block, 'pubDate') || extractXmlTag(block, 'dc:date');
        const rawSource = extractXmlTag(block, 'source');

        const cleanLink = stripCdataAndHtml(rawLink);
        if (!/^https?:\/\//i.test(cleanLink)) continue;

        const cleanSource = stripCdataAndHtml(rawSource) || feedMeta.sourceName;
        const extractedImage = extractImageUrlFromRssItem(block, rawDesc, rawContent);
        const normalized = buildNormalizedArticle({
            id: `${feedMeta.id}-${index++}`,
            feedId: feedMeta.id,
            title: rawTitle,
            rawSummary: rawDesc || rawContent,
            url: cleanLink,
            source: cleanSource,
            publishedAt: stripCdataAndHtml(rawDate),
            defaultCategory: feedMeta.defaultCategory,
            imageUrl: extractedImage
        });

        if (normalized) {
            items.push(normalized);
        }
    }

    return items;
}

async function fetchSingleRssFeed(feedMeta) {
    const response = await fetch(feedMeta.url, {
        headers: {
            'User-Agent': 'LifeLink-HealthNews/1.0 (+https://lifelink.local)',
            Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8'
        },
        signal: AbortSignal.timeout(FEED_TIMEOUT_MS)
    });

    if (!response.ok) {
        throw new Error(`RSS ${feedMeta.id} HTTP ${response.status}`);
    }

    const xml = await response.text();
    if (!xml.includes('<item')) {
        throw new Error(`RSS ${feedMeta.id} returned non-RSS payload`);
    }

    return parseRssFeed(xml, feedMeta);
}

async function fetchFromGNews() {
    const apiKey = process.env.GNEWS_API_KEY;
    if (!apiKey) return [];

    const url = `https://gnews.io/api/v4/top-headlines?category=health&lang=en&max=10&apikey=${encodeURIComponent(apiKey)}`;
    const response = await fetch(url, {
        signal: AbortSignal.timeout(FEED_TIMEOUT_MS)
    });

    if (!response.ok) {
        throw new Error(`GNews HTTP ${response.status}`);
    }

    const data = await response.json();
    if (!Array.isArray(data.articles)) return [];

    return data.articles
        .map((art, idx) =>
            buildNormalizedArticle({
                id: `gnews-${idx}`,
                title: art.title,
                rawSummary: art.description || art.content || '',
                url: art.url,
                source: art.source?.name || 'GNews Health',
                publishedAt: art.publishedAt,
                defaultCategory: 'Public Health',
                imageUrl: art.image || ''
            })
        )
        .filter(Boolean);
}

function deduplicateAndSort(articles) {
    const seenTitles = new Set();
    const seenUrls = new Set();
    const sorted = [...articles].sort((a, b) => (b._timestamp || 0) - (a._timestamp || 0));

    // Group deduplicated articles by publisher source (each kept newest-first),
    // then interleave round-robin so one high-volume feed doesn't crowd out BBC, NYT, NPR, KFF, or WHO.
    const bySource = new Map();
    for (const art of sorted) {
        const titleKey = art.title.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 55);
        const urlKey = (art.url || '').toLowerCase();
        if (!titleKey || seenTitles.has(titleKey) || (urlKey && seenUrls.has(urlKey))) {
            continue;
        }
        seenTitles.add(titleKey);
        if (urlKey) seenUrls.add(urlKey);

        const { _timestamp, ...publicArticle } = art;
        const srcKey = publicArticle.source || 'Health Feed';
        if (!bySource.has(srcKey)) bySource.set(srcKey, []);
        bySource.get(srcKey).push(publicArticle);
    }

    const unique = [];
    const queues = [...bySource.values()];
    let added = true;
    while (unique.length < MAX_RETURNED_ARTICLES && added) {
        added = false;
        for (const queue of queues) {
            if (queue.length > 0 && unique.length < MAX_RETURNED_ARTICLES) {
                unique.push(queue.shift());
                added = true;
            }
        }
    }

    return unique;
}

async function fetchArticleOgImage(articleUrl) {
    if (!articleUrl || articleUrl.includes('news.google.com')) return '';
    try {
        const res = await fetch(articleUrl, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (compatible; LifeLink-HealthNews/1.0)',
                Accept: 'text/html,application/xhtml+xml'
            },
            signal: AbortSignal.timeout(3500)
        });
        if (!res.ok) return '';
        const contentType = res.headers.get('content-type') || '';
        if (!contentType.includes('text/html')) return '';
        const html = (await res.text()).slice(0, 65000);
        const patterns = [
            /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i,
            /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i,
            /<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i,
            /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']twitter:image["']/i
        ];
        for (const regex of patterns) {
            const match = html.match(regex);
            if (match?.[1]) {
                const candidate = match[1].startsWith('/') ? new URL(match[1], articleUrl).href : match[1];
                const clean = sanitizeImageUrl(candidate);
                if (clean) return clean;
            }
        }
    } catch (_err) {
        return '';
    }
    return '';
}

async function enrichMissingArticleImages(articles) {
    const candidates = articles.filter((a) => !a.imageUrl && a.url && !a.url.includes('news.google.com')).slice(0, 8);
    if (candidates.length === 0) return;

    await Promise.allSettled(
        candidates.map(async (art) => {
            const ogImg = await fetchArticleOgImage(art.url);
            if (ogImg) {
                art.imageUrl = ogImg;
            }
        })
    );
}

async function getMedicalNews({ forceRefresh = false } = {}) {
    const now = Date.now();
    if (!forceRefresh && newsCache.payload && now < newsCache.expiresAt) {
        return {
            ...newsCache.payload,
            cached: true
        };
    }

    let collected = [];
    let sourceType = 'live-rss';

    // Tier 1: Optional GNews API if configured
    if (process.env.GNEWS_API_KEY) {
        try {
            const gnewsArticles = await fetchFromGNews();
            if (gnewsArticles.length > 0) {
                collected.push(...gnewsArticles);
                sourceType = 'gnews+rss';
            }
        } catch (err) {
            console.warn('[NewsService] GNews fetch failed, continuing with RSS feeds:', err.message);
        }
    }

    // Tier 2: Official & publisher Health/Medical RSS feeds (with article photos & direct URLs)
    const feedResults = await Promise.allSettled(RSS_FEEDS.map((feed) => fetchSingleRssFeed(feed)));
    feedResults.forEach((result, idx) => {
        if (result.status === 'fulfilled') {
            collected.push(...result.value);
        } else {
            console.warn(`[NewsService] ${RSS_FEEDS[idx].id} failed:`, result.reason?.message || result.reason);
        }
    });

    // Only pull Google Health RSS if direct publisher feeds yielded fewer than 10 articles
    if (collected.length < 10) {
        try {
            const fallbackGoogle = await fetchSingleRssFeed(GOOGLE_HEALTH_FALLBACK_FEED);
            collected.push(...fallbackGoogle);
        } catch (err) {
            console.warn('[NewsService] google-health fallback failed:', err.message);
        }
    }

    const finalArticles = deduplicateAndSort(collected);

    if (finalArticles.length === 0) {
        return {
            articles: CURATED_FALLBACK_ARTICLES,
            sourceType: 'curated-fallback',
            fetchedAt: new Date(now).toISOString(),
            cached: false
        };
    }

    // Enrich direct-publisher articles (e.g. WHO) that do not embed images in RSS XML
    await enrichMissingArticleImages(finalArticles);

    const payload = {
        articles: finalArticles,
        sourceType,
        fetchedAt: new Date(now).toISOString()
    };

    newsCache = {
        expiresAt: now + NEWS_CACHE_TTL_MS,
        payload
    };

    return {
        ...payload,
        cached: false
    };
}

module.exports = {
    getMedicalNews,
    CURATED_FALLBACK_ARTICLES
};
