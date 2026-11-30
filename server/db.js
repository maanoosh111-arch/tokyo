import fs from 'node:fs/promises';
import path from 'node:path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_FILE = path.join(DATA_DIR, 'store-db.json');

const DEFAULT_SETTINGS = {
  isOpen: true,
  openTime: '12:00 PM',
  closeTime: '02:00 AM',
  customerNote: '',
  deliveryFee: 25,
  baselineResetAt: null,
  adminPinHash: null,
  updatedAt: new Date().toISOString(),
};

let state = {
  settings: { ...DEFAULT_SETTINGS },
  orders: [],
  nextOrderNum: 1001,
};

let writeQueue = Promise.resolve();

function getSupabaseConfig() {
  const url = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    ''
  ).trim();
  if (!url || !key) return null;
  return { url, key };
}

async function supabaseFetch(cfg, tablePath, options = {}) {
  const headers = {
    apikey: cfg.key,
    Authorization: `Bearer ${cfg.key}`,
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  const res = await fetch(`${cfg.url}/rest/v1/${tablePath}`, {
    ...options,
    headers,
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Supabase ${options.method || 'GET'} ${tablePath} -> ${res.status}: ${body}`);
  }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

function rowToSettings(row) {
  if (!row) return { ...DEFAULT_SETTINGS };
  return {
    isOpen: row.is_open !== undefined ? Boolean(row.is_open) : Boolean(row.isOpen ?? true),
    openTime: String(row.open_time ?? row.openTime ?? '12:00 PM'),
    closeTime: String(row.close_time ?? row.closeTime ?? '02:00 AM'),
    customerNote: String(row.customer_note ?? row.customerNote ?? ''),
    deliveryFee: Number(row.delivery_fee ?? row.deliveryFee ?? 25),
    baselineResetAt: row.baseline_reset_at ?? row.baselineResetAt ?? null,
    adminPinHash: row.admin_pin_hash ?? row.adminPinHash ?? null,
    updatedAt: row.updated_at ?? row.updatedAt ?? new Date().toISOString(),
  };
}

function settingsToRow(s) {
  return {
    id: 'default',
    is_open: Boolean(s.isOpen),
    open_time: String(s.openTime || '12:00 PM'),
    close_time: String(s.closeTime || '02:00 AM'),
    customer_note: String(s.customerNote || ''),
    delivery_fee: Number(s.deliveryFee || 0),
    baseline_reset_at: s.baselineResetAt || null,
    admin_pin_hash: s.adminPinHash || null,
    updated_at: s.updatedAt || new Date().toISOString(),
  };
}

function rowToOrder(row) {
  return {
    orderCode: String(row.order_code ?? row.orderCode),
    customerName: String(row.customer_name ?? row.customerName ?? ''),
    customerPhone: String(row.customer_phone ?? row.customerPhone ?? ''),
    deliveryAddress: String(row.delivery_address ?? row.deliveryAddress ?? ''),
    deliveryNotes: String(row.delivery_notes ?? row.deliveryNotes ?? ''),
    paymentMethod: String(row.payment_method ?? row.paymentMethod ?? 'cod'),
    senderWalletPhone: String(row.sender_wallet_phone ?? row.senderWalletPhone ?? ''),
    receiptImage: row.receipt_image ?? row.receiptImage ?? null,
    items: Array.isArray(row.items) ? row.items : [],
    subtotal: Number(row.subtotal ?? 0),
    deliveryFee: Number(row.delivery_fee ?? row.deliveryFee ?? 0),
    grandTotal: Number(row.grand_total ?? row.grandTotal ?? 0),
    status: String(row.status ?? 'pending'),
    isPaid: Boolean(row.is_paid ?? row.isPaid ?? false),
    rejectionReason: String(row.rejection_reason ?? row.rejectionReason ?? ''),
    isArchived: Boolean(row.is_archived ?? row.isArchived ?? false),
    isDeletedFromArchive: Boolean(row.is_deleted_from_archive ?? row.isDeletedFromArchive ?? false),
    createdAt: row.created_at ?? row.createdAt ?? new Date().toISOString(),
    completedAt: row.completed_at ?? row.completedAt ?? null,
    updatedAt: row.updated_at ?? row.updatedAt ?? new Date().toISOString(),
  };
}

function orderToRow(o) {
  return {
    order_code: o.orderCode,
    customer_name: o.customerName,
    customer_phone: o.customerPhone,
    delivery_address: o.deliveryAddress,
    delivery_notes: o.deliveryNotes || '',
    payment_method: o.paymentMethod,
    sender_wallet_phone: o.senderWalletPhone || '',
    receipt_image: o.receiptImage || null,
    items: o.items || [],
    subtotal: Number(o.subtotal || 0),
    delivery_fee: Number(o.deliveryFee || 0),
    grand_total: Number(o.grandTotal || 0),
    status: o.status,
    is_paid: Boolean(o.isPaid),
    rejection_reason: o.rejectionReason || '',
    is_archived: Boolean(o.isArchived),
    is_deleted_from_archive: Boolean(o.isDeletedFromArchive),
    created_at: o.createdAt,
    completed_at: o.completedAt || null,
    updated_at: o.updatedAt || new Date().toISOString(),
  };
}

function recomputeNextOrderNum(orders) {
  let maxNum = 1000;
  for (const o of orders) {
    const m = /^ORD-(\d+)$/i.exec(o.orderCode || '');
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }
  return maxNum + 1;
}

async function saveLocalSnapshot() {
  writeQueue = writeQueue.then(async () => {
    await fs.mkdir(DATA_DIR, { recursive: true });
    const tmp = `${DB_FILE}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(state, null, 2), 'utf8');
    await fs.rename(tmp, DB_FILE);
  });
  return writeQueue;
}

export async function initDb() {
  // Load local file first if present
  try {
    const raw = await fs.readFile(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      state.settings = rowToSettings(parsed.settings);
      state.orders = Array.isArray(parsed.orders) ? parsed.orders.map(rowToOrder) : [];
      state.nextOrderNum = recomputeNextOrderNum(state.orders);
    }
  } catch {
    await saveLocalSnapshot();
  }

  // Sync with Supabase on startup if configured
  const cfg = getSupabaseConfig();
  if (cfg) {
    try {
      const [settingsRows, orderRows] = await Promise.all([
        supabaseFetch(cfg, 'store_settings?id=eq.default&select=*'),
        supabaseFetch(cfg, 'orders?select=*&order=created_at.desc'),
      ]);

      if (Array.isArray(settingsRows) && settingsRows.length > 0) {
        state.settings = rowToSettings(settingsRows[0]);
      } else {
        await supabaseFetch(cfg, 'store_settings', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
          body: JSON.stringify(settingsToRow(state.settings)),
        });
      }

      if (Array.isArray(orderRows)) {
        state.orders = orderRows.map(rowToOrder);
        state.nextOrderNum = recomputeNextOrderNum(state.orders);
      }

      await saveLocalSnapshot();
      console.log('[db] Synchronized with Supabase.');
    } catch (err) {
      console.warn('[db] Supabase startup sync unavailable, using local store:', err.message);
    }
  }
}

export function isSupabaseConfigured() {
  return Boolean(getSupabaseConfig());
}

export function getSettings() {
  return { ...state.settings };
}

export function getPublicSettings() {
  const s = state.settings;
  return {
    isOpen: s.isOpen,
    openTime: s.openTime,
    closeTime: s.closeTime,
    customerNote: s.customerNote,
    deliveryFee: s.deliveryFee,
    customerServicePhone: process.env.CUSTOMER_SERVICE_PHONE || '0123456789',
    transferNumber: process.env.TRANSFER_NUMBER || process.env.CUSTOMER_SERVICE_PHONE || '0123456789',
    updatedAt: s.updatedAt,
  };
}

export async function updateSettings(partial) {
  state.settings = {
    ...state.settings,
    ...partial,
    updatedAt: new Date().toISOString(),
  };

  await saveLocalSnapshot();

  const cfg = getSupabaseConfig();
  if (cfg) {
    try {
      await supabaseFetch(cfg, 'store_settings?on_conflict=id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(settingsToRow(state.settings)),
      });
    } catch (err) {
      console.error('[db] Failed to sync settings to Supabase:', err.message);
    }
  }
  return getSettings();
}

export function getVisibleOrders() {
  return state.orders
    .filter((o) => !o.isDeletedFromArchive)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

export function stripOrderSecrets(order) {
  return {
    orderCode: order.orderCode,
    customerName: order.customerName,
    customerPhone: order.customerPhone,
    deliveryAddress: order.deliveryAddress,
    deliveryNotes: order.deliveryNotes,
    paymentMethod: order.paymentMethod,
    senderWalletPhone: order.senderWalletPhone,
    items: (order.items || []).map((item) => ({
      productId: item.productId,
      slug: item.slug,
      name: item.name,
      category: item.category,
      image: item.image,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      lineTotal: item.lineTotal,
    })),
    subtotal: order.subtotal,
    deliveryFee: order.deliveryFee,
    grandTotal: order.grandTotal,
    status: order.status,
    isPaid: order.isPaid,
    rejectionReason: order.rejectionReason,
    isArchived: order.isArchived,
    createdAt: order.createdAt,
    completedAt: order.completedAt,
    updatedAt: order.updatedAt,
  };
}

export async function createOrder(orderPayload) {
  const orderCode = `ORD-${state.nextOrderNum}`;
  state.nextOrderNum += 1;
  const now = new Date().toISOString();

  const order = {
    ...orderPayload,
    orderCode,
    status: 'pending',
    isPaid: false,
    rejectionReason: '',
    isArchived: false,
    isDeletedFromArchive: false,
    createdAt: now,
    completedAt: null,
    updatedAt: now,
  };

  state.orders.unshift(order);
  await saveLocalSnapshot();

  const cfg = getSupabaseConfig();
  if (cfg) {
    try {
      await supabaseFetch(cfg, 'orders', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify(orderToRow(order)),
      });
    } catch (err) {
      console.error('[db] Failed to persist new order to Supabase:', err.message);
    }
  }

  return order;
}

export async function updateOrder(orderCode, updater) {
  const idx = state.orders.findIndex((o) => o.orderCode === orderCode && !o.isDeletedFromArchive);
  if (idx === -1) return null;

  const updated = {
    ...state.orders[idx],
    ...updater(state.orders[idx]),
    updatedAt: new Date().toISOString(),
  };
  state.orders[idx] = updated;
  await saveLocalSnapshot();

  const cfg = getSupabaseConfig();
  if (cfg) {
    try {
      await supabaseFetch(cfg, `orders?order_code=eq.${encodeURIComponent(orderCode)}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify(orderToRow(updated)),
      });
    } catch (err) {
      console.error('[db] Failed to update order in Supabase:', err.message);
    }
  }

  return updated;
}

export async function bulkSoftDeleteArchived(orderCodes, deleteAll = false) {
  const now = new Date().toISOString();
  const targetCodes = new Set(orderCodes || []);
  const affected = [];

  for (let i = 0; i < state.orders.length; i += 1) {
    const o = state.orders[i];
    if (o.isDeletedFromArchive || !o.isArchived) continue;
    if (deleteAll || targetCodes.has(o.orderCode)) {
      state.orders[i] = {
        ...o,
        isDeletedFromArchive: true,
        updatedAt: now,
      };
      affected.push(o.orderCode);
    }
  }

  if (affected.length === 0) return 0;
  await saveLocalSnapshot();

  const cfg = getSupabaseConfig();
  if (cfg) {
    try {
      const inList = affected.map((c) => `"${c.replace(/"/g, '')}"`).join(',');
      await supabaseFetch(cfg, `orders?order_code=in.(${encodeURIComponent(inList)})`, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ is_deleted_from_archive: true, updated_at: now }),
      });
    } catch (err) {
      console.error('[db] Failed to bulk-delete orders in Supabase:', err.message);
    }
  }

  return affected.length;
}
