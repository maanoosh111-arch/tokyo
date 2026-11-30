const DEFAULT_SHEET_ID = '1HlXgDTdGNHVbx-h1PgL9LnjjQiIrohjlPfiyV09qK90';
const CACHE_TTL_MS = 15_000;

const FALLBACK_TABS = [
  { name: 'كريب', gid: '0' },
  { name: 'شاورما', gid: '1399998156' },
  { name: 'صاروخ', gid: '707049732' },
];

let cache = {
  fetchedAt: 0,
  categories: [],
  internalProducts: [],
  byId: new Map(),
  bySlug: new Map(),
};

/**
 * RFC-4180 compliant CSV parser supporting quoted fields, embedded commas,
 * embedded newlines, and escaped double quotes ("").
 */
export function parseRFC4180CSV(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const input = String(text || '').replace(/^\uFEFF/, '');

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (input[i + 1] === '\n') {
        i += 1;
      }
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

/**
 * Extract safe HTTP(S) image URLs from plain text or spreadsheet formulas like =IMAGE("...")
 */
export function extractImageUrls(rawCell) {
  const val = String(rawCell || '').trim();
  if (!val) return [];

  const urls = [];
  // Match all http(s) URLs, stripping formula wrappers like =IMAGE("...")
  const regex = /https?:\/\/[^\s"'<>(),;]+/gi;
  let match;
  while ((match = regex.exec(val)) !== null) {
    let url = match[0].replace(/["']+$/, '');
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        urls.push(parsed.toString());
      }
    } catch {
      // Ignore invalid URL fragments
    }
  }
  return urls;
}

function sanitizeNumber(raw) {
  if (raw === undefined || raw === null) return NaN;
  const cleaned = String(raw).replace(/[^\d.-]/g, '').trim();
  if (!cleaned) return NaN;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : NaN;
}

function buildEnglishSlug(productName, fallbackId, usedSlugs) {
  const latinOnly = String(productName || '')
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9\s_-]/g, ' ')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '');

  const base = latinOnly || String(fallbackId).replace(/[^A-Za-z0-9_-]/g, '');
  let candidate = base || 'item';
  let counter = 2;
  while (usedSlugs.has(candidate.toLowerCase())) {
    candidate = `${base}-${counter}`;
    counter += 1;
  }
  usedSlugs.add(candidate.toLowerCase());
  return candidate;
}

function unescapeSheetName(raw) {
  return raw
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
    .trim();
}

export async function discoverWorksheetTabs(sheetId) {
  const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/htmlview`;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'TOKYO-Storefront/1.0' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`Tab discovery HTTP ${res.status}`);
    const html = await res.text();

    const tabs = [];
    const seenGids = new Set();
    const pattern = /items\.push\(\{\s*name:\s*"([^"]+)"[^}]*?gid:\s*"([0-9]+)"/g;
    let m;
    while ((m = pattern.exec(html)) !== null) {
      const name = unescapeSheetName(m[1]);
      const gid = m[2];
      if (name && !seenGids.has(gid)) {
        seenGids.add(gid);
        tabs.push({ name, gid });
      }
    }

    if (tabs.length > 0) return tabs;
  } catch (err) {
    console.warn('[sheets] Dynamic tab discovery fell back to default tabs:', err.message);
  }
  return FALLBACK_TABS;
}

async function fetchTabCsv(sheetId, gid) {
  const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/export?format=csv&gid=${encodeURIComponent(gid)}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'TOKYO-Storefront/1.0' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`CSV export failed for gid=${gid}: HTTP ${res.status}`);
  }
  return res.text();
}

function parseTabProducts(csvText, categoryName, gid, usedSlugs, globalIndexStart) {
  const rows = parseRFC4180CSV(csvText);
  if (rows.length === 0) return { products: [], nextIndex: globalIndexStart };

  const header = rows[0].map((h) => String(h || '').trim().toLowerCase());
  const findCol = (needle, fallbackIdx) => {
    const idx = header.findIndex((h) => h === needle || h.includes(needle));
    return idx >= 0 ? idx : fallbackIdx;
  };

  const nameIdx = findCol('product name', 0);
  const priceIdx = findCol('price', 1);
  const costIdx = findCol('cost', 2);
  const profitIdx = findCol('profit', 3);
  const descIdx = findCol('description', 4);
  const primaryImgIdx = findCol('primary image', 5);
  const prevIdx = findCol('prev', 6);
  const extraImgIdx = findCol('extra images', 7);

  const products = [];
  let seq = globalIndexStart;

  for (let r = 1; r < rows.length; r += 1) {
    const row = rows[r];
    if (!row || row.every((cell) => !String(cell || '').trim())) continue;

    const name = String(row[nameIdx] || '').trim();
    if (!name) continue;

    const rawPrice = sanitizeNumber(row[priceIdx]);
    const price = Number.isFinite(rawPrice) ? rawPrice : 0;

    const rawCost = sanitizeNumber(row[costIdx]);
    const cost = Number.isFinite(rawCost) ? rawCost : 0;

    const rawProfit = sanitizeNumber(row[profitIdx]);
    const profit = Number.isFinite(rawProfit)
      ? rawProfit
      : (Number.isFinite(rawPrice) && Number.isFinite(rawCost) ? price - cost : 0);

    const description = String(row[descIdx] || '').trim();

    const primaryCandidates = extractImageUrls(row[primaryImgIdx]);
    const primaryImage = primaryCandidates[0] || '';

    // Collect Extra Images from Extra Images column AND any trailing columns, strictly skipping Prev
    const extraImages = [];
    for (let c = extraImgIdx; c < row.length; c += 1) {
      if (c === prevIdx) continue;
      const urls = extractImageUrls(row[c]);
      for (const u of urls) {
        if (u !== primaryImage && !extraImages.includes(u)) {
          extraImages.push(u);
        }
      }
    }

    const images = primaryImage ? [primaryImage, ...extraImages] : [...extraImages];
    const id = `tokyo-${seq}`;
    seq += 1;
    const slug = buildEnglishSlug(name, id, usedSlugs);

    products.push({
      id,
      slug,
      name,
      category: categoryName,
      gid,
      price,
      cost,
      profit,
      description,
      primaryImage,
      extraImages,
      images,
    });
  }

  return { products, nextIndex: seq };
}

export async function syncCatalog({ fresh = false } = {}) {
  const now = Date.now();
  if (!fresh && cache.fetchedAt > 0 && now - cache.fetchedAt < CACHE_TTL_MS) {
    return cache;
  }

  const sheetId = process.env.GOOGLE_SHEET_ID || DEFAULT_SHEET_ID;
  const tabs = await discoverWorksheetTabs(sheetId);

  const tabResults = await Promise.allSettled(
    tabs.map(async (tab) => {
      const csv = await fetchTabCsv(sheetId, tab.gid);
      return { tab, csv };
    })
  );

  const usedSlugs = new Set();
  const categories = [];
  const internalProducts = [];
  const byId = new Map();
  const bySlug = new Map();
  let seq = 1;

  for (let i = 0; i < tabs.length; i += 1) {
    const tab = tabs[i];
    categories.push(tab.name);
    const result = tabResults[i];
    if (result.status !== 'fulfilled') {
      console.warn(`[sheets] Failed tab "${tab.name}" (${tab.gid}):`, result.reason?.message);
      continue;
    }

    const parsed = parseTabProducts(result.value.csv, tab.name, tab.gid, usedSlugs, seq);
    seq = parsed.nextIndex;
    for (const product of parsed.products) {
      internalProducts.push(product);
      byId.set(product.id, product);
      bySlug.set(product.slug.toLowerCase(), product);
    }
  }

  cache = {
    fetchedAt: Date.now(),
    categories,
    internalProducts,
    byId,
    bySlug,
  };

  return cache;
}

export function stripInternalFields(product) {
  return {
    id: product.id,
    slug: product.slug,
    name: product.name,
    category: product.category,
    price: product.price,
    description: product.description,
    primaryImage: product.primaryImage,
    extraImages: product.extraImages,
    images: product.images,
  };
}

export async function getPublicCatalog({ fresh = false } = {}) {
  const data = await syncCatalog({ fresh });
  return {
    categories: data.categories,
    products: data.internalProducts.map(stripInternalFields),
    fetchedAt: new Date(data.fetchedAt).toISOString(),
    empty: data.internalProducts.length === 0,
  };
}

export async function getAdminCatalog({ fresh = false } = {}) {
  // Explicitly keeps cost & profit internal unless needed; catalog preview still hides cost/profit on public API
  const data = await syncCatalog({ fresh });
  return {
    categories: data.categories,
    products: data.internalProducts.map(stripInternalFields),
    fetchedAt: new Date(data.fetchedAt).toISOString(),
    empty: data.internalProducts.length === 0,
  };
}

export async function getInternalProductMap({ fresh = false } = {}) {
  const data = await syncCatalog({ fresh });
  return data.byId;
}
