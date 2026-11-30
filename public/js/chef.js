const BRAND_ICON = 'https://res.cloudinary.com/h74mxqsb/image/upload/v1796029915/TKYO-ICN_mnliiv.png';
const TOKEN_STORAGE_KEY = 'tokyo_chef_token_v1';
const SOUND_MUTE_KEY = 'tokyo_chef_muted_v1';
const bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('tokyo_orders_channel') : null;

const PAYMENT_LABELS = {
  vodafone_cash: 'فودافون كاش',
  instapay: 'إنستاباي (InstaPay)',
  etisalat_cash: 'اتصالات كاش',
  orange_cash: 'أورنج كاش',
  cod: 'الدفع عند الاستلام',
};

const STATUS_LABELS = {
  pending: 'قيد الانتظار',
  in_progress: 'جاري التحضير',
  finished: 'مكتمل',
  rejected: 'مرفوض',
};

const state = {
  token: localStorage.getItem(TOKEN_STORAGE_KEY) || '',
  needsSetup: false,
  authenticated: false,
  activeTab: 'active',
  activeStatusFilter: 'all',
  orders: [],
  knownOrderCodes: new Set(),
  initialOrdersLoaded: false,
  selectedArchiveCodes: new Set(),
  analyticsPeriod: 'today',
  analyticsSubTab: 'orders', // 'orders' | 'products'
  analyticsData: null,
  settings: {
    isOpen: true,
    openTime: '12:00 PM',
    closeTime: '02:00 AM',
    customerNote: '',
    deliveryFee: 25,
    customerServicePhone: '0123456789',
  },
  settingsDirty: false,
  catalog: [],
  muted: localStorage.getItem(SOUND_MUTE_KEY) === '1',
  audioCtx: null,
  pollingTimer: null,
};

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDateTime(iso) {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString('ar-EG', {
      dateStyle: 'short',
      timeStyle: 'short',
    });
  } catch {
    return iso;
  }
}

function showToast(msg) {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const el = document.createElement('div');
  el.className = 'toast-item';
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

// ---------- WEB AUDIO API NOTIFICATION CHIME ----------
function unlockAudio() {
  if (!state.audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) state.audioCtx = new Ctx();
  }
  if (state.audioCtx && state.audioCtx.state === 'suspended') {
    state.audioCtx.resume().catch(() => {});
  }
}

function playTwoToneChime(forceTest = false) {
  if (state.muted && !forceTest) return;
  unlockAudio();
  if (!state.audioCtx) return;

  const ctx = state.audioCtx;
  const now = ctx.currentTime;

  const playTone = (freq, startOffset, duration) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now + startOffset);
    gain.gain.setValueAtTime(0.001, now + startOffset);
    gain.gain.exponentialRampToValueAtTime(0.22, now + startOffset + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + startOffset);
    osc.stop(now + startOffset + duration + 0.02);
  };

  playTone(880, 0, 0.16);
  playTone(1174.66, 0.14, 0.28);
}

function updateSoundControls() {
  const toggleBtn = document.getElementById('chef-sound-toggle');
  const testBtn = document.getElementById('chef-test-chime');
  toggleBtn.textContent = state.muted ? '🔇 الصوت مكتوم' : '🔔 الصوت مفعّل';
  toggleBtn.classList.remove('hidden');
  testBtn.classList.remove('hidden');
}

// ---------- AUTHENTICATED FETCH ----------
async function chefFetch(url, options = {}) {
  const headers = {
    'X-Requested-With': 'XMLHttpRequest',
    ...(options.headers || {}),
  };
  if (state.token) {
    headers.Authorization = `Bearer ${state.token}`;
  }
  const res = await fetch(url, {
    ...options,
    headers,
    credentials: 'include',
  });
  if (res.status === 401) {
    handleLogoutUI();
  }
  return res;
}

// ---------- AUTH FLOW ----------
async function checkAuthStatus() {
  try {
    const res = await chefFetch('/api/chef/auth/status');
    const data = await res.json();
    state.needsSetup = Boolean(data.needsSetup);
    state.authenticated = Boolean(data.authenticated);

    if (state.authenticated) {
      showDashboard();
    } else {
      showLoginCard();
    }
  } catch {
    showLoginCard();
  }
}

function showLoginCard() {
  document.getElementById('chef-login-section').classList.remove('hidden');
  document.getElementById('chef-dashboard-section').classList.add('hidden');
  document.getElementById('chef-logout-btn').classList.add('hidden');
  document.getElementById('chef-sound-toggle').classList.add('hidden');
  document.getElementById('chef-test-chime').classList.add('hidden');

  const title = document.getElementById('login-card-title');
  const sub = document.getElementById('login-card-subtitle');
  const submit = document.getElementById('chef-login-submit');

  if (state.needsSetup) {
    title.textContent = 'تعيين رمز دخول الشيف (لأول مرة)';
    sub.textContent = 'اختر رمز PIN من 4 أرقام/حروف فأكثر لتأمين لوحة التحكم';
    submit.textContent = 'حفظ رمز الدخول والمتابعة';
  } else {
    title.textContent = 'دخول لوحة الشيف';
    sub.textContent = 'أدخل رمز الدخول السري لإدارة الطلبات';
    submit.textContent = 'دخول إلى اللوحة';
  }
}

function handleLogoutUI() {
  state.authenticated = false;
  state.token = '';
  localStorage.removeItem(TOKEN_STORAGE_KEY);
  if (state.pollingTimer) {
    clearInterval(state.pollingTimer);
    state.pollingTimer = null;
  }
  checkAuthStatus();
}

function showDashboard() {
  document.getElementById('chef-login-section').classList.add('hidden');
  document.getElementById('chef-dashboard-section').classList.remove('hidden');
  document.getElementById('chef-logout-btn').classList.remove('hidden');
  updateSoundControls();

  loadAllChefData();
  if (state.pollingTimer) clearInterval(state.pollingTimer);
  state.pollingTimer = setInterval(() => {
    fetchOrders();
    if (!state.settingsDirty) {
      fetchSettings();
    }
  }, 4000);
}

async function loadAllChefData() {
  await Promise.all([fetchOrders(), fetchSettings(), fetchCatalog(false), fetchAnalytics()]);
}

// ---------- DATA FETCHING ----------
async function fetchOrders() {
  try {
    const res = await chefFetch('/api/chef/orders');
    if (!res.ok) return;
    const data = await res.json();
    const orders = Array.isArray(data.orders) ? data.orders : [];

    if (state.initialOrdersLoaded) {
      const newlyArrived = orders.filter(
        (o) => !state.knownOrderCodes.has(o.orderCode) && !o.isArchived
      );
      if (newlyArrived.length > 0) {
        playTwoToneChime();
        showToast(`طلب جديد وصل: ${newlyArrived[0].orderCode}`);
      }
    }

    state.knownOrderCodes = new Set(orders.map((o) => o.orderCode));
    state.initialOrdersLoaded = true;
    state.orders = orders;

    renderActiveOrdersTab();
    renderArchivedOrdersTab();
  } catch {
    // Ignore transient polling errors
  }
}

async function fetchSettings() {
  if (state.settingsDirty) return;
  try {
    const res = await chefFetch('/api/chef/settings');
    if (!res.ok) return;
    state.settings = await res.json();
    renderSettingsTab();
  } catch {
    // Ignore
  }
}

async function fetchCatalog(fresh = false) {
  try {
    const res = await chefFetch(`/api/chef/catalog${fresh ? '?fresh=1' : ''}`);
    if (!res.ok) return;
    const data = await res.json();
    state.catalog = Array.isArray(data.products) ? data.products : [];
    renderSettingsTab();
  } catch {
    // Ignore
  }
}

async function fetchAnalytics() {
  try {
    const res = await chefFetch(`/api/chef/analytics?period=${encodeURIComponent(state.analyticsPeriod)}`);
    if (!res.ok) return;
    state.analyticsData = await res.json();
    renderAnalyticsTab();
  } catch {
    // Ignore
  }
}

// ---------- MODALS & THERMAL PRINT ----------
function openChefModal(title, htmlContent) {
  document.getElementById('chef-modal-title').textContent = title;
  document.getElementById('chef-modal-body').innerHTML = htmlContent;
  document.getElementById('chef-modal').classList.remove('hidden');
}

function closeChefModal() {
  document.getElementById('chef-modal').classList.add('hidden');
}

function openReceiptModal(order) {
  const methodLabel = PAYMENT_LABELS[order.paymentMethod] || order.paymentMethod;
  openChefModal(
    `فحص إيصال الدفع — ${order.orderCode}`,
    `
      <div style="background:#f4faf4;border:1.5px solid #009a00;border-radius:12px;padding:12px 14px;margin-bottom:14px">
        <div><strong>طريقة الدفع:</strong> ${escapeHtml(methodLabel)}</div>
        <div><strong>رقم المحفظة المحوّل منها:</strong> <span style="direction:ltr;display:inline-block">${escapeHtml(order.senderWalletPhone || '-')}</span></div>
        <div><strong>المبلغ المتوقع:</strong> <strong style="color:#009a00;font-size:1.1rem">${order.grandTotal} LE</strong></div>
      </div>
      ${
        order.receiptImage
          ? `<div style="max-height:55vh;overflow-y:auto;border:1px solid #ddd;border-radius:12px;padding:8px;background:#fafafa;text-align:center;margin-bottom:14px">
              <img src="${order.receiptImage}" alt="إيصال ${escapeHtml(order.orderCode)}" style="max-width:100%;margin:0 auto;border-radius:8px" />
            </div>
            <a href="${order.receiptImage}" download="receipt-${escapeHtml(order.orderCode)}.png" class="btn-buy-now" style="display:inline-block;text-align:center">تحميل صورة الإيصال</a>`
          : `<div class="rejection-alert">لم يتم إرفاق صورة إيصال لهذا الطلب.</div>`
      }
    `
  );
}

function openRejectModal(orderCode) {
  openChefModal(
    `رفض الطلب ${orderCode}`,
    `
      <form id="reject-order-form">
        <div class="form-field">
          <label for="reject-reason-input">سبب الرفض (يظهر للعميل مباشرة) *</label>
          <textarea id="reject-reason-input" class="form-textarea" rows="3" required placeholder="مثال: الإيصال غير واضح أو المبلغ غير مطابق"></textarea>
        </div>
        <div style="display:flex;gap:10px;justify-content:flex-end">
          <button type="button" id="cancel-reject-btn" class="btn-outline">إلغاء</button>
          <button type="submit" class="btn-danger">تأكيد الرفض</button>
        </div>
      </form>
    `
  );

  document.getElementById('cancel-reject-btn').addEventListener('click', closeChefModal);
  document.getElementById('reject-order-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const reason = document.getElementById('reject-reason-input').value.trim();
    if (!reason) return;
    await updateOrderStatus(orderCode, 'rejected', reason);
    closeChefModal();
  });
}

function printThermalReceipt(order) {
  const container = document.getElementById('printable-receipt-container');
  const supportPhone = state.settings.customerServicePhone || '0123456789';
  const methodLabel = PAYMENT_LABELS[order.paymentMethod] || order.paymentMethod;

  container.innerHTML = `
    <div class="receipt-center">
      <div style="font-size:18px;font-weight:900">TOKYO</div>
      <div style="font-weight:700">Crepes &amp; Shawarma</div>
      <div style="font-size:12px;font-weight:800;margin-top:4px">${escapeHtml(order.orderCode)}</div>
      <div style="font-size:10px">${escapeHtml(formatDateTime(order.createdAt))}</div>
    </div>
    <div class="receipt-divider"></div>
    <div><strong>العميل:</strong> ${escapeHtml(order.customerName)}</div>
    <div><strong>الهاتف:</strong> ${escapeHtml(order.customerPhone)}</div>
    <div><strong>العنوان:</strong> ${escapeHtml(order.deliveryAddress)}</div>
    ${order.deliveryNotes ? `<div><strong>ملاحظات:</strong> ${escapeHtml(order.deliveryNotes)}</div>` : ''}
    <div><strong>الدفع:</strong> ${escapeHtml(methodLabel)}${order.senderWalletPhone ? ` (${escapeHtml(order.senderWalletPhone)})` : ''}</div>
    <div class="receipt-divider"></div>
    <div>
      ${(order.items || [])
        .map(
          (it) => `
        <div class="receipt-row">
          <span>${escapeHtml(it.name)} × ${it.quantity}</span>
          <span>${it.lineTotal} LE</span>
        </div>`
        )
        .join('')}
    </div>
    <div class="receipt-divider"></div>
    <div class="receipt-row"><span>المجموع الفرعي:</span><span>${order.subtotal} LE</span></div>
    <div class="receipt-row"><span>التوصيل:</span><span>${order.deliveryFee} LE</span></div>
    <div class="receipt-row" style="font-size:13px;font-weight:900"><span>الإجمالي:</span><span>${order.grandTotal} LE</span></div>
    <div class="receipt-divider"></div>
    <div class="receipt-center" style="font-size:10px">
      خدمة العملاء: ${escapeHtml(supportPhone)}<br />
      شكراً لطلبك من TOKYO
    </div>
  `;

  window.print();
}

// ---------- ORDER ACTIONS ----------
async function updateOrderStatus(orderCode, status, rejectionReason = '') {
  try {
    const res = await chefFetch(`/api/chef/orders/${encodeURIComponent(orderCode)}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status, rejectionReason }),
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || 'تعذر تحديث الحالة');
      return;
    }
    showToast(`تم تحديث الطلب ${orderCode}`);
    if (bc) bc.postMessage({ type: 'order_updated', orderCode });
    await Promise.all([fetchOrders(), fetchAnalytics()]);
  } catch {
    showToast('حدث خطأ في الاتصال');
  }
}

async function archiveOrder(orderCode) {
  try {
    const res = await chefFetch(`/api/chef/orders/${encodeURIComponent(orderCode)}/archive`, {
      method: 'PATCH',
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      showToast(data.error || 'تعذر أرشفة الطلب');
      return;
    }
    showToast(`تمت أرشفة ${orderCode}`);
    if (bc) bc.postMessage({ type: 'order_archived', orderCode });
    await fetchOrders();
  } catch {
    showToast('حدث خطأ في الاتصال');
  }
}

function confirmPermanentDelete({ title, message, onConfirm }) {
  openChefModal(
    title,
    `
      <p style="font-weight:700;margin-top:0">${escapeHtml(message)}</p>
      <div style="display:flex;gap:10px;justify-content:flex-end">
        <button id="confirm-del-cancel" type="button" class="btn-outline">إلغاء</button>
        <button id="confirm-del-ok" type="button" class="btn-danger">نعم، حذف نهائي</button>
      </div>
    `
  );
  document.getElementById('confirm-del-cancel').addEventListener('click', closeChefModal);
  document.getElementById('confirm-del-ok').addEventListener('click', async () => {
    closeChefModal();
    await onConfirm();
  });
}

// ---------- TAB 1: ACTIVE ORDERS ----------
function renderActiveOrdersTab() {
  const root = document.getElementById('tab-active');
  if (!root) return;

  const activeOrders = state.orders.filter((o) => !o.isArchived);
  const counts = {
    all: activeOrders.length,
    pending: activeOrders.filter((o) => o.status === 'pending').length,
    in_progress: activeOrders.filter((o) => o.status === 'in_progress').length,
    finished: activeOrders.filter((o) => o.status === 'finished').length,
    rejected: activeOrders.filter((o) => o.status === 'rejected').length,
  };

  const filtered =
    state.activeStatusFilter === 'all'
      ? activeOrders
      : activeOrders.filter((o) => o.status === state.activeStatusFilter);

  const filterDefs = [
    { key: 'all', label: 'الكل' },
    { key: 'pending', label: 'قيد الانتظار' },
    { key: 'in_progress', label: 'جاري التحضير' },
    { key: 'finished', label: 'مكتمل' },
    { key: 'rejected', label: 'مرفوض' },
  ];

  root.innerHTML = `
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:18px;background:#009a00;padding:10px 14px;border-radius:12px">
      ${filterDefs
        .map(
          (f) => `
        <button
          type="button"
          class="cat-pill-btn${state.activeStatusFilter === f.key ? ' active' : ''}"
          data-status-filter="${f.key}"
        >
          ${f.label} (${counts[f.key]})
        </button>`
        )
        .join('')}
    </div>

    ${
      filtered.length === 0
        ? `<div class="empty-catalog-panel"><h3>لا توجد طلبات في هذا التصنيف</h3><p>ستظهر الطلبات الجديدة هنا تلقائياً مع تنبيه صوتي.</p></div>`
        : `<div class="chef-orders-grid">
            ${filtered
              .map((o) => {
                const isCod = o.paymentMethod === 'cod';
                const hasReceipt = Boolean(o.receiptImage);
                return `
                  <article class="chef-order-card" data-order-code="${escapeHtml(o.orderCode)}">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
                      <strong style="font-family:'Metropolis',sans-serif;font-size:1.15rem;color:#009a00">${escapeHtml(o.orderCode)}</strong>
                      <span class="status-badge status-${escapeHtml(o.status)}">${escapeHtml(STATUS_LABELS[o.status] || o.status)}</span>
                    </div>
                    <div style="font-size:0.8rem;color:#666;font-weight:700">${escapeHtml(formatDateTime(o.createdAt))}</div>

                    <div style="background:#f8f8f8;border-radius:10px;padding:10px 12px;font-size:0.88rem;display:grid;gap:4px">
                      <div><strong>العميل:</strong> ${escapeHtml(o.customerName)}</div>
                      <div><strong>الهاتف:</strong> <a href="tel:${escapeHtml(o.customerPhone)}" style="color:#009a00;font-weight:800;direction:ltr;display:inline-block">${escapeHtml(o.customerPhone)}</a></div>
                      <div><strong>العنوان:</strong> ${escapeHtml(o.deliveryAddress)}</div>
                      ${o.deliveryNotes ? `<div><strong>ملاحظات:</strong> ${escapeHtml(o.deliveryNotes)}</div>` : ''}
                    </div>

                    ${
                      o.status === 'rejected' && o.rejectionReason
                        ? `<div class="rejection-alert">سبب الرفض: ${escapeHtml(o.rejectionReason)}</div>`
                        : ''
                    }

                    <div style="border:1px solid #ececec;border-radius:10px;padding:10px 12px;font-size:0.88rem">
                      <div style="font-weight:800;margin-bottom:6px">الأصناف المطلوبة</div>
                      ${(o.items || [])
                        .map(
                          (it) => `
                        <div style="display:flex;justify-content:space-between;padding:3px 0;border-bottom:1px dashed #eee">
                          <span>${escapeHtml(it.name)} × ${it.quantity}</span>
                          <strong style="direction:ltr">${it.lineTotal} LE</strong>
                        </div>`
                        )
                        .join('')}
                      <div style="display:flex;justify-content:space-between;margin-top:6px;color:#555">
                        <span>التوصيل:</span><strong>${o.deliveryFee} LE</strong>
                      </div>
                      <div style="display:flex;justify-content:space-between;margin-top:4px;font-size:1.05rem;font-weight:900;color:#009a00">
                        <span>الإجمالي:</span><span>${o.grandTotal} LE</span>
                      </div>
                    </div>

                    <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;background:#f4faf4;padding:8px 10px;border-radius:10px">
                      <div style="font-size:0.84rem">
                        <strong>${escapeHtml(PAYMENT_LABELS[o.paymentMethod] || o.paymentMethod)}</strong>
                        ${o.senderWalletPhone ? `<div style="direction:ltr;font-weight:700">${escapeHtml(o.senderWalletPhone)}</div>` : ''}
                      </div>
                      ${
                        isCod
                          ? '<span class="status-badge status-pending">COD</span>'
                          : hasReceipt
                          ? `<button type="button" class="btn-add-cart inspect-receipt-btn" data-code="${escapeHtml(o.orderCode)}" style="padding:5px 10px;font-size:0.8rem">معاينة الإيصال</button>`
                          : '<span class="status-badge status-rejected">لا يوجد إيصال</span>'
                      }
                    </div>

                    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:auto;padding-top:6px">
                      ${
                        o.status === 'pending'
                          ? `<button type="button" class="btn-buy-now action-start-btn" data-code="${escapeHtml(o.orderCode)}" style="flex:1">بدء التحضير</button>
                             <button type="button" class="btn-danger action-reject-btn" data-code="${escapeHtml(o.orderCode)}">رفض</button>`
                          : ''
                      }
                      ${
                        o.status === 'in_progress'
                          ? `<button type="button" class="btn-buy-now action-finish-btn" data-code="${escapeHtml(o.orderCode)}" style="flex:1">تأكيد التسليم والانتهاء</button>
                             <button type="button" class="btn-danger action-reject-btn" data-code="${escapeHtml(o.orderCode)}">رفض</button>`
                          : ''
                      }
                      ${
                        o.status === 'finished' || o.status === 'rejected'
                          ? `<button type="button" class="btn-add-cart action-archive-btn" data-code="${escapeHtml(o.orderCode)}" style="flex:1">أرشفة الطلب</button>`
                          : ''
                      }
                      <button type="button" class="btn-outline action-print-btn" data-code="${escapeHtml(o.orderCode)}">🖨️ طباعة</button>
                    </div>
                  </article>
                `;
              })
              .join('')}
          </div>`
    }
  `;

  root.querySelectorAll('[data-status-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeStatusFilter = btn.dataset.statusFilter;
      renderActiveOrdersTab();
    });
  });

  root.querySelectorAll('.inspect-receipt-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ord = state.orders.find((o) => o.orderCode === btn.dataset.code);
      if (ord) openReceiptModal(ord);
    });
  });

  root.querySelectorAll('.action-start-btn').forEach((btn) => {
    btn.addEventListener('click', () => updateOrderStatus(btn.dataset.code, 'in_progress'));
  });

  root.querySelectorAll('.action-finish-btn').forEach((btn) => {
    btn.addEventListener('click', () => updateOrderStatus(btn.dataset.code, 'finished'));
  });

  root.querySelectorAll('.action-reject-btn').forEach((btn) => {
    btn.addEventListener('click', () => openRejectModal(btn.dataset.code));
  });

  root.querySelectorAll('.action-archive-btn').forEach((btn) => {
    btn.addEventListener('click', () => archiveOrder(btn.dataset.code));
  });

  root.querySelectorAll('.action-print-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ord = state.orders.find((o) => o.orderCode === btn.dataset.code);
      if (ord) printThermalReceipt(ord);
    });
  });
}

// ---------- TAB 2: ARCHIVED ORDERS ----------
function renderArchivedOrdersTab() {
  const root = document.getElementById('tab-archived');
  if (!root) return;

  const archived = state.orders.filter((o) => o.isArchived);
  const allSelected = archived.length > 0 && archived.every((o) => state.selectedArchiveCodes.has(o.orderCode));

  root.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:16px">
      <h2 style="margin:0;font-weight:900;color:#009a00">سجل الطلبات المؤرشفة (${archived.length})</h2>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button id="arch-delete-selected" type="button" class="btn-danger" ${state.selectedArchiveCodes.size === 0 ? 'disabled' : ''}>
          حذف المحدد (${state.selectedArchiveCodes.size})
        </button>
        <button id="arch-clear-all" type="button" class="btn-outline" ${archived.length === 0 ? 'disabled' : ''}>
          تفريغ الأرشيف بالكامل
        </button>
      </div>
    </div>

    ${
      archived.length === 0
        ? `<div class="empty-catalog-panel"><h3>الأرشيف فارغ حالياً</h3><p>الطلبات التي تتم أرشفتها ستبقى محفوظة هنا حتى تحذفها نهائياً.</p></div>`
        : `<div class="chef-table-wrap">
            <table class="chef-table">
              <thead>
                <tr>
                  <th><input id="arch-select-all" type="checkbox" ${allSelected ? 'checked' : ''} aria-label="تحديد الكل" /></th>
                  <th>الكود</th>
                  <th>العميل</th>
                  <th>الحالة</th>
                  <th>الدفع / المحفظة</th>
                  <th>الإجمالي</th>
                  <th>التاريخ</th>
                  <th>إجراءات</th>
                </tr>
              </thead>
              <tbody>
                ${archived
                  .map(
                    (o) => `
                  <tr>
                    <td>
                      <input type="checkbox" class="arch-row-check" data-code="${escapeHtml(o.orderCode)}" ${
                        state.selectedArchiveCodes.has(o.orderCode) ? 'checked' : ''
                      } />
                    </td>
                    <td><strong>${escapeHtml(o.orderCode)}</strong></td>
                    <td>${escapeHtml(o.customerName)}<br /><small style="direction:ltr">${escapeHtml(o.customerPhone)}</small></td>
                    <td><span class="status-badge status-${escapeHtml(o.status)}">${escapeHtml(STATUS_LABELS[o.status] || o.status)}</span></td>
                    <td>
                      ${escapeHtml(PAYMENT_LABELS[o.paymentMethod] || o.paymentMethod)}
                      ${o.senderWalletPhone ? `<br /><small style="direction:ltr">${escapeHtml(o.senderWalletPhone)}</small>` : ''}
                    </td>
                    <td><strong style="direction:ltr">${o.grandTotal} LE</strong></td>
                    <td><small>${escapeHtml(formatDateTime(o.createdAt))}</small></td>
                    <td>
                      <div style="display:flex;gap:6px;flex-wrap:wrap">
                        ${
                          o.receiptImage
                            ? `<button type="button" class="btn-add-cart arch-receipt-btn" data-code="${escapeHtml(o.orderCode)}" style="padding:4px 9px;font-size:0.78rem">الإيصال</button>`
                            : ''
                        }
                        <button type="button" class="btn-outline arch-print-btn" data-code="${escapeHtml(o.orderCode)}" style="padding:4px 9px;font-size:0.78rem">طباعة</button>
                        <button type="button" class="btn-danger arch-del-one-btn" data-code="${escapeHtml(o.orderCode)}" style="padding:4px 9px;font-size:0.78rem">حذف</button>
                      </div>
                    </td>
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          </div>`
    }
  `;

  document.getElementById('arch-select-all')?.addEventListener('change', (e) => {
    if (e.target.checked) {
      archived.forEach((o) => state.selectedArchiveCodes.add(o.orderCode));
    } else {
      state.selectedArchiveCodes.clear();
    }
    renderArchivedOrdersTab();
  });

  root.querySelectorAll('.arch-row-check').forEach((chk) => {
    chk.addEventListener('change', () => {
      const code = chk.dataset.code;
      if (chk.checked) state.selectedArchiveCodes.add(code);
      else state.selectedArchiveCodes.delete(code);
      renderArchivedOrdersTab();
    });
  });

  root.querySelectorAll('.arch-receipt-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ord = state.orders.find((o) => o.orderCode === btn.dataset.code);
      if (ord) openReceiptModal(ord);
    });
  });

  root.querySelectorAll('.arch-print-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ord = state.orders.find((o) => o.orderCode === btn.dataset.code);
      if (ord) printThermalReceipt(ord);
    });
  });

  root.querySelectorAll('.arch-del-one-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const code = btn.dataset.code;
      confirmPermanentDelete({
        title: `حذف نهائي للطلب ${code}`,
        message: 'سيتم حذف هذا الطلب نهائياً من الأرشيف ومن سجل العميل في طلباتي. هل أنت متأكد؟',
        onConfirm: async () => {
          const res = await chefFetch(`/api/chef/orders/${encodeURIComponent(code)}`, {
            method: 'DELETE',
          });
          if (res.ok) {
            state.selectedArchiveCodes.delete(code);
            showToast(`تم حذف ${code} نهائياً`);
            if (bc) bc.postMessage({ type: 'order_deleted', orderCode: code });
            await fetchOrders();
          }
        },
      });
    });
  });

  document.getElementById('arch-delete-selected')?.addEventListener('click', () => {
    const codes = Array.from(state.selectedArchiveCodes);
    if (codes.length === 0) return;
    confirmPermanentDelete({
      title: 'حذف الطلبات المحددة نهائياً',
      message: `هل تريد حذف ${codes.length} طلب/طلبات نهائياً من الأرشيف ومن طلبات العملاء؟`,
      onConfirm: async () => {
        const res = await chefFetch('/api/chef/orders/bulk-delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ orderCodes: codes }),
        });
        if (res.ok) {
          state.selectedArchiveCodes.clear();
          showToast('تم حذف الطلبات المحددة نهائياً');
          if (bc) bc.postMessage({ type: 'orders_deleted' });
          await fetchOrders();
        }
      },
    });
  });

  document.getElementById('arch-clear-all')?.addEventListener('click', () => {
    confirmPermanentDelete({
      title: 'تفريغ الأرشيف بالكامل',
      message: 'تحذير: سيتم حذف جميع الطلبات المؤرشفة نهائياً من الأرشيف ومن سجل طلبات العملاء.',
      onConfirm: async () => {
        const res = await chefFetch('/api/chef/orders/bulk-delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ all: true }),
        });
        if (res.ok) {
          state.selectedArchiveCodes.clear();
          showToast('تم تفريغ الأرشيف بالكامل');
          if (bc) bc.postMessage({ type: 'orders_deleted' });
          await fetchOrders();
        }
      },
    });
  });
}

// ---------- TAB 3: SALES & PROFITS ANALYTICS ----------
function renderAnalyticsTab() {
  const root = document.getElementById('tab-analytics');
  if (!root) return;

  const data = state.analyticsData || {
    kpis: {
      totalRevenue: 0,
      totalNetProfit: 0,
      profitMarginPct: 0,
      completedOrdersCount: 0,
      totalItemsSold: 0,
    },
    completedOrders: [],
    soldProductsLog: [],
    baselineResetAt: null,
  };

  const k = data.kpis;
  const totalQtySum = (data.soldProductsLog || []).reduce((s, r) => s + Number(r.quantity || 0), 0);
  const totalSalesSum = (data.soldProductsLog || []).reduce((s, r) => s + Number(r.lineTotal || 0), 0);
  const totalProfitSum = (data.soldProductsLog || []).reduce((s, r) => s + Number(r.totalProfit || 0), 0);

  root.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:18px">
      <div style="display:flex;gap:8px;flex-wrap:wrap;background:#009a00;padding:8px 12px;border-radius:10px">
        <button type="button" class="cat-pill-btn${state.analyticsPeriod === 'today' ? ' active' : ''}" data-period="today">اليوم</button>
        <button type="button" class="cat-pill-btn${state.analyticsPeriod === '7d' ? ' active' : ''}" data-period="7d">آخر 7 أيام</button>
        <button type="button" class="cat-pill-btn${state.analyticsPeriod === '30d' ? ' active' : ''}" data-period="30d">آخر 30 يوم</button>
      </div>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
        ${
          data.baselineResetAt
            ? `<small style="color:#555;font-weight:700">تاريخ بدء الحساب: ${escapeHtml(formatDateTime(data.baselineResetAt))}</small>`
            : ''
        }
        <button id="analytics-reset-btn" type="button" class="btn-danger">تصفير نقطة البداية</button>
      </div>
    </div>

    <div class="chef-kpi-grid">
      <div class="chef-kpi-card">
        <div class="chef-kpi-label">إجمالي المبيعات (الطلبات المكتملة)</div>
        <div class="chef-kpi-value" style="color:#009a00">${k.totalRevenue.toFixed(2)} LE</div>
      </div>
      <div class="chef-kpi-card">
        <div class="chef-kpi-label">صافي الربح الموحد للنشاط</div>
        <div class="chef-kpi-value">${k.totalNetProfit.toFixed(2)} LE</div>
      </div>
      <div class="chef-kpi-card">
        <div class="chef-kpi-label">هامش الربح</div>
        <div class="chef-kpi-value">${k.profitMarginPct.toFixed(1)}%</div>
      </div>
      <div class="chef-kpi-card">
        <div class="chef-kpi-label">الطلبات المكتملة</div>
        <div class="chef-kpi-value">${k.completedOrdersCount}</div>
      </div>
      <div class="chef-kpi-card">
        <div class="chef-kpi-label">إجمالي القطع المباعة</div>
        <div class="chef-kpi-value">${k.totalItemsSold}</div>
      </div>
    </div>

    <div style="display:flex;gap:8px;margin-bottom:14px">
      <button type="button" class="${state.analyticsSubTab === 'orders' ? 'btn-buy-now' : 'btn-outline'}" data-subtab="orders">
        جدول الطلبات المكتملة (${data.completedOrders.length})
      </button>
      <button type="button" class="${state.analyticsSubTab === 'products' ? 'btn-buy-now' : 'btn-outline'}" data-subtab="products">
        سجل المنتجات المباعة (${data.soldProductsLog.length})
      </button>
    </div>

    ${
      state.analyticsSubTab === 'orders'
        ? `<div class="chef-table-wrap">
            <table class="chef-table">
              <thead>
                <tr>
                  <th>الكود</th>
                  <th>العميل والهاتف</th>
                  <th>الأصناف</th>
                  <th>الدفع</th>
                  <th>الإجمالي</th>
                  <th>تاريخ الإتمام</th>
                  <th>فاتورة</th>
                </tr>
              </thead>
              <tbody>
                ${
                  data.completedOrders.length === 0
                    ? '<tr><td colspan="7" style="text-align:center;font-weight:700;color:#666">لا توجد طلبات مكتملة في هذه الفترة</td></tr>'
                    : data.completedOrders
                        .map(
                          (o) => `
                        <tr>
                          <td><strong>${escapeHtml(o.orderCode)}</strong></td>
                          <td>${escapeHtml(o.customerName)}<br /><small style="direction:ltr">${escapeHtml(o.customerPhone)}</small></td>
                          <td>${(o.items || []).map((i) => `${escapeHtml(i.name)} (×${i.quantity})`).join('، ')}</td>
                          <td>${escapeHtml(PAYMENT_LABELS[o.paymentMethod] || o.paymentMethod)}${o.senderWalletPhone ? `<br /><small style="direction:ltr">${escapeHtml(o.senderWalletPhone)}</small>` : ''}</td>
                          <td><strong style="color:#009a00">${o.grandTotal} LE</strong></td>
                          <td><small>${escapeHtml(formatDateTime(o.completedAt || o.createdAt))}</small></td>
                          <td><button type="button" class="btn-outline analytics-print-btn" data-code="${escapeHtml(o.orderCode)}" style="padding:4px 10px;font-size:0.78rem">طباعة</button></td>
                        </tr>
                      `
                        )
                        .join('')
                }
              </tbody>
            </table>
          </div>`
        : `<div class="chef-table-wrap">
            <table class="chef-table">
              <thead>
                <tr>
                  <th>المنتج</th>
                  <th>الصنف</th>
                  <th>الكمية</th>
                  <th>سعر الوحدة</th>
                  <th>إجمالي السطر</th>
                  <th>ربح الوحدة / الإجمالي</th>
                  <th>كود الطلب</th>
                  <th>وقت البيع</th>
                </tr>
              </thead>
              <tbody>
                ${
                  data.soldProductsLog.length === 0
                    ? '<tr><td colspan="8" style="text-align:center;font-weight:700;color:#666">لا توجد مبيعات مسجلة في هذه الفترة</td></tr>'
                    : data.soldProductsLog
                        .map(
                          (r) => `
                        <tr>
                          <td><strong>${escapeHtml(r.productName)}</strong></td>
                          <td>${escapeHtml(r.category)}</td>
                          <td>${r.quantity}</td>
                          <td>${r.unitPrice} LE</td>
                          <td><strong>${r.lineTotal} LE</strong></td>
                          <td>${r.unitProfit} LE / <strong style="color:#009a00">${r.totalProfit} LE</strong></td>
                          <td>${escapeHtml(r.orderCode)}</td>
                          <td><small>${escapeHtml(formatDateTime(r.soldAt))}</small></td>
                        </tr>
                      `
                        )
                        .join('')
                }
              </tbody>
              <tfoot>
                <tr>
                  <td colspan="2">الإجمالي الكلي</td>
                  <td>${totalQtySum}</td>
                  <td>-</td>
                  <td>${totalSalesSum.toFixed(2)} LE</td>
                  <td>${totalProfitSum.toFixed(2)} LE</td>
                  <td colspan="2"></td>
                </tr>
              </tfoot>
            </table>
          </div>`
    }
  `;

  root.querySelectorAll('[data-period]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.analyticsPeriod = btn.dataset.period;
      fetchAnalytics();
    });
  });

  root.querySelectorAll('[data-subtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.analyticsSubTab = btn.dataset.subtab;
      renderAnalyticsTab();
    });
  });

  root.querySelectorAll('.analytics-print-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ord = data.completedOrders.find((o) => o.orderCode === btn.dataset.code);
      if (ord) printThermalReceipt(ord);
    });
  });

  document.getElementById('analytics-reset-btn').addEventListener('click', () => {
    confirmPermanentDelete({
      title: 'تصفير نقطة بداية المبيعات والأرباح',
      message: 'سيتم احتساب المبيعات والأرباح بدءاً من هذه اللحظة دون حذف الطلبات المؤرشفة. هل تريد المتابعة؟',
      onConfirm: async () => {
        const res = await chefFetch('/api/chef/sales-profits/reset', { method: 'POST' });
        if (res.ok) {
          showToast('تم تصفير نقطة البداية بنجاح');
          await fetchAnalytics();
        }
      },
    });
  });
}

// ---------- TAB 4: STORE SETTINGS & CATALOG PREVIEW ----------
function renderSettingsTab() {
  const root = document.getElementById('tab-settings');
  if (!root) return;

  // Never overwrite unsaved fields while typing
  if (state.settingsDirty && document.getElementById('settings-form')) {
    renderCatalogTableOnly();
    return;
  }

  const s = state.settings;
  root.innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:20px;align-items:start">
      <div class="chef-order-card">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <h3 style="margin:0;color:#009a00;font-weight:900">التحكم في المتجر</h3>
          <span class="status-badge ${s.isOpen ? 'status-finished' : 'status-rejected'}">
            ${s.isOpen ? 'المتجر مفتوح الآن' : 'المتجر مغلق الآن'}
          </span>
        </div>

        <form id="settings-form">
          <div class="form-field" style="display:flex;align-items:center;gap:10px;background:#f8f8f8;padding:10px 12px;border-radius:10px">
            <input id="set-is-open" type="checkbox" ${s.isOpen ? 'checked' : ''} style="width:20px;height:20px" />
            <label for="set-is-open" style="margin:0;cursor:pointer">فتح المتجر لاستقبال الطلبات</label>
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
            <div class="form-field">
              <label for="set-open-time">موعد الافتتاح</label>
              <input id="set-open-time" class="form-input" type="text" value="${escapeHtml(s.openTime)}" />
            </div>
            <div class="form-field">
              <label for="set-close-time">موعد الإغلاق</label>
              <input id="set-close-time" class="form-input" type="text" value="${escapeHtml(s.closeTime)}" />
            </div>
          </div>

          <div class="form-field">
            <label for="set-delivery-fee">رسوم التوصيل للمنزل (LE)</label>
            <input id="set-delivery-fee" class="form-input" type="number" min="0" step="1" value="${Number(s.deliveryFee || 0)}" />
          </div>

          <div class="form-field">
            <label for="set-customer-note">رسالة إدارية للعملاء (تظهر عند الإغلاق)</label>
            <textarea id="set-customer-note" class="form-textarea" rows="3" placeholder="مثال: سنعود بعد صلاة الجمعة">${escapeHtml(s.customerNote || '')}</textarea>
          </div>

          <button type="submit" class="btn-buy-now" style="width:100%;padding:11px;font-size:1rem">حفظ الإعدادات ومزامنتها</button>
        </form>
      </div>

      <div class="chef-order-card" style="grid-column:span 1">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
          <h3 style="margin:0;color:#009a00;font-weight:900">معاينة المنيو المتزامن (Google Sheets)</h3>
          <button id="chef-refresh-sheets-btn" type="button" class="btn-add-cart">تحديث من Google Sheets</button>
        </div>
        <div id="chef-catalog-table-slot"></div>
      </div>
    </div>
  `;

  const form = document.getElementById('settings-form');
  form.querySelectorAll('input, textarea').forEach((el) => {
    el.addEventListener('input', () => {
      state.settingsDirty = true;
    });
    el.addEventListener('change', () => {
      state.settingsDirty = true;
    });
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      isOpen: document.getElementById('set-is-open').checked,
      openTime: document.getElementById('set-open-time').value.trim(),
      closeTime: document.getElementById('set-close-time').value.trim(),
      deliveryFee: Number(document.getElementById('set-delivery-fee').value || 0),
      customerNote: document.getElementById('set-customer-note').value.trim(),
    };

    const res = await chefFetch('/api/chef/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast(err.error || 'تعذر حفظ الإعدادات');
      return;
    }

    state.settings = await res.json();
    state.settingsDirty = false;
    if (bc) bc.postMessage({ type: 'settings_updated' });
    showToast('تم حفظ وتحديث إعدادات المتجر');
    renderSettingsTab();
  });

  document.getElementById('chef-refresh-sheets-btn').addEventListener('click', async () => {
    await fetchCatalog(true);
    showToast('تمت إعادة مزامنة الجدول');
  });

  renderCatalogTableOnly();
}

function renderCatalogTableOnly() {
  const slot = document.getElementById('chef-catalog-table-slot');
  if (!slot) return;

  if (state.catalog.length === 0) {
    slot.innerHTML = '<p style="font-weight:700;color:#666">لا توجد منتجات متزامنة حالياً.</p>';
    return;
  }

  slot.innerHTML = `
    <div class="chef-table-wrap" style="max-height:480px;overflow-y:auto">
      <table class="chef-table">
        <thead>
          <tr>
            <th>الصورة</th>
            <th>المنتج</th>
            <th>الصنف</th>
            <th>السعر</th>
            <th>الوصف</th>
          </tr>
        </thead>
        <tbody>
          ${state.catalog
            .map(
              (p) => `
            <tr>
              <td><img src="${escapeHtml(p.primaryImage || BRAND_ICON)}" alt="${escapeHtml(p.name)}" style="width:44px;height:44px;object-fit:contain" onerror="this.src='${BRAND_ICON}'" /></td>
              <td><strong>${escapeHtml(p.name)}</strong></td>
              <td>${escapeHtml(p.category)}</td>
              <td><strong style="color:#009a00">${p.price} LE</strong></td>
              <td><small>${escapeHtml(p.description || '')}</small></td>
            </tr>
          `
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;
}

// ---------- INITIALIZATION ----------
function init() {
  document.body.addEventListener('pointerdown', unlockAudio, { once: true });

  document.getElementById('toggle-pin-visibility').addEventListener('click', () => {
    const inp = document.getElementById('chef-pin-input');
    const btn = document.getElementById('toggle-pin-visibility');
    if (inp.type === 'password') {
      inp.type = 'text';
      btn.textContent = 'إخفاء';
    } else {
      inp.type = 'password';
      btn.textContent = 'إظهار';
    }
  });

  document.getElementById('chef-login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    unlockAudio();
    const pin = document.getElementById('chef-pin-input').value.trim();
    const errEl = document.getElementById('login-error-msg');
    errEl.classList.add('hidden');

    const endpoint = state.needsSetup ? '/api/chef/auth/setup' : '/api/chef/auth';
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ pin }),
    });

    const data = await res.json();
    if (!res.ok) {
      errEl.textContent = data.error || 'فشل تسجيل الدخول';
      errEl.classList.remove('hidden');
      return;
    }

    state.token = data.token;
    state.authenticated = true;
    state.needsSetup = false;
    localStorage.setItem(TOKEN_STORAGE_KEY, data.token);
    document.getElementById('chef-pin-input').value = '';
    showDashboard();
  });

  document.getElementById('chef-logout-btn').addEventListener('click', async () => {
    await chefFetch('/api/chef/auth/logout', { method: 'POST' }).catch(() => {});
    handleLogoutUI();
  });

  document.getElementById('chef-sound-toggle').addEventListener('click', () => {
    state.muted = !state.muted;
    localStorage.setItem(SOUND_MUTE_KEY, state.muted ? '1' : '0');
    updateSoundControls();
    if (!state.muted) playTwoToneChime(true);
  });

  document.getElementById('chef-test-chime').addEventListener('click', () => {
    playTwoToneChime(true);
    showToast('تم تشغيل نغمة تنبيه الطلبات');
  });

  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.dataset.tab;
      document.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b === btn));
      ['active', 'archived', 'analytics', 'settings'].forEach((t) => {
        document.getElementById(`tab-${t}`).classList.toggle('hidden', t !== state.activeTab);
      });
      if (state.activeTab === 'analytics') fetchAnalytics();
    });
  });

  document.getElementById('chef-modal-close').addEventListener('click', closeChefModal);
  document.getElementById('chef-modal').addEventListener('click', (e) => {
    if (e.target.id === 'chef-modal') closeChefModal();
  });

  if (bc) {
    bc.addEventListener('message', (ev) => {
      if (!state.authenticated) return;
      if (ev.data?.type === 'order_created') {
        playTwoToneChime();
        showToast(`طلب جديد: ${ev.data.order?.orderCode || ''}`);
      }
      fetchOrders();
      fetchAnalytics();
    });
  }

  checkAuthStatus();
}

init();
