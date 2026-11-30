const BRAND_ICON = 'https://res.cloudinary.com/h74mxqsb/image/upload/v1796029915/TKYO-ICN_mnliiv.png';
const CART_STORAGE_KEY = 'tokyo_cart_v1';
const MY_ORDERS_KEY = 'tokyo_my_order_codes_v1';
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
  categories: [],
  products: [],
  activeCategory: 'ALL',
  searchQuery: '',
  settings: {
    isOpen: true,
    openTime: '12:00 PM',
    closeTime: '02:00 AM',
    customerNote: '',
    deliveryFee: 25,
    customerServicePhone: '0123456789',
    transferNumber: '0123456789',
  },
  cart: loadCart(),
  drawerOpen: false,
  drawerStep: 'cart', // 'cart' | 'checkout' | 'success'
  checkoutMethod: 'vodafone_cash',
  checkoutForm: {
    name: '',
    phone: '',
    address: '',
    notes: '',
    senderWallet: '',
  },
  receiptDataUrl: null,
  lastCreatedOrder: null,
  orders: [],
  myOrderCodes: loadMyOrderCodes(),
  highlightedOrderCode: null,
  activeDetailProduct: null,
  detailImageIndex: 0,
  detailQty: 1,
  activeProductIndex: 0,
};

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(msg) {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const el = document.createElement('div');
  el.className = 'toast-item';
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3200);
}

function loadCart() {
  try {
    const raw = localStorage.getItem(CART_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveCart() {
  try {
    localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(state.cart));
  } catch {
    // Ignore storage quota issues
  }
  updateCartBadge();
}

function loadMyOrderCodes() {
  try {
    const raw = localStorage.getItem(MY_ORDERS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveMyOrderCode(code) {
  if (!code) return;
  if (!state.myOrderCodes.includes(code)) {
    state.myOrderCodes.unshift(code);
    try {
      localStorage.setItem(MY_ORDERS_KEY, JSON.stringify(state.myOrderCodes.slice(0, 50)));
    } catch {
      // Ignore
    }
  }
}

function updateCartBadge() {
  const totalQty = state.cart.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
  const badge = document.getElementById('cart-count-badge');
  if (badge) badge.textContent = String(totalQty);
}

async function copyText(text, btnEl, defaultText) {
  try {
    await navigator.clipboard.writeText(text);
    if (btnEl) {
      btnEl.textContent = 'تم النسخ ✓';
      setTimeout(() => {
        btnEl.textContent = defaultText;
      }, 1500);
    } else {
      showToast('تم النسخ بنجاح');
    }
  } catch {
    showToast(text);
  }
}

// ---------- HERO 3D FLIP LETTERS ("TOKYO") ----------
function renderHeroLetters() {
  const wrap = document.getElementById('tokyo-hero-wordmark');
  if (!wrap) return;

  const letters = ['T', 'O', 'K', 'Y', 'O'];
  const prods = state.products.filter((p) => p.primaryImage || (p.images && p.images[0]));

  wrap.innerHTML = '';
  letters.forEach((char, idx) => {
    const product = prods.length > 0 ? prods[idx % prods.length] : null;
    const imgSrc = product ? (product.primaryImage || product.images[0]) : BRAND_ICON;
    const label = product ? product.name : 'TOKYO';

    const stage = document.createElement('div');
    stage.className = 'tokyo-letter-stage';
    stage.setAttribute('aria-hidden', 'true');

    stage.innerHTML = `
      <div class="tokyo-letter-card">
        <div class="tokyo-letter-face tokyo-letter-front">${char}</div>
        <div class="tokyo-letter-face tokyo-letter-back">
          <img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(label)}" onerror="this.src='${BRAND_ICON}'" />
        </div>
      </div>
    `;

    // 3D cursor tilt + smooth flip (aesthetic only, non-clickable)
    stage.addEventListener('mousemove', (e) => {
      const rect = stage.getBoundingClientRect();
      const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
      const ny = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
      const card = stage.querySelector('.tokyo-letter-card');
      if (card) {
        card.style.transform = `rotateY(${180 + nx * 16}deg) rotateX(${-ny * 14}deg) scale(1.07)`;
      }
    });

    stage.addEventListener('mouseleave', () => {
      const card = stage.querySelector('.tokyo-letter-card');
      if (card) card.style.transform = '';
      stage.classList.remove('is-flipped');
    });

    wrap.appendChild(stage);
  });
}

// ---------- STORE SETTINGS & STATUS ----------
function applySettingsToUI() {
  const s = state.settings;
  const isOpen = Boolean(s.isOpen);

  const banner = document.getElementById('closed-banner');
  const bannerTime = document.getElementById('closed-banner-time');
  const closedPanel = document.getElementById('store-closed-panel');
  const catBar = document.getElementById('category-bar-wrap');
  const grid = document.getElementById('products-grid');
  const statusRow = document.getElementById('catalog-status-row');
  const emptyPanel = document.getElementById('empty-catalog-panel');

  if (bannerTime) bannerTime.textContent = s.openTime || '12:00 PM';
  document.getElementById('closed-open-time').textContent = s.openTime || '12:00 PM';
  document.getElementById('closed-close-time').textContent = s.closeTime || '02:00 AM';

  const noteEl = document.getElementById('closed-admin-note');
  if (s.customerNote) {
    noteEl.textContent = s.customerNote;
    noteEl.classList.remove('hidden');
  } else {
    noteEl.classList.add('hidden');
  }

  if (!isOpen) {
    banner.classList.remove('hidden');
    closedPanel.classList.remove('hidden');
    catBar.classList.add('hidden');
    grid.classList.add('hidden');
    statusRow.classList.add('hidden');
    emptyPanel.classList.add('hidden');
  } else {
    banner.classList.add('hidden');
    closedPanel.classList.add('hidden');
    catBar.classList.remove('hidden');
    grid.classList.remove('hidden');
    statusRow.classList.remove('hidden');
  }

  // Footer dynamic phone & delivery fee
  const phone = s.customerServicePhone || '0123456789';
  const waNum = phone.startsWith('0') ? `2${phone}` : phone;
  const phoneEl = document.getElementById('footer-support-phone');
  if (phoneEl) phoneEl.textContent = phone;
  const waFooter = document.getElementById('footer-whatsapp-link');
  if (waFooter) waFooter.href = `https://wa.me/${encodeURIComponent(waNum)}`;
  const socialWa = document.getElementById('social-wa-btn');
  if (socialWa) socialWa.href = `https://wa.me/${encodeURIComponent(waNum)}`;
  const feeEl = document.getElementById('footer-delivery-fee');
  if (feeEl) feeEl.textContent = String(Number(s.deliveryFee || 0));

  if (state.drawerOpen && state.drawerStep === 'cart') {
    renderDrawer();
  }
}

async function fetchSettings() {
  try {
    const res = await fetch('/api/settings');
    if (!res.ok) return;
    const data = await res.json();
    state.settings = data;
    applySettingsToUI();
  } catch {
    // Ignore transient polling failures
  }
}

// ---------- CATALOG & CATEGORIES ----------
function renderCategories() {
  const container = document.getElementById('category-pills-container');
  if (!container) return;

  container.innerHTML = '<span class="category-bar-label">الصنف:</span>';

  const makeBtn = (label, value) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `cat-pill-btn${state.activeCategory === value ? ' active' : ''}`;
    btn.textContent = label;
    btn.addEventListener('click', () => {
      state.activeCategory = value;
      state.activeProductIndex = 0;
      renderCategories();
      renderProducts();
    });
    return btn;
  };

  container.appendChild(makeBtn('الكل', 'ALL'));
  for (const cat of state.categories) {
    container.appendChild(makeBtn(cat, cat));
  }
}

function getFilteredProducts() {
  const q = state.searchQuery.trim().toLowerCase();
  return state.products.filter((p) => {
    if (state.activeCategory !== 'ALL' && p.category !== state.activeCategory) {
      return false;
    }
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      p.category.toLowerCase().includes(q) ||
      p.description.toLowerCase().includes(q)
    );
  });
}

function getRelativeSlot(idx, activeIdx, total) {
  if (total <= 1) return 0;
  if (total === 2) {
    if (idx === activeIdx) return 0;
    return activeIdx === 0 ? 1 : -1;
  }
  let diff = idx - activeIdx;
  if (diff > total / 2) diff -= total;
  if (diff < -total / 2) diff += total;
  return diff;
}

function slotToPosAttr(rel) {
  if (rel === 0) return 'center';
  if (rel === -1) return 'left';
  if (rel === 1) return 'right';
  if (rel < -1) return 'far-left';
  return 'far-right';
}

function renderProducts() {
  if (!state.settings.isOpen) return;

  const showcase = document.getElementById('products-grid');
  const emptyPanel = document.getElementById('empty-catalog-panel');
  const emptyTitle = document.getElementById('empty-catalog-title');
  const emptyDesc = document.getElementById('empty-catalog-desc');
  const countEl = document.getElementById('catalog-count');

  const items = getFilteredProducts();
  countEl.textContent =
    state.activeCategory === 'ALL'
      ? `عرض ${items.length} من الأصناف المتاحة`
      : `${state.activeCategory} — ${items.length} صنف`;

  if (items.length === 0) {
    showcase.innerHTML = '';
    showcase.classList.add('hidden');
    emptyPanel.classList.remove('hidden');
    if (state.searchQuery.trim()) {
      emptyTitle.textContent = 'لا توجد نتائج مطابقة لبحثك';
      emptyDesc.textContent = 'جرّب البحث باسم آخر أو امسح مربع البحث.';
    } else if (state.activeCategory !== 'ALL') {
      emptyTitle.textContent = `قسم "${state.activeCategory}" فارغ حالياً`;
      emptyDesc.textContent = 'لا توجد وجبات مضافة في هذا القسم داخل الجدول حتى الآن.';
    } else {
      emptyTitle.textContent = 'القائمة فارغة حالياً';
      emptyDesc.textContent = 'لم يتم العثور على منتجات في جدول Google Sheets.';
    }
    return;
  }

  emptyPanel.classList.add('hidden');
  showcase.classList.remove('hidden');
  showcase.innerHTML = '';

  if (state.activeProductIndex >= items.length || state.activeProductIndex < 0) {
    state.activeProductIndex = 0;
  }

  const stage = document.createElement('div');
  stage.className = 'coverflow-stage';
  stage.setAttribute('role', 'region');
  stage.setAttribute('aria-roledescription', 'carousel');
  stage.setAttribute('aria-label', 'قائمة المنتجات');

  const slides = items.map((product, idx) => {
    const imgs = product.images && product.images.length > 0 ? product.images : [BRAND_ICON];
    const slide = document.createElement('article');
    slide.className = 'coverflow-slide';
    slide.dataset.productId = product.id;
    slide.dataset.index = String(idx);

    slide.innerHTML = `
      <div class="coverflow-img-wrap">
        <img
          class="coverflow-img"
          src="${escapeHtml(imgs[0])}"
          alt="${escapeHtml(product.name)}"
          draggable="false"
          onerror="this.onerror=null;this.src='${BRAND_ICON}';"
        />
      </div>
      <div class="card-body-box">
        <h2 class="card-title">${escapeHtml(product.name)}</h2>
        <p class="card-desc">${escapeHtml(product.description || product.category)}</p>
        <div class="card-action-row">
          <button type="button" class="btn-buy-now">اشتر الآن</button>
          <button type="button" class="btn-add-cart">أضف +</button>
          <div class="card-price">
            <span class="card-price-num">${escapeHtml(String(product.price))}</span>
            <span class="card-price-curr">LE</span>
          </div>
        </div>
      </div>
    `;

    const addBtn = slide.querySelector('.btn-add-cart');
    addBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      addToCart(product, 1);
      addBtn.textContent = 'تمت الإضافة ✓';
      addBtn.classList.add('added');
      setTimeout(() => {
        addBtn.textContent = 'أضف +';
        addBtn.classList.remove('added');
      }, 1200);
    });

    const buyBtn = slide.querySelector('.btn-buy-now');
    buyBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      addToCart(product, 1);
      openCartDrawer('checkout');
    });

    stage.appendChild(slide);
    return slide;
  });

  showcase.appendChild(stage);

  let prevArrow = null;
  let nextArrow = null;
  let dots = [];

  if (items.length > 1) {
    prevArrow = document.createElement('button');
    prevArrow.type = 'button';
    prevArrow.className = 'coverflow-arrow coverflow-arrow-left';
    prevArrow.setAttribute('aria-label', 'المنتج السابق');
    prevArrow.innerHTML = `
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="15 18 9 12 15 6"></polyline>
      </svg>
    `;

    nextArrow = document.createElement('button');
    nextArrow.type = 'button';
    nextArrow.className = 'coverflow-arrow coverflow-arrow-right';
    nextArrow.setAttribute('aria-label', 'المنتج التالي');
    nextArrow.innerHTML = `
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="9 18 15 12 9 6"></polyline>
      </svg>
    `;

    showcase.appendChild(prevArrow);
    showcase.appendChild(nextArrow);

    const dotsWrap = document.createElement('div');
    dotsWrap.className = 'coverflow-dots';
    dots = items.map((product, i) => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'coverflow-dot';
      dot.setAttribute('aria-label', product.name);
      dot.addEventListener('click', () => goToSlide(i));
      dotsWrap.appendChild(dot);
      return dot;
    });
    showcase.appendChild(dotsWrap);
  }

  let suppressClickUntil = 0;
  let prevRels = slides.map((_, idx) => getRelativeSlot(idx, state.activeProductIndex, items.length));

  function getSideSpread() {
    const w = showcase.clientWidth || window.innerWidth || 1000;
    if (w >= 960) return Math.min(390, w * 0.35);
    if (w >= 640) return w * 0.37;
    return Math.max(168, w * 0.44);
  }

  function updateSlideTransforms(dragPx = 0, detectWrap = false) {
    const spread = getSideSpread();
    const total = items.length;
    const nextRels = slides.map((_, idx) => getRelativeSlot(idx, state.activeProductIndex, total));

    slides.forEach((slide, idx) => {
      const rel = nextRels[idx];
      const oldRel = prevRels[idx];

      if (detectWrap && total >= 3 && Math.abs(rel - oldRel) > 1.5) {
        slide.classList.add('no-anim');
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            slide.classList.remove('no-anim');
          });
        });
      }

      const p = rel + dragPx / spread;
      const absP = Math.abs(p);
      const tx = p * spread;
      const scale = absP <= 1 ? 1 - absP * 0.33 : Math.max(0.42, 0.67 - (absP - 1) * 0.25);
      const ty = absP <= 1 ? absP * 14 : 14 + (absP - 1) * 16;

      slide.dataset.pos = slotToPosAttr(rel);
      slide.style.transform = `translate3d(calc(-50% + ${tx.toFixed(1)}px), ${ty.toFixed(1)}px, 0) scale(${scale.toFixed(3)})`;

      if (dragPx !== 0) {
        const dragOpacity = absP <= 1 ? 1 - absP * 0.54 : Math.max(0, 0.46 - (absP - 1) * 0.92);
        slide.style.opacity = String(dragOpacity.toFixed(3));
      } else {
        slide.style.opacity = '';
      }
    });

    prevRels = nextRels;
    dots.forEach((d, i) => d.classList.toggle('active', i === state.activeProductIndex));
  }

  function goToSlide(targetIdx) {
    if (items.length <= 1) return;
    state.activeProductIndex = ((targetIdx % items.length) + items.length) % items.length;
    updateSlideTransforms(0, true);
  }

  function stepSlide(delta) {
    goToSlide(state.activeProductIndex + delta);
  }

  slides.forEach((slide, idx) => {
    slide.addEventListener('click', () => {
      if (Date.now() < suppressClickUntil) return;
      if (idx === state.activeProductIndex) {
        openProductDetail(items[idx], true);
      } else {
        goToSlide(idx);
      }
    });
  });

  prevArrow?.addEventListener('click', (e) => {
    e.stopPropagation();
    stepSlide(-1);
  });
  nextArrow?.addEventListener('click', (e) => {
    e.stopPropagation();
    stepSlide(1);
  });

  // Pointer & Touch Swipe Handling
  let isTracking = false;
  let startX = 0;
  let startY = 0;
  let currentDx = 0;
  let hasDragged = false;

  showcase.onpointerdown = (e) => {
    if (items.length <= 1) return;
    if (e.button !== undefined && e.button !== 0) return;
    if (e.target.closest('.coverflow-arrow, .coverflow-dot, .btn-buy-now, .btn-add-cart')) return;
    isTracking = true;
    hasDragged = false;
    currentDx = 0;
    startX = e.clientX;
    startY = e.clientY;
  };

  showcase.onpointermove = (e) => {
    if (!isTracking) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;

    if (!hasDragged) {
      if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) {
        isTracking = false;
        return;
      }
      if (Math.abs(dx) < 8) return;
      hasDragged = true;
      showcase.classList.add('is-dragging');
      try {
        showcase.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture error on synthetic pointer events
      }
    }

    currentDx = dx;
    updateSlideTransforms(currentDx, false);
  };

  const finishDrag = (e) => {
    if (!isTracking) return;
    isTracking = false;
    showcase.classList.remove('is-dragging');

    if (hasDragged) {
      suppressClickUntil = Date.now() + 140;
      if (e && e.pointerId !== undefined) {
        try {
          showcase.releasePointerCapture(e.pointerId);
        } catch {
          // Ignore
        }
      }
      if (currentDx < -45) {
        stepSlide(1);
      } else if (currentDx > 45) {
        stepSlide(-1);
      } else {
        updateSlideTransforms(0, false);
      }
    }
    currentDx = 0;
    hasDragged = false;
  };

  showcase.onpointerup = finishDrag;
  showcase.onpointercancel = finishDrag;

  showcase.tabIndex = 0;
  showcase.onkeydown = (e) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      stepSlide(-1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      stepSlide(1);
    }
  };

  window.onresize = () => {
    if (!showcase.classList.contains('hidden') && slides.length > 0) {
      updateSlideTransforms(0, false);
    }
  };

  updateSlideTransforms(0, false);
}

async function fetchProducts(fresh = false) {
  try {
    const res = await fetch(`/api/products${fresh ? '?fresh=1' : ''}`);
    const data = await res.json();
    state.categories = Array.isArray(data.categories) ? data.categories : [];
    state.products = Array.isArray(data.products) ? data.products : [];
    if (state.activeCategory !== 'ALL' && !state.categories.includes(state.activeCategory)) {
      state.activeCategory = 'ALL';
    }
    renderHeroLetters();
    renderCategories();
    renderProducts();
    syncProductFromUrl();
  } catch {
    showToast('تعذر تحديث المنيو حالياً');
  }
}

// ---------- PRODUCT DETAIL MODAL & SHAREABLE SLUG URLS ----------
function openProductDetail(product, pushHistory = true) {
  state.activeDetailProduct = product;
  state.detailImageIndex = 0;
  state.detailQty = 1;

  if (pushHistory) {
    const targetPath = `/${encodeURIComponent(product.slug)}`;
    if (window.location.pathname !== targetPath) {
      window.history.pushState({ productSlug: product.slug }, '', targetPath);
    }
  }

  renderProductDetailModal();
  document.getElementById('product-modal').classList.remove('hidden');
}

function closeProductDetail(updateHistory = true) {
  state.activeDetailProduct = null;
  document.getElementById('product-modal').classList.add('hidden');
  if (updateHistory && window.location.pathname !== '/') {
    window.history.pushState({}, '', '/');
  }
}

function renderProductDetailModal() {
  const product = state.activeDetailProduct;
  if (!product) return;

  const imgs = product.images && product.images.length > 0 ? product.images : [BRAND_ICON];
  const idx = Math.max(0, Math.min(state.detailImageIndex, imgs.length - 1));
  const shareUrl = `${window.location.origin}/${product.slug}`;
  const lineTotal = Number(product.price || 0) * state.detailQty;

  const body = document.getElementById('detail-modal-body');
  document.getElementById('detail-modal-header').textContent = product.name;

  body.innerHTML = `
    <div class="detail-grid">
      <div>
        <div class="detail-gallery-main">
          <img
            id="detail-main-img"
            src="${escapeHtml(imgs[idx])}"
            alt="${escapeHtml(product.name)}"
            onerror="this.onerror=null;this.src='${BRAND_ICON}';"
          />
          ${
            imgs.length > 1
              ? `<button id="detail-prev-img" type="button" class="card-img-nav card-img-prev" style="opacity:1">‹</button>
                 <button id="detail-next-img" type="button" class="card-img-nav card-img-next" style="opacity:1">›</button>`
              : ''
          }
        </div>
        ${
          imgs.length > 1
            ? `<div class="detail-thumbs">
                ${imgs
                  .map(
                    (url, i) => `
                  <button type="button" class="detail-thumb-btn${i === idx ? ' active' : ''}" data-thumb-idx="${i}">
                    <img src="${escapeHtml(url)}" alt="صورة ${i + 1}" onerror="this.src='${BRAND_ICON}'" />
                  </button>`
                  )
                  .join('')}
              </div>`
            : ''
        }
      </div>

      <div>
        <span class="detail-cat-tag">${escapeHtml(product.category)}</span>
        <h2 class="detail-title">${escapeHtml(product.name)}</h2>
        <p class="detail-desc">${escapeHtml(product.description || 'محضر طازجاً على طريقة طوكيو الخاصة')}</p>

        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-bottom:16px">
          <div>
            <div style="font-size:0.84rem;font-weight:700;color:#666">سعر الوحدة</div>
            <div class="card-price">
              <span class="card-price-num">${escapeHtml(String(product.price))}</span>
              <span class="card-price-curr">LE</span>
            </div>
          </div>

          <div>
            <div style="font-size:0.84rem;font-weight:700;color:#666;margin-bottom:4px">الكمية</div>
            <div class="qty-control">
              <button id="detail-qty-minus" type="button" class="qty-btn">-</button>
              <span id="detail-qty-val" class="qty-val">${state.detailQty}</span>
              <button id="detail-qty-plus" type="button" class="qty-btn">+</button>
            </div>
          </div>
        </div>

        <div style="background:#f4faf4;border:1.5px solid #009a00;border-radius:10px;padding:10px 14px;display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">
          <span style="font-weight:800">الإجمالي:</span>
          <strong style="font-size:1.3rem;color:#009a00;direction:ltr">${lineTotal} LE</strong>
        </div>

        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <button id="detail-buy-now" type="button" class="btn-buy-now" style="flex:1;padding:11px 16px;font-size:1rem">اشتر الآن</button>
          <button id="detail-add-cart" type="button" class="btn-add-cart" style="flex:1;padding:11px 16px;font-size:1rem">أضف إلى السلة</button>
        </div>

        <div class="share-url-box">
          <div style="font-weight:800;font-size:0.84rem">رابط مشاركة الوجبة</div>
          <div class="share-url-row">
            <input id="detail-share-input" class="share-url-input" type="text" readonly value="${escapeHtml(shareUrl)}" />
            <button id="detail-copy-url" type="button" class="btn-add-cart" style="padding:6px 12px;font-size:0.82rem">نسخ</button>
          </div>
        </div>
      </div>
    </div>
  `;

  if (imgs.length > 1) {
    document.getElementById('detail-prev-img')?.addEventListener('click', () => {
      state.detailImageIndex = (state.detailImageIndex - 1 + imgs.length) % imgs.length;
      renderProductDetailModal();
    });
    document.getElementById('detail-next-img')?.addEventListener('click', () => {
      state.detailImageIndex = (state.detailImageIndex + 1) % imgs.length;
      renderProductDetailModal();
    });
    body.querySelectorAll('.detail-thumb-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.detailImageIndex = Number(btn.dataset.thumbIdx || 0);
        renderProductDetailModal();
      });
    });
  }

  document.getElementById('detail-qty-minus').addEventListener('click', () => {
    if (state.detailQty > 1) {
      state.detailQty -= 1;
      renderProductDetailModal();
    }
  });
  document.getElementById('detail-qty-plus').addEventListener('click', () => {
    state.detailQty += 1;
    renderProductDetailModal();
  });

  document.getElementById('detail-add-cart').addEventListener('click', () => {
    addToCart(product, state.detailQty);
    showToast(`تمت إضافة ${product.name} إلى السلة`);
  });

  document.getElementById('detail-buy-now').addEventListener('click', () => {
    addToCart(product, state.detailQty);
    closeProductDetail(true);
    openCartDrawer('checkout');
  });

  const copyBtn = document.getElementById('detail-copy-url');
  copyBtn.addEventListener('click', () => copyText(shareUrl, copyBtn, 'نسخ'));
}

function syncProductFromUrl() {
  const pathSlug = decodeURIComponent(window.location.pathname.replace(/^\/+|\/+$/g, ''));
  if (!pathSlug || pathSlug === 'chef') return;
  const match = state.products.find((p) => p.slug.toLowerCase() === pathSlug.toLowerCase());
  if (match) {
    openProductDetail(match, false);
  }
}

window.addEventListener('popstate', () => {
  const pathSlug = decodeURIComponent(window.location.pathname.replace(/^\/+|\/+$/g, ''));
  if (!pathSlug) {
    closeProductDetail(false);
    return;
  }
  const match = state.products.find((p) => p.slug.toLowerCase() === pathSlug.toLowerCase());
  if (match) {
    openProductDetail(match, false);
  }
});

// ---------- CART & CHECKOUT DRAWER ----------
function addToCart(product, qty = 1) {
  const existing = state.cart.find((c) => c.productId === product.id);
  if (existing) {
    existing.quantity = Math.min(99, existing.quantity + qty);
  } else {
    state.cart.push({
      productId: product.id,
      slug: product.slug,
      name: product.name,
      category: product.category,
      description: product.description,
      unitPrice: Number(product.price || 0),
      image: product.primaryImage || product.images?.[0] || BRAND_ICON,
      quantity: qty,
    });
  }
  saveCart();
}

function openCartDrawer(step = 'cart') {
  state.drawerOpen = true;
  state.drawerStep = step;
  document.getElementById('cart-drawer').classList.remove('hidden');
  renderDrawer();
}

function closeCartDrawer() {
  state.drawerOpen = false;
  document.getElementById('cart-drawer').classList.add('hidden');
}

function computeTotals() {
  const subtotal = state.cart.reduce(
    (sum, item) => sum + Number(item.unitPrice || 0) * Number(item.quantity || 0),
    0
  );
  const deliveryFee = Number(state.settings.deliveryFee || 0);
  const grandTotal = subtotal + (state.cart.length > 0 ? deliveryFee : 0);
  return { subtotal, deliveryFee, grandTotal };
}

function renderDrawer() {
  const titleEl = document.getElementById('drawer-title');
  const body = document.getElementById('drawer-body');
  const { subtotal, deliveryFee, grandTotal } = computeTotals();

  if (state.drawerStep === 'success' && state.lastCreatedOrder) {
    titleEl.textContent = 'تم تأكيد طلبك بنجاح';
    const ord = state.lastCreatedOrder;
    const phone = state.settings.customerServicePhone || '0123456789';
    const waNum = phone.startsWith('0') ? `2${phone}` : phone;

    body.innerHTML = `
      <div style="text-align:center;padding:12px 0">
        <div style="width:58px;height:58px;border-radius:999px;background:#009a00;color:#fff;font-size:1.8rem;font-weight:900;display:inline-flex;align-items:center;justify-content:center;margin-bottom:10px">✓</div>
        <h2 style="margin:0 0 6px;color:#009a00;font-weight:900">شكراً لطلبك من TOKYO!</h2>
        <p style="margin:0 0 14px;color:#444;font-weight:700">كود الطلب الخاص بك</p>
        <div style="display:inline-block;background:#111111;color:#84d814;font-family:'Metropolis',sans-serif;font-weight:900;font-size:1.5rem;padding:8px 22px;border-radius:10px;letter-spacing:0.06em;margin-bottom:18px">${escapeHtml(ord.orderCode)}</div>

        <div style="text-align:right;background:#f8f8f8;border:1px solid #e6e6e6;border-radius:12px;padding:14px;margin-bottom:16px">
          <div style="margin-bottom:6px"><strong>العميل:</strong> ${escapeHtml(ord.customerName)} (${escapeHtml(ord.customerPhone)})</div>
          <div style="margin-bottom:6px"><strong>العنوان:</strong> ${escapeHtml(ord.deliveryAddress)}</div>
          <div style="margin-bottom:6px"><strong>طريقة الدفع:</strong> ${escapeHtml(PAYMENT_LABELS[ord.paymentMethod] || ord.paymentMethod)}</div>
          <div><strong>الإجمالي الكلي:</strong> <strong style="color:#009a00">${ord.grandTotal} LE</strong></div>
        </div>

        <div style="background:#111;color:#fff;border-radius:12px;padding:12px 14px;margin-bottom:16px">
          <div style="font-size:0.86rem;color:#84d814;font-weight:800;margin-bottom:8px">خدمة العملاء: ${escapeHtml(phone)}</div>
          <div style="display:flex;gap:8px;justify-content:center">
            <button id="success-copy-phone" type="button" class="btn-acid-sm">نسخ الرقم</button>
            <a class="btn-green-sm" href="https://wa.me/${encodeURIComponent(waNum)}" target="_blank" rel="noopener noreferrer">تواصل واتساب</a>
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:8px">
          <button id="success-track-btn" type="button" class="btn-buy-now" style="padding:11px">تتبع طلبي في طلباتي</button>
          <button id="success-continue-btn" type="button" class="btn-add-cart" style="padding:11px">متابعة التسوق</button>
        </div>
      </div>
    `;

    const copyBtn = document.getElementById('success-copy-phone');
    copyBtn.addEventListener('click', () => copyText(phone, copyBtn, 'نسخ الرقم'));
    document.getElementById('success-track-btn').addEventListener('click', () => {
      closeCartDrawer();
      openOrdersModal();
    });
    document.getElementById('success-continue-btn').addEventListener('click', () => {
      closeCartDrawer();
    });
    return;
  }

  if (state.drawerStep === 'checkout' && state.cart.length > 0) {
    titleEl.textContent = 'إتمام الطلب والدفع';
    const isOpen = state.settings.isOpen;
    const isElectronic = state.checkoutMethod !== 'cod';
    const transferNum = state.settings.transferNumber || state.settings.customerServicePhone || '0123456789';

    body.innerHTML = `
      <button id="checkout-back-cart" type="button" class="btn-outline" style="margin-bottom:14px">← العودة للسلة</button>
      ${
        !isOpen
          ? `<div class="rejection-alert" style="margin-bottom:12px">المتجر مغلق حالياً. لا يمكن إتمام الطلب الآن.</div>`
          : ''
      }
      <form id="checkout-form">
        <div class="form-field">
          <label for="chk-name">الاسم بالكامل *</label>
          <input id="chk-name" class="form-input" type="text" required placeholder="أدخل اسمك ثلاثي" value="${escapeHtml(state.checkoutForm.name)}" />
        </div>
        <div class="form-field">
          <label for="chk-phone">رقم الهاتف *</label>
          <input id="chk-phone" class="form-input" type="tel" required placeholder="01xxxxxxxxx" value="${escapeHtml(state.checkoutForm.phone)}" />
        </div>
        <div class="form-field">
          <label for="chk-address">عنوان التوصيل بالتفصيل *</label>
          <textarea id="chk-address" class="form-textarea" rows="2" required placeholder="المنطقة، الشارع، رقم العمارة، الدور والشقة">${escapeHtml(state.checkoutForm.address)}</textarea>
        </div>
        <div class="form-field">
          <label for="chk-notes">ملاحظات إضافية (اختياري)</label>
          <input id="chk-notes" class="form-input" type="text" placeholder="مثال: بدون كاتشب / الاتصال قبل الوصول" value="${escapeHtml(state.checkoutForm.notes)}" />
        </div>

        <div style="font-weight:900;font-size:0.95rem;margin:14px 0 8px">اختر طريقة الدفع</div>
        <div class="payment-grid">
          <button type="button" class="payment-option${state.checkoutMethod === 'vodafone_cash' ? ' active' : ''}" data-method="vodafone_cash">
            <span style="display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:999px;background:#e60000;color:#fff;font-weight:900;font-size:0.75rem">VF</span>
            <span>فودافون كاش</span>
          </button>
          <button type="button" class="payment-option${state.checkoutMethod === 'instapay' ? ' active' : ''}" data-method="instapay">
            <span style="display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:999px;background:#6d28d9;color:#fff;font-weight:900;font-size:0.72rem">IP</span>
            <span>إنستاباي</span>
          </button>
          <button type="button" class="payment-option${state.checkoutMethod === 'etisalat_cash' ? ' active' : ''}" data-method="etisalat_cash">
            <span style="display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:999px;background:#65a30d;color:#fff;font-weight:900;font-size:0.72rem">EC</span>
            <span>اتصالات كاش</span>
          </button>
          <button type="button" class="payment-option${state.checkoutMethod === 'orange_cash' ? ' active' : ''}" data-method="orange_cash">
            <span style="display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:999px;background:#ea580c;color:#fff;font-weight:900;font-size:0.72rem">OC</span>
            <span>أورنج كاش</span>
          </button>
          <button type="button" class="payment-option cod-full${state.checkoutMethod === 'cod' ? ' active' : ''}" data-method="cod">
            <span>💵 الدفع نقداً عند الاستلام (COD)</span>
          </button>
        </div>

        ${
          isElectronic
            ? `
          <div class="transfer-box">
            <div style="font-weight:900;color:#009a00;margin-bottom:6px">تفاصيل التحويل الإلكتروني (${escapeHtml(PAYMENT_LABELS[state.checkoutMethod])})</div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px">
              <span>رقم التحويل الموحد: <strong style="direction:ltr;display:inline-block">${escapeHtml(transferNum)}</strong></span>
              <button id="copy-transfer-btn" type="button" class="btn-add-cart" style="padding:4px 10px;font-size:0.78rem">نسخ</button>
            </div>
            <div style="margin-bottom:10px">المبلغ المطلوب تحويله: <strong style="color:#111;font-size:1.1rem">${grandTotal} LE</strong></div>

            <div class="form-field">
              <label for="chk-sender-wallet">رقم المحفظة / الحساب المحوّل منه *</label>
              <input id="chk-sender-wallet" class="form-input" type="tel" required placeholder="أدخل الرقم المحول منه" value="${escapeHtml(state.checkoutForm.senderWallet)}" />
            </div>

            <div class="form-field" style="margin-bottom:0">
              <label for="chk-receipt-file">صورة إيصال التحويل (إجباري، بحد أقصى 8MB) *</label>
              <input id="chk-receipt-file" class="form-input" type="file" accept="image/*" />
              ${
                state.receiptDataUrl
                  ? `<div class="receipt-preview-wrap">
                      <img src="${state.receiptDataUrl}" alt="معاينة الإيصال" />
                      <button id="remove-receipt-btn" type="button" class="btn-danger" style="padding:4px 10px;font-size:0.8rem">حذف الصورة</button>
                    </div>`
                  : ''
              }
            </div>
          </div>
        `
            : `
          <div class="transfer-box">
            <div style="font-weight:900;color:#009a00;margin-bottom:4px">تأكيد الدفع عند الاستلام</div>
            <div style="font-weight:700">المبلغ المطلوب دفعه للمندوب عند التوصيل: <strong style="font-size:1.1rem">${grandTotal} LE</strong> (شامل التوصيل).</div>
          </div>
        `
        }

        <div class="invoice-box">
          <div class="invoice-line"><span>المجموع الفرعي</span><strong>${subtotal} LE</strong></div>
          <div class="invoice-line"><span>رسوم التوصيل للمنزل</span><strong>${deliveryFee} LE</strong></div>
          <div class="invoice-total"><span>الإجمالي النهائي</span><span>${grandTotal} LE</span></div>
        </div>

        <button
          id="submit-order-btn"
          type="submit"
          class="btn-buy-now"
          style="width:100%;padding:12px;font-size:1.05rem"
          ${!isOpen ? 'disabled' : ''}
        >
          تأكيد وإرسال الطلب
        </button>
      </form>
    `;

    document.getElementById('chk-name')?.addEventListener('input', (e) => {
      state.checkoutForm.name = e.target.value;
    });
    document.getElementById('chk-phone')?.addEventListener('input', (e) => {
      state.checkoutForm.phone = e.target.value;
    });
    document.getElementById('chk-address')?.addEventListener('input', (e) => {
      state.checkoutForm.address = e.target.value;
    });
    document.getElementById('chk-notes')?.addEventListener('input', (e) => {
      state.checkoutForm.notes = e.target.value;
    });
    document.getElementById('chk-sender-wallet')?.addEventListener('input', (e) => {
      state.checkoutForm.senderWallet = e.target.value;
    });

    document.getElementById('checkout-back-cart').addEventListener('click', () => {
      state.drawerStep = 'cart';
      renderDrawer();
    });

    body.querySelectorAll('.payment-option').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.checkoutMethod = btn.dataset.method;
        renderDrawer();
      });
    });

    const copyTransferBtn = document.getElementById('copy-transfer-btn');
    if (copyTransferBtn) {
      copyTransferBtn.addEventListener('click', () => copyText(transferNum, copyTransferBtn, 'نسخ'));
    }

    const fileInput = document.getElementById('chk-receipt-file');
    if (fileInput) {
      fileInput.addEventListener('change', () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        if (file.size > 8 * 1024 * 1024) {
          showToast('حجم الصورة يجب ألا يتجاوز 8 ميجابايت');
          fileInput.value = '';
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          state.receiptDataUrl = String(reader.result || '');
          renderDrawer();
        };
        reader.readAsDataURL(file);
      });
    }

    document.getElementById('remove-receipt-btn')?.addEventListener('click', () => {
      state.receiptDataUrl = null;
      renderDrawer();
    });

    document.getElementById('checkout-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.settings.isOpen) {
        showToast('المتجر مغلق حالياً');
        return;
      }
      if (state.checkoutMethod !== 'cod' && !state.receiptDataUrl) {
        showToast('يرجى إرفاق صورة إيصال التحويل أولاً');
        return;
      }

      const submitBtn = document.getElementById('submit-order-btn');
      submitBtn.disabled = true;
      submitBtn.textContent = 'جاري إرسال الطلب...';

      try {
        const res = await fetch('/api/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            customerName: document.getElementById('chk-name').value.trim(),
            customerPhone: document.getElementById('chk-phone').value.trim(),
            deliveryAddress: document.getElementById('chk-address').value.trim(),
            deliveryNotes: document.getElementById('chk-notes').value.trim(),
            paymentMethod: state.checkoutMethod,
            senderWalletPhone: document.getElementById('chk-sender-wallet')?.value.trim() || '',
            receiptImage: state.checkoutMethod !== 'cod' ? state.receiptDataUrl : null,
            items: state.cart.map((c) => ({ productId: c.productId, quantity: c.quantity })),
          }),
        });

        const data = await res.json();
        if (!res.ok) {
          showToast(data.error || 'تعذر تسجيل الطلب');
          submitBtn.disabled = false;
          submitBtn.textContent = 'تأكيد وإرسال الطلب';
          return;
        }

        state.lastCreatedOrder = data.order;
        state.highlightedOrderCode = data.order.orderCode;
        saveMyOrderCode(data.order.orderCode);
        state.cart = [];
        state.receiptDataUrl = null;
        state.checkoutForm = { name: '', phone: '', address: '', notes: '', senderWallet: '' };
        saveCart();

        if (bc) {
          bc.postMessage({ type: 'order_created', order: data.order });
        }

        state.drawerStep = 'success';
        renderDrawer();
      } catch {
        showToast('حدث خطأ في الاتصال. حاول مرة أخرى.');
        submitBtn.disabled = false;
        submitBtn.textContent = 'تأكيد وإرسال الطلب';
      }
    });
    return;
  }

  // Step 1: Cart View
  titleEl.textContent = 'سلة الطلبات';
  if (state.cart.length === 0) {
    body.innerHTML = `
      <div style="text-align:center;padding:40px 14px">
        <img src="${BRAND_ICON}" alt="TOKYO" style="width:62px;height:62px;margin:0 auto 12px;opacity:0.85" />
        <h3 style="margin:0 0 6px;color:#009a00;font-weight:900">سلتك فارغة حالياً</h3>
        <p style="color:#555;font-weight:600;margin:0 0 18px">أضف وجباتك المفضلة من المنيو للبدء في الطلب.</p>
        <button id="empty-cart-close" type="button" class="btn-buy-now" style="padding:10px 22px">تصفح المنيو</button>
      </div>
    `;
    document.getElementById('empty-cart-close').addEventListener('click', closeCartDrawer);
    return;
  }

  body.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <strong>عدد العناصر: ${state.cart.reduce((s, i) => s + i.quantity, 0)}</strong>
      <button id="clear-cart-btn" type="button" class="btn-danger" style="padding:5px 10px;font-size:0.82rem">إفراغ السلة</button>
    </div>

    <div id="cart-items-list">
      ${state.cart
        .map(
          (item) => `
        <div class="cart-item-row" data-pid="${escapeHtml(item.productId)}">
          <img class="cart-item-thumb" src="${escapeHtml(item.image || BRAND_ICON)}" alt="${escapeHtml(item.name)}" onerror="this.src='${BRAND_ICON}'" />
          <div style="flex:1;min-width:0">
            <div style="font-weight:900;color:#009a00;font-size:1rem">${escapeHtml(item.name)}</div>
            <div style="font-size:0.78rem;color:#666;font-weight:700">${escapeHtml(item.category)}</div>
            <div style="font-size:0.8rem;color:#444;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(item.description || '')}</div>
            <div style="display:flex;align-items:center;justify-content:space-between;margin-top:8px;gap:8px">
              <div class="qty-control">
                <button type="button" class="qty-btn cart-minus" data-pid="${escapeHtml(item.productId)}">-</button>
                <span class="qty-val">${item.quantity}</span>
                <button type="button" class="qty-btn cart-plus" data-pid="${escapeHtml(item.productId)}">+</button>
              </div>
              <strong style="direction:ltr">${item.unitPrice * item.quantity} LE</strong>
              <button type="button" class="btn-danger cart-del" data-pid="${escapeHtml(item.productId)}" style="padding:4px 8px;font-size:0.78rem">حذف</button>
            </div>
          </div>
        </div>
      `
        )
        .join('')}
    </div>

    <div class="invoice-box">
      <div class="invoice-line"><span>المجموع الفرعي</span><strong>${subtotal} LE</strong></div>
      <div class="invoice-line"><span>رسوم التوصيل للمنزل</span><strong>${deliveryFee} LE</strong></div>
      <div class="invoice-total"><span>الإجمالي المتوقع</span><span>${grandTotal} LE</span></div>
    </div>

    <button
      id="proceed-checkout-btn"
      type="button"
      class="btn-buy-now"
      style="width:100%;padding:12px;font-size:1.02rem"
      ${!state.settings.isOpen ? 'disabled' : ''}
    >
      ${state.settings.isOpen ? 'متابعة لإتمام الطلب ←' : 'المتجر مغلق حالياً'}
    </button>
  `;

  document.getElementById('clear-cart-btn').addEventListener('click', () => {
    state.cart = [];
    saveCart();
    renderDrawer();
  });

  body.querySelectorAll('.cart-minus').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = state.cart.find((c) => c.productId === btn.dataset.pid);
      if (!item) return;
      if (item.quantity > 1) item.quantity -= 1;
      else state.cart = state.cart.filter((c) => c.productId !== item.productId);
      saveCart();
      renderDrawer();
    });
  });

  body.querySelectorAll('.cart-plus').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = state.cart.find((c) => c.productId === btn.dataset.pid);
      if (!item) return;
      item.quantity = Math.min(99, item.quantity + 1);
      saveCart();
      renderDrawer();
    });
  });

  body.querySelectorAll('.cart-del').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.cart = state.cart.filter((c) => c.productId !== btn.dataset.pid);
      saveCart();
      renderDrawer();
    });
  });

  document.getElementById('proceed-checkout-btn').addEventListener('click', () => {
    if (!state.settings.isOpen) return;
    state.drawerStep = 'checkout';
    renderDrawer();
  });
}

// ---------- MY ORDERS TRACKING MODAL ----------
async function fetchOrders() {
  try {
    const res = await fetch('/api/orders');
    if (!res.ok) return;
    const data = await res.json();
    state.orders = Array.isArray(data.orders) ? data.orders : [];
    if (!document.getElementById('orders-modal').classList.contains('hidden')) {
      renderOrdersModal();
    }
  } catch {
    // Ignore transient polling failures
  }
}

function openOrdersModal() {
  document.getElementById('orders-modal').classList.remove('hidden');
  fetchOrders();
  renderOrdersModal();
}

function closeOrdersModal() {
  document.getElementById('orders-modal').classList.add('hidden');
}

function renderOrdersModal() {
  const body = document.getElementById('orders-modal-body');
  if (!body) return;

  // Show orders placed on this device or all active/archived server orders
  const visible = state.orders;
  if (visible.length === 0) {
    body.innerHTML = `
      <div style="text-align:center;padding:30px 14px">
        <p style="font-weight:800;color:#555;margin:0">لا توجد طلبات مسجلة حالياً.</p>
      </div>
    `;
    return;
  }

  body.innerHTML = visible
    .map((o) => {
      const isHighlighted =
        o.orderCode === state.highlightedOrderCode || state.myOrderCodes.includes(o.orderCode);
      const statusText = STATUS_LABELS[o.status] || o.status;
      return `
        <div style="border:${isHighlighted ? '2px solid #009a00' : '1px solid #e6e6e6'};border-radius:14px;padding:14px 16px;margin-bottom:12px;background:${isHighlighted ? '#f7fcf7' : '#ffffff'}">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px">
            <div style="display:flex;align-items:center;gap:8px">
              <strong style="font-family:'Metropolis',sans-serif;font-size:1.08rem">${escapeHtml(o.orderCode)}</strong>
              ${o.isArchived ? '<span style="font-size:0.75rem;background:#eee;padding:2px 8px;border-radius:5px;font-weight:700">مؤرشف</span>' : ''}
            </div>
            <span class="status-badge status-${escapeHtml(o.status)}">${escapeHtml(statusText)}</span>
          </div>

          ${
            o.status === 'rejected' && o.rejectionReason
              ? `<div class="rejection-alert">سبب الرفض: ${escapeHtml(o.rejectionReason)}</div>`
              : ''
          }

          <div style="margin-top:8px;font-size:0.9rem;color:#333">
            ${(o.items || [])
              .map(
                (it) =>
                  `<div style="display:flex;justify-content:space-between;padding:3px 0;border-bottom:1px dashed #ececec">
                    <span>${escapeHtml(it.name)} × ${it.quantity}</span>
                    <strong style="direction:ltr">${it.lineTotal} LE</strong>
                  </div>`
              )
              .join('')}
          </div>

          <div style="margin-top:10px;font-size:0.86rem;color:#444;display:grid;gap:3px">
            <div><strong>طريقة الدفع:</strong> ${escapeHtml(PAYMENT_LABELS[o.paymentMethod] || o.paymentMethod)}${o.senderWalletPhone ? ` — محفظة: <span style="direction:ltr;display:inline-block">${escapeHtml(o.senderWalletPhone)}</span>` : ''}</div>
            <div><strong>العنوان:</strong> ${escapeHtml(o.deliveryAddress)}</div>
            <div><strong>رسوم التوصيل:</strong> ${o.deliveryFee} LE</div>
            <div style="font-size:1rem;color:#009a00;font-weight:900">الإجمالي النهائي: ${o.grandTotal} LE</div>
          </div>
        </div>
      `;
    })
    .join('');
}

// ---------- EVENT WIRING & INITIALIZATION ----------
function init() {
  updateCartBadge();

  document.getElementById('brand-reset-btn').addEventListener('click', () => {
    state.activeCategory = 'ALL';
    state.activeProductIndex = 0;
    state.searchQuery = '';
    const searchInput = document.getElementById('search-input');
    searchInput.value = '';
    document.getElementById('search-clear-btn').classList.add('hidden');
    renderCategories();
    renderProducts();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  const searchInput = document.getElementById('search-input');
  const clearBtn = document.getElementById('search-clear-btn');
  searchInput.addEventListener('input', () => {
    state.searchQuery = searchInput.value;
    state.activeProductIndex = 0;
    clearBtn.classList.toggle('hidden', !state.searchQuery);
    renderProducts();
  });
  clearBtn.addEventListener('click', () => {
    searchInput.value = '';
    state.searchQuery = '';
    state.activeProductIndex = 0;
    clearBtn.classList.add('hidden');
    renderProducts();
  });

  document.getElementById('refresh-catalog-btn').addEventListener('click', () => {
    fetchProducts(true);
    showToast('تم تحديث القائمة من الجدول');
  });
  document.getElementById('empty-refresh-btn').addEventListener('click', () => {
    fetchProducts(true);
    showToast('تم تحديث القائمة من الجدول');
  });

  document.getElementById('cart-open-btn').addEventListener('click', () => openCartDrawer('cart'));
  document.getElementById('drawer-close-btn').addEventListener('click', closeCartDrawer);
  document.getElementById('cart-drawer').addEventListener('click', (e) => {
    if (e.target.id === 'cart-drawer') closeCartDrawer();
  });

  document.getElementById('detail-close-btn').addEventListener('click', () => closeProductDetail(true));
  document.getElementById('product-modal').addEventListener('click', (e) => {
    if (e.target.id === 'product-modal') closeProductDetail(true);
  });

  document.getElementById('my-orders-btn').addEventListener('click', openOrdersModal);
  document.getElementById('orders-close-btn').addEventListener('click', closeOrdersModal);
  document.getElementById('orders-modal').addEventListener('click', (e) => {
    if (e.target.id === 'orders-modal') closeOrdersModal();
  });

  const footerCopyBtn = document.getElementById('footer-copy-phone-btn');
  footerCopyBtn.addEventListener('click', () => {
    copyText(state.settings.customerServicePhone || '0123456789', footerCopyBtn, 'نسخ الرقم');
  });

  if (bc) {
    bc.addEventListener('message', () => {
      fetchOrders();
      fetchSettings();
    });
  }

  // Initial loads & polling intervals
  fetchSettings();
  fetchProducts(false);
  fetchOrders();

  setInterval(fetchSettings, 5000);
  setInterval(fetchOrders, 4000);
}

init();
