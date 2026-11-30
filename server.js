import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getPublicCatalog,
  getAdminCatalog,
  getInternalProductMap,
} from './server/sheets.js';
import {
  initDb,
  getSettings,
  getPublicSettings,
  updateSettings,
  getVisibleOrders,
  stripOrderSecrets,
  createOrder,
  updateOrder,
  bulkSoftDeleteArchived,
  isSupabaseConfigured,
} from './server/db.js';
import {
  getAuthConfigStatus,
  setupInitialPin,
  verifyChefPin,
  createSessionToken,
  verifySessionToken,
  extractRequestToken,
  setSessionCookie,
  clearSessionCookie,
  requireChefAuth,
} from './server/auth.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');

const PORT = Number(process.env.PORT || 3000);
const ALLOWED_ELECTRONIC_METHODS = new Set([
  'vodafone_cash',
  'instapay',
  'etisalat_cash',
  'orange_cash',
]);
const ALLOWED_PAYMENT_METHODS = new Set([...ALLOWED_ELECTRONIC_METHODS, 'cod']);

const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '20mb' }));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});

// Static assets
app.use(express.static(PUBLIC_DIR, { index: false }));

// ---------- PUBLIC API ----------

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    supabase: isSupabaseConfigured(),
    time: new Date().toISOString(),
  });
});

app.get('/api/products', async (req, res) => {
  try {
    const fresh = req.query.fresh === '1' || req.query.fresh === 'true';
    const catalog = await getPublicCatalog({ fresh });
    res.json(catalog);
  } catch (err) {
    console.error('[api/products] Error:', err);
    res.status(502).json({
      categories: [],
      products: [],
      empty: true,
      error: 'تعذر الاتصال بجدول المنتجات حالياً.',
    });
  }
});

app.get('/api/settings', (req, res) => {
  res.json(getPublicSettings());
});

app.get('/api/orders', (req, res) => {
  const orders = getVisibleOrders().map(stripOrderSecrets);
  res.json({ orders });
});

app.post('/api/orders', async (req, res) => {
  try {
    const settings = getSettings();
    if (!settings.isOpen) {
      return res.status(403).json({
        error: 'المتجر مغلق حالياً ولا يمكن استقبال طلبات جديدة.',
        openTime: settings.openTime,
      });
    }

    const body = req.body || {};
    const customerName = String(body.customerName || '').trim();
    const customerPhone = String(body.customerPhone || '').trim();
    const deliveryAddress = String(body.deliveryAddress || '').trim();
    const deliveryNotes = String(body.deliveryNotes || '').trim();
    const paymentMethod = String(body.paymentMethod || '').trim();
    const senderWalletPhone = String(body.senderWalletPhone || '').trim();
    const receiptImage = body.receiptImage ? String(body.receiptImage).trim() : null;
    const rawItems = Array.isArray(body.items) ? body.items : [];

    if (!customerName || customerName.length < 2) {
      return res.status(400).json({ error: 'يرجى إدخال الاسم بالكامل.' });
    }
    if (!customerPhone || customerPhone.length < 8) {
      return res.status(400).json({ error: 'يرجى إدخال رقم هاتف صحيح.' });
    }
    if (!deliveryAddress || deliveryAddress.length < 5) {
      return res.status(400).json({ error: 'يرجى إدخال عنوان التوصيل بالتفصيل.' });
    }
    if (!ALLOWED_PAYMENT_METHODS.has(paymentMethod)) {
      return res.status(400).json({ error: 'طريقة الدفع المختارة غير صالحة.' });
    }
    if (rawItems.length === 0) {
      return res.status(400).json({ error: 'سلة الطلبات فارغة.' });
    }

    const isElectronic = ALLOWED_ELECTRONIC_METHODS.has(paymentMethod);
    if (isElectronic) {
      if (!senderWalletPhone || senderWalletPhone.length < 8) {
        return res.status(400).json({ error: 'يرجى إدخال رقم المحفظة أو الحساب المحول منه.' });
      }
      if (!receiptImage || !/^data:image\/[a-zA-Z0-9.+-]+;base64,/.test(receiptImage)) {
        return res.status(400).json({ error: 'يرجى إرفاق صورة إيصال التحويل.' });
      }
      // 8 MB decoded max (~11 MB base64)
      const base64Part = receiptImage.split(',')[1] || '';
      const approxBytes = Math.floor((base64Part.length * 3) / 4);
      if (approxBytes > 8 * 1024 * 1024) {
        return res.status(400).json({ error: 'حجم صورة الإيصال يتجاوز الحد الأقصى (8 ميجابايت).' });
      }
    }

    // Authoritative server-side catalog lookup for prices & profit snapshots
    const productMap = await getInternalProductMap({ fresh: false });
    const items = [];
    let subtotal = 0;

    for (const reqItem of rawItems) {
      const productId = String(reqItem?.productId || '').trim();
      const quantity = Math.floor(Number(reqItem?.quantity || 0));
      if (!productId || !Number.isFinite(quantity) || quantity < 1 || quantity > 99) {
        return res.status(400).json({ error: 'كمية أو منتج غير صالح في السلة.' });
      }
      const product = productMap.get(productId);
      if (!product) {
        return res.status(400).json({
          error: 'أحد المنتجات في سلتك لم يعد متوفراً. يرجى تحديث القائمة.',
        });
      }
      const unitPrice = Number(product.price || 0);
      const lineTotal = unitPrice * quantity;
      const unitProfitSnapshot = Number(product.profit ?? (unitPrice - Number(product.cost || 0)));

      subtotal += lineTotal;
      items.push({
        productId: product.id,
        slug: product.slug,
        name: product.name,
        category: product.category,
        image: product.primaryImage || product.images?.[0] || '',
        quantity,
        unitPrice,
        lineTotal,
        unitProfitSnapshot,
      });
    }

    const deliveryFee = Number(settings.deliveryFee || 0);
    const grandTotal = subtotal + deliveryFee;

    const order = await createOrder({
      customerName,
      customerPhone,
      deliveryAddress,
      deliveryNotes,
      paymentMethod,
      senderWalletPhone: isElectronic ? senderWalletPhone : '',
      receiptImage: isElectronic ? receiptImage : null,
      items,
      subtotal,
      deliveryFee,
      grandTotal,
    });

    return res.status(201).json({ order: stripOrderSecrets(order) });
  } catch (err) {
    console.error('[POST /api/orders] Error:', err);
    return res.status(500).json({ error: 'حدث خطأ أثناء تسجيل الطلب. حاول مرة أخرى.' });
  }
});

// ---------- CHEF AUTH API ----------

app.get('/api/chef/auth/status', (req, res) => {
  const cfgStatus = getAuthConfigStatus();
  const { token } = extractRequestToken(req);
  const authenticated = verifySessionToken(token);
  res.json({
    ...cfgStatus,
    authenticated,
  });
});

app.post('/api/chef/auth/setup', async (req, res) => {
  const result = await setupInitialPin(req.body?.pin);
  if (!result.ok) {
    return res.status(400).json({ error: result.error });
  }
  const token = createSessionToken();
  setSessionCookie(req, res, token);
  return res.json({ ok: true, token });
});

app.post('/api/chef/auth', (req, res) => {
  const cfgStatus = getAuthConfigStatus();
  if (cfgStatus.needsSetup) {
    return res.status(400).json({
      error: 'يرجى تعيين رمز الدخول أولاً.',
      needsSetup: true,
    });
  }
  const pin = req.body?.pin;
  if (!verifyChefPin(pin)) {
    return res.status(401).json({ error: 'رمز الدخول غير صحيح.' });
  }
  const token = createSessionToken();
  setSessionCookie(req, res, token);
  return res.json({ ok: true, token });
});

app.post('/api/chef/auth/logout', (req, res) => {
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

// ---------- PROTECTED CHEF API ----------

app.get('/api/chef/orders', requireChefAuth, (req, res) => {
  res.json({ orders: getVisibleOrders() });
});

app.patch('/api/chef/orders/:code/status', requireChefAuth, async (req, res) => {
  const orderCode = String(req.params.code || '').trim();
  const nextStatus = String(req.body?.status || '').trim();
  const rejectionReason = String(req.body?.rejectionReason || '').trim();

  if (!['in_progress', 'finished', 'rejected'].includes(nextStatus)) {
    return res.status(400).json({ error: 'الحالة المطلوبة غير صالحة.' });
  }
  if (nextStatus === 'rejected' && !rejectionReason) {
    return res.status(400).json({ error: 'يجب كتابة سبب رفض الطلب.' });
  }

  const existing = getVisibleOrders().find((o) => o.orderCode === orderCode);
  if (!existing) {
    return res.status(404).json({ error: 'الطلب غير موجود.' });
  }

  const allowedTransitions = {
    pending: new Set(['in_progress', 'rejected']),
    in_progress: new Set(['finished', 'rejected']),
    finished: new Set([]),
    rejected: new Set([]),
  };

  if (!allowedTransitions[existing.status]?.has(nextStatus)) {
    return res.status(400).json({ error: 'لا يمكن تغيير حالة الطلب بهذا الشكل.' });
  }

  const updated = await updateOrder(orderCode, () => ({
    status: nextStatus,
    isPaid: nextStatus === 'finished' ? true : existing.isPaid,
    completedAt: nextStatus === 'finished' ? new Date().toISOString() : existing.completedAt,
    rejectionReason: nextStatus === 'rejected' ? rejectionReason : existing.rejectionReason,
  }));

  res.json({ order: updated });
});

app.patch('/api/chef/orders/:code/archive', requireChefAuth, async (req, res) => {
  const orderCode = String(req.params.code || '').trim();
  const existing = getVisibleOrders().find((o) => o.orderCode === orderCode);
  if (!existing) {
    return res.status(404).json({ error: 'الطلب غير موجود.' });
  }
  if (!['finished', 'rejected'].includes(existing.status)) {
    return res.status(400).json({ error: 'يمكن أرشفة الطلبات المكتملة أو المرفوضة فقط.' });
  }

  const updated = await updateOrder(orderCode, () => ({
    isArchived: true,
  }));

  res.json({ order: updated });
});

app.delete('/api/chef/orders/:code', requireChefAuth, async (req, res) => {
  const orderCode = String(req.params.code || '').trim();
  const deletedCount = await bulkSoftDeleteArchived([orderCode], false);
  if (deletedCount === 0) {
    return res.status(404).json({ error: 'الطلب غير موجود في الأرشيف.' });
  }
  res.json({ ok: true, deletedCount });
});

app.post('/api/chef/orders/bulk-delete', requireChefAuth, async (req, res) => {
  const deleteAll = Boolean(req.body?.all);
  const orderCodes = Array.isArray(req.body?.orderCodes) ? req.body.orderCodes : [];
  const deletedCount = await bulkSoftDeleteArchived(orderCodes, deleteAll);
  res.json({ ok: true, deletedCount });
});

app.get('/api/chef/analytics', requireChefAuth, (req, res) => {
  const period = String(req.query.period || 'today').trim();
  const settings = getSettings();
  const now = new Date();
  let startMs = 0;

  if (period === 'today') {
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    startMs = startOfToday.getTime();
  } else if (period === '7d') {
    startMs = now.getTime() - 7 * 24 * 60 * 60 * 1000;
  } else if (period === '30d') {
    startMs = now.getTime() - 30 * 24 * 60 * 60 * 1000;
  }

  const resetMs = settings.baselineResetAt ? new Date(settings.baselineResetAt).getTime() : 0;
  const effectiveStartMs = Math.max(startMs, resetMs);

  const finishedOrders = getVisibleOrders().filter((o) => {
    if (o.status !== 'finished') return false;
    const t = new Date(o.completedAt || o.createdAt).getTime();
    return t >= effectiveStartMs;
  });

  let totalRevenue = 0;
  let totalNetProfit = 0;
  let totalItemsSold = 0;
  const soldProductsLog = [];

  for (const order of finishedOrders) {
    totalRevenue += Number(order.grandTotal || 0);
    for (const item of order.items || []) {
      const qty = Number(item.quantity || 0);
      const unitProfit = Number(item.unitProfitSnapshot || 0);
      const itemTotalProfit = unitProfit * qty;
      totalItemsSold += qty;
      totalNetProfit += itemTotalProfit;

      soldProductsLog.push({
        productName: item.name,
        category: item.category,
        quantity: qty,
        unitPrice: Number(item.unitPrice || 0),
        lineTotal: Number(item.lineTotal || 0),
        unitProfit,
        totalProfit: itemTotalProfit,
        orderCode: order.orderCode,
        soldAt: order.completedAt || order.createdAt,
      });
    }
  }

  const profitMarginPct = totalRevenue > 0 ? (totalNetProfit / totalRevenue) * 100 : 0;

  res.json({
    period,
    baselineResetAt: settings.baselineResetAt,
    kpis: {
      totalRevenue,
      totalNetProfit,
      profitMarginPct,
      completedOrdersCount: finishedOrders.length,
      totalItemsSold,
    },
    completedOrders: finishedOrders,
    soldProductsLog,
  });
});

app.post('/api/chef/sales-profits/reset', requireChefAuth, async (req, res) => {
  const now = new Date().toISOString();
  await updateSettings({ baselineResetAt: now });
  res.json({ ok: true, baselineResetAt: now });
});

app.get('/api/chef/settings', requireChefAuth, (req, res) => {
  res.json(getPublicSettings());
});

app.put('/api/chef/settings', requireChefAuth, async (req, res) => {
  const body = req.body || {};
  const updates = {};

  if (typeof body.isOpen === 'boolean') updates.isOpen = body.isOpen;
  if (body.openTime !== undefined) updates.openTime = String(body.openTime || '12:00 PM').trim();
  if (body.closeTime !== undefined) updates.closeTime = String(body.closeTime || '02:00 AM').trim();
  if (body.customerNote !== undefined) updates.customerNote = String(body.customerNote || '').trim();
  if (body.deliveryFee !== undefined) {
    const fee = Number(body.deliveryFee);
    if (!Number.isFinite(fee) || fee < 0 || fee > 10000) {
      return res.status(400).json({ error: 'رسوم التوصيل غير صالحة.' });
    }
    updates.deliveryFee = fee;
  }

  await updateSettings(updates);
  res.json(getPublicSettings());
});

app.get('/api/chef/catalog', requireChefAuth, async (req, res) => {
  try {
    const fresh = req.query.fresh === '1' || req.query.fresh === 'true';
    const catalog = await getAdminCatalog({ fresh });
    res.json(catalog);
  } catch (err) {
    console.error('[api/chef/catalog] Error:', err);
    res.status(502).json({ categories: [], products: [], empty: true, error: 'تعذر مزامنة الجدول.' });
  }
});

// ---------- PAGE ROUTES ----------

app.get('/chef', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'chef.html'));
});

app.get('/', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// Shareable product URL fallback (e.g. /Z-020 or /tokyo-1)
app.get('/:slug', (req, res, next) => {
  if (req.params.slug.includes('.')) return next();
  return res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

async function start() {
  await initDb();
  // Warm up Google Sheets catalog cache without blocking boot if offline
  getPublicCatalog({ fresh: true }).catch((err) => {
    console.warn('[sheets] Initial catalog warm-up warning:', err.message);
  });

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`TOKYO server running on http://0.0.0.0:${PORT}`);
  });
}

start();
