// Accounts on the website: sign up, log in, password reset, email
// verification and the account page. Talks to the Submit Later API
// (backend/). Loaded only by the account pages; site.js does the rest.

// ---- Settings --------------------------------------------------------------

const ACCOUNT = {
  // The backend's address, e.g. 'https://api.example.com'. While empty, the
  // forms explain that accounts are opening soon instead of failing.
  API_URL: 'https://api.submitlater.co.in',
  // Google Identity Services web client ID. While empty, the Google button
  // is hidden and email sign-up still works.
  GOOGLE_CLIENT_ID: '405030855535-69f2jifupvrf3hfostssc590brk7ji2l.apps.googleusercontent.com',
  // Fallbacks for older store/dev builds without website discovery.
  EXTENSION_IDS: ['ofhnlgiipkjicedfmkeppphhjodjbohc', 'pbecnpopmckmengmakceppcpflpkhjba', 'bhgeefkodfophbongdghjgmjkceoaimi'],
};

// Prices are loaded from the same catalogue used by checkout.
let PLANS = {};
let PLAN_CURRENCY = '';
let PRODUCTS = {
  extension: { id: 'extension', name: 'Button Scheduler', description: 'Schedule button presses and WhatsApp messages, or record and replay multi-step Action Flows in Chrome.' },
  forms: { id: 'forms', name: 'Timed Forms', description: 'Connect a Google Form, manage its response window and present it in a branded page or website embed.' },
  scheduler: { id: 'scheduler', name: 'Webhook Scheduler', description: 'Run HTTPS requests once or on a recurring schedule, with a clear execution history.' },
};
let planCatalogPromise;
// A custom plan an admin offered one person (amount and days vary).
const CUSTOM = { name: 'Custom' };

// ---- Session ---------------------------------------------------------------

const SESSION_KEY = 'sl-session';

const session = {
  get() {
    try {
      return JSON.parse(localStorage.getItem(SESSION_KEY)) || null;
    } catch {
      return null;
    }
  },
  set(s) {
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    } catch {
      // Private window with storage blocked; the session lasts for this page only.
    }
  },
  clear() {
    try {
      localStorage.removeItem(SESSION_KEY);
    } catch {}
  },
};

class ApiError extends Error {
  constructor(message, { status = 0, code = '', field = '' } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

let refreshing = null;

async function refreshSession() {
  const s = session.get();
  if (!s?.refreshToken) throw new ApiError('Please log in again.', { status: 401 });
  refreshing ||= request('/auth/refresh', { method: 'POST', body: { refreshToken: s.refreshToken } })
    .then((r) => {
      session.set({ ...s, ...r });
      return r;
    })
    .finally(() => (refreshing = null));
  return refreshing;
}

async function request(path, { method = 'GET', body, auth = false } = {}) {
  if (!ACCOUNT.API_URL) throw new ApiError('NOT_CONFIGURED', { code: 'NOT_CONFIGURED' });
  const headers = { Accept: 'application/json' };
  if (body) headers['Content-Type'] = 'application/json';
  if (auth) headers.Authorization = `Bearer ${session.get()?.accessToken || ''}`;
  let res;
  try {
    res = await fetch(ACCOUNT.API_URL + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new ApiError("Couldn't reach Submit Later. Check your internet connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(data.error || `Something went wrong (${res.status}). Please try again.`, {
      status: res.status,
      code: data.code,
      field: data.field,
    });
  }
  return data;
}

async function loadPlanCatalog({ force = false } = {}) {
  if (force) planCatalogPromise = null;
  planCatalogPromise ||= request('/plans')
    .then((catalog) => {
      if (!['INR', 'USD'].includes(catalog.currency) || !Array.isArray(catalog.plans) || !Array.isArray(catalog.products)) throw new Error('Invalid price catalogue');
      PLAN_CURRENCY = catalog.currency;
      PRODUCTS = Object.fromEntries((catalog.products || []).map((p) => [p.id, p]));
      PLANS = Object.fromEntries(
        (catalog.plans || [])
          .filter((p) => p.active !== false)
          .map((p) => [p.id, { ...p, price: Number(p.amount), period: `${p.days} days` }])
      );
      return catalog;
    })
    .catch(() => {
      planCatalogPromise = null;
      PLANS = {};
      return { currency: PLAN_CURRENCY, products: Object.values(PRODUCTS), plans: [] };
    });
  return planCatalogPromise;
}

// Authenticated request that renews an expired access token once.
async function api(path, opts = {}) {
  try {
    return await request(path, { ...opts, auth: true });
  } catch (e) {
    if (e.status !== 401 || !session.get()?.refreshToken) throw e;
    const tokenBefore = session.get().refreshToken;
    try {
      await refreshSession();
    } catch (err) {
      // Another tab may have just rotated the token: use its new session.
      if (err.status === 401 && session.get()?.refreshToken !== tokenBefore) return request(path, { ...opts, auth: true });
      if (err.status === 401) session.clear();
      throw e;
    }
    return request(path, { ...opts, auth: true });
  }
}

// ---- Helpers ---------------------------------------------------------------

const $ = (s, root = document) => root.querySelector(s);
const params = new URLSearchParams(location.search);

function formatMoney(amount, currency = PLAN_CURRENCY) {
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
      currencyDisplay: 'narrowSymbol',
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    }).format(Number(amount));
  } catch {
    return Number(amount).toLocaleString(undefined, { maximumFractionDigits: 2 });
  }
}

function isInternationalPhone(value) {
  return /^\+[1-9]\d{6,14}$/.test(String(value || '').replace(/[\s().-]/g, ''));
}

const NOT_READY = 'Accounts are opening in the next few days. You can already install the extension from the Chrome Web Store.';

function messageFor(err) {
  return err.code === 'NOT_CONFIGURED' ? NOT_READY : err.message;
}

// Only our own pages, so a crafted link can't send people elsewhere after login.
function safeNext(fallback = 'account.html') {
  const next = params.get('next') || '';
  return /^[a-z-]+\.html(\?[\w=&%-]*)?(#[\w/-]*)?$/.test(next) ? next : fallback;
}

// Links between sign-up and login keep where the user is headed.
function carry(page) {
  const keep = new URLSearchParams();
  for (const k of ['next', 'from', 'plan', 'extension']) if (params.get(k)) keep.set(k, params.get(k));
  return keep.size ? `${page}?${keep}` : page;
}

function notice(el, type, text) {
  el.className = `notice ${type}`;
  el.textContent = text;
  el.hidden = !text;
}

function fieldError(form, name, message) {
  const field = form.querySelector(`[data-field="${name}"]`);
  if (!field) return !message;
  field.classList.toggle('invalid', !!message);
  field.querySelector('.f-err').textContent = message || '';
  return !message;
}

function clearErrors(form) {
  form.querySelectorAll('[data-field]').forEach((f) => {
    f.classList.remove('invalid');
    f.querySelector('.f-err').textContent = '';
  });
}

function setBusy(btn, busy) {
  btn.disabled = busy;
  btn.classList.toggle('busy', busy);
}

// Shows the server's message under the field it's about, or at the top.
function showError(form, box, err) {
  if (err.field && fieldError(form, err.field, err.message) === false) {
    form.querySelector(`[data-field="${err.field}"] input`)?.focus();
    notice(box, 'bad', '');
  } else {
    notice(box, err.code === 'NOT_CONFIGURED' ? 'info' : 'bad', messageFor(err));
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function checkEmail(form, email) {
  return fieldError(form, 'email', !email ? 'Enter your email address.' : !EMAIL_RE.test(email) ? "That email address doesn't look right." : '');
}

function checkPassword(form, password, name = 'password') {
  return fieldError(form, name, password.length < 8 ? 'Use at least 8 characters.' : '');
}

// Show/hide buttons inside password fields.
function initPasswordToggles() {
  document.querySelectorAll('.pw-toggle').forEach((b) => {
    const input = b.parentElement.querySelector('input');
    b.onclick = () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      b.setAttribute('aria-pressed', show);
      b.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      input.focus();
    };
  });
}

// A rough strength guide; the server only enforces the 8-character minimum.
function initStrength(input, meter) {
  if (!input || !meter) return;
  const words = ['', 'Weak', 'Okay', 'Good', 'Strong'];
  input.addEventListener('input', () => {
    const v = input.value;
    let score = 0;
    if (v.length >= 8) score++;
    if (v.length >= 12) score++;
    if (/[a-z]/.test(v) && /[A-Z]/.test(v)) score++;
    if (/\d/.test(v) && /[^\w\s]/.test(v)) score++;
    if (v.length < 8) score = Math.min(score, 1);
    meter.dataset.score = v ? Math.max(1, score) : 0;
    meter.querySelector('.pw-word').textContent = v ? words[Math.max(1, score)] : '';
  });
}

function afterSignInUrl() {
  const plan = PLANS[params.get('plan')] ? `?buy=${params.get('plan')}` : '';
  const target = new URL(safeNext(`account.html${plan}`), location.href);
  if (target.pathname === '/account.html') {
    if (params.get('from') === 'extension') target.searchParams.set('connect', '1');
    else if (!target.searchParams.has('connect')) target.searchParams.set('connect', 'auto');
    if (/^[a-p]{32}$/.test(params.get('extension') || '')) target.searchParams.set('extension', params.get('extension'));
  }
  return target.pathname + target.search + target.hash;
}

function reuseSignedInSession() {
  const current = session.get();
  if (typeof current?.refreshToken !== 'string' || !current.refreshToken || params.get('expired') === '1') return false;
  location.replace(afterSignInUrl());
  return true;
}

function showProductAuthContext() {
  const target = new URL(safeNext(), location.href);
  const key = target.pathname === '/account.html' ? target.hash.slice(1) : '';
  const product = { forms: 'Timed Forms', scheduler: 'Webhook Scheduler' }[key];
  if (!product) return;
  const lead = $('.auth-card .lead-sm');
  if (lead) lead.textContent = `${document.body.dataset.page === 'signup' ? 'Create your account' : 'Log in'} to continue to ${product}. One account works across all Submit Later tools.`;
  const back = $('.auth-top > a');
  if (back) { back.href = `/${key}/`; back.textContent = `← Back to ${product}`; }
}

function signedIn(result) {
  session.set({ accessToken: result.accessToken, refreshToken: result.refreshToken, user: result.user });
  // The theme saved on the account follows you to this browser.
  if (result.user?.prefs) globalThis.SLTheme?.adopt(result.user.prefs);
  location.href = afterSignInUrl();
}

// ---- Google sign-in --------------------------------------------------------

function initGoogle(box) {
  const wrap = $('.google-wrap');
  if (!ACCOUNT.GOOGLE_CLIENT_ID || !ACCOUNT.API_URL) {
    wrap?.remove();
    return;
  }
  const s = document.createElement('script');
  s.src = 'https://accounts.google.com/gsi/client';
  s.async = true;
  s.onload = () => {
    google.accounts.id.initialize({
      client_id: ACCOUNT.GOOGLE_CLIENT_ID,
      callback: async ({ credential }) => {
        notice(box, 'info', 'Signing you in…');
        try {
          signedIn(await request('/auth/google', { method: 'POST', body: { credential } }));
        } catch (err) {
          notice(box, 'bad', messageFor(err));
        }
      },
    });
    const target = $('#google-btn');
    google.accounts.id.renderButton(target, {
      theme: 'outline',
      size: 'large',
      shape: 'pill',
      text: document.body.dataset.page === 'signup' ? 'signup_with' : 'continue_with',
      width: Math.min(400, target.clientWidth || 360),
    });
  };
  s.onerror = () => wrap?.remove();
  document.head.append(s);
}

// ---- Pages -----------------------------------------------------------------

async function initSignup() {
  showProductAuthContext();
  if (!params.get('plan') && reuseSignedInSession()) return;
  await loadPlanCatalog();
  if (reuseSignedInSession()) return;
  const form = $('#signup-form');
  const box = $('#form-notice');
  const plan = params.get('plan');
  if (PLANS[plan]) {
    $('#plan-note').hidden = false;
    $('#plan-note b').textContent = `${PLANS[plan].name} plan (${formatMoney(PLANS[plan].price)})`;
  }
  $('#to-login').href = carry('login.html');
  initStrength(form.password, $('.pw-meter'));
  initGoogle(box);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors(form);
    notice(box, '', '');
    if (form.website.value) return; // bots fill the hidden field
    const name = form.name.value.trim();
    const email = form.email.value.trim();
    const password = form.password.value;
    const ok = [
      fieldError(form, 'name', name ? '' : 'Enter your name.'),
      checkEmail(form, email),
      checkPassword(form, password),
      fieldError(form, 'terms', form.terms.checked ? '' : 'Please accept the terms to continue.'),
    ].every(Boolean);
    if (!ok) return form.querySelector('.invalid input')?.focus();

    const btn = form.querySelector('button[type=submit]');
    setBusy(btn, true);
    try {
      signedIn(await request('/auth/signup', { method: 'POST', body: { name, email, password } }));
    } catch (err) {
      showError(form, box, err);
      setBusy(btn, false);
    }
  });
}

async function initLogin() {
  showProductAuthContext();
  if (params.get('plan')) await loadPlanCatalog();
  if (reuseSignedInSession()) return;
  const form = $('#login-form');
  const box = $('#form-notice');
  if (params.get('reset') === '1') notice(box, 'ok', 'Your password has been changed. Log in with the new one.');
  if (params.get('expired') === '1') notice(box, 'info', 'Please log in again to continue.');
  $('#to-signup').href = carry('signup.html');
  initGoogle(box);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors(form);
    notice(box, '', '');
    const email = form.email.value.trim();
    const password = form.password.value;
    const ok = [checkEmail(form, email), fieldError(form, 'password', password ? '' : 'Enter your password.')].every(Boolean);
    if (!ok) return form.querySelector('.invalid input')?.focus();

    const btn = form.querySelector('button[type=submit]');
    setBusy(btn, true);
    try {
      signedIn(await request('/auth/login', { method: 'POST', body: { email, password } }));
    } catch (err) {
      showError(form, box, err);
      setBusy(btn, false);
    }
  });
}

function initForgot() {
  const form = $('#forgot-form');
  const box = $('#form-notice');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors(form);
    notice(box, '', '');
    const email = form.email.value.trim();
    if (!checkEmail(form, email)) return form.email.focus();
    const btn = form.querySelector('button[type=submit]');
    setBusy(btn, true);
    try {
      await request('/auth/forgot', { method: 'POST', body: { email } });
      form.hidden = true;
      $('#sent-to').textContent = email;
      $('#forgot-sent').hidden = false;
    } catch (err) {
      showError(form, box, err);
    } finally {
      setBusy(btn, false);
    }
  });
}

function initReset() {
  const form = $('#reset-form');
  const box = $('#form-notice');
  const token = params.get('token');
  if (!token) {
    form.hidden = true;
    notice(box, 'bad', 'This reset link is incomplete. Open the link from your email again, or ask for a new one.');
    return;
  }
  initStrength(form.password, $('.pw-meter'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors(form);
    const password = form.password.value;
    const ok = [
      checkPassword(form, password),
      fieldError(form, 'confirm', form.confirm.value === password ? '' : "The passwords don't match."),
    ].every(Boolean);
    if (!ok) return form.querySelector('.invalid input')?.focus();
    const btn = form.querySelector('button[type=submit]');
    setBusy(btn, true);
    try {
      await request('/auth/reset', { method: 'POST', body: { token, password } });
      session.clear(); // every session is signed out after a reset
      location.href = 'login.html?reset=1';
    } catch (err) {
      showError(form, box, err);
      setBusy(btn, false);
    }
  });
}

async function initVerify() {
  const token = params.get('token');
  const show = (id) => document.querySelectorAll('.verify-state').forEach((el) => (el.hidden = el.id !== id));
  if (!token) return show('verify-bad');
  try {
    await request('/auth/verify', { method: 'POST', body: { token } });
    const s = session.get();
    if (s?.user) session.set({ ...s, user: { ...s.user, emailVerified: true } });
    show('verify-ok');
  } catch (err) {
    $('#verify-bad-msg').textContent = messageFor(err);
    show('verify-bad');
  }
}

// ---- Account dashboard -----------------------------------------------------
// account.html: a sidebar of views (Overview, Plan & billing, Invoices,
// Extension, Profile, Security), switched by the URL hash.

const fmtDate = (ms) => new Date(ms).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
const daysLeft = (ms) => Math.max(0, Math.ceil((ms - Date.now()) / 86_400_000));
const RING = 2 * Math.PI * 52;

const acct = { user: null, plan: null, ext: 'checking', extEmail: null };

const VIEWS = ['hub', 'overview', 'billing', 'invoices', 'extension', 'profile', 'security', 'forms', 'scheduler'];

function showView(name) {
  if (!VIEWS.includes(name)) name = 'overview';
  document.querySelectorAll('.view').forEach((v) => (v.hidden = v.dataset.view !== name));
  document.querySelectorAll('.dash-nav [data-view]').forEach((a) => {
    const on = a.dataset.view === name;
    a.classList.toggle('on', on);
    if (on) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  $('#um-pop').hidden = true;
  $('#um-btn').setAttribute('aria-expanded', 'false');
  window.scrollTo({ top: 0 });
}

let toastTimer;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2600);
}

// Everything the views say about the plan, worked out once.
function planInfo(plan) {
  if (plan.status === 'trial') {
    const left = daysLeft(plan.trialEndsAt);
    return {
      status: 'trial',
      label: 'Pro trial',
      value: `${left} ${left === 1 ? 'day' : 'days'} left`,
      sub: `Trial ends on ${fmtDate(plan.trialEndsAt)}`,
      left,
      pct: Math.min(1, left / 30),
      planName: 'Pro trial (every feature)',
      endLabel: 'Trial ends',
      end: fmtDate(plan.trialEndsAt),
    };
  }
  if (plan.status === 'active') {
    const left = daysLeft(plan.paidUntil);
    const name = PLANS[plan.plan]?.name || (plan.plan === 'custom' ? CUSTOM.name : 'Pro');
    return {
      status: 'active',
      label: `${name} plan`,
      value: `${left} ${left === 1 ? 'day' : 'days'} left`,
      sub: `Active until ${fmtDate(plan.paidUntil)}`,
      left,
      pct: Math.min(1, left / (plan.periodDays || PLANS[plan.plan]?.days || 365)),
      planName: PLANS[plan.plan] ? `${name} · ${formatMoney(PLANS[plan.plan].price)}` : plan.plan === 'custom' ? 'Pro (custom plan)' : 'Pro (complimentary)',
      endLabel: 'Active until',
      end: fmtDate(plan.paidUntil),
    };
  }
  // Free plan: a monthly allowance of new schedules.
  const left = Math.max(0, (plan.freeLimit ?? 5) - (plan.freeUsed ?? 0));
  return {
    status: 'free',
    label: 'Free plan',
    value: `${left} of ${plan.freeLimit ?? 5} left`,
    sub: `Schedules this month · resets ${fmtDate(plan.freeResetsAt)}`,
    left,
    pct: left / (plan.freeLimit || 5),
    planName: `Free · ${plan.freeLimit ?? 5} schedules a month`,
    endLabel: 'Resets on',
    end: fmtDate(plan.freeResetsAt),
    unit: left === 1 ? 'schedule left' : 'schedules left',
  };
}

function renderPlan() {
  const p = planInfo(acct.plan);

  // Sidebar card
  const np = $('#nav-plan');
  np.hidden = false;
  np.dataset.status = p.status;
  $('#np-label').textContent = p.label;
  $('#np-title').textContent = p.value;
  $('#np-bar').style.width = `${p.pct * 100}%`;
  $('#np-sub').textContent =
    p.status === 'trial' ? 'Try every product, then keep only the ones you need.' : p.status === 'active' ? "Doesn't renew automatically." : 'Button Scheduler Pro includes Action Flows, repeats, reopen mode and WhatsApp.';
  $('#np-cta').textContent = p.status === 'active' ? 'Add more time' : p.status === 'trial' ? 'See Pro plans' : 'Go Pro';

  // Overview card
  $('#s-plan-value').textContent = p.value;
  $('#s-plan-sub').textContent = `${p.label} · ${p.sub}`;
  $('#s-plan-bar').classList.toggle('ok', p.status === 'active');
  $('#s-plan-bar').firstElementChild.style.width = `${p.pct * 100}%`;
  $('#s-plan-ic').className = `stat-ic${p.status === 'active' ? ' ok' : p.status === 'free' && !p.left ? ' warn' : ''}`;
  $('#s-plan-link').firstChild.textContent = p.status === 'free' ? 'Go Pro ' : 'Plan & billing ';

  // Billing
  const box = $('#plan-now');
  box.dataset.status = p.status;
  $('#ring-num').textContent = p.left;
  $('#ring-unit').textContent = p.unit || (p.left === 1 ? 'day left' : 'days left');
  requestAnimationFrame(() => ($('#ring-val').style.strokeDashoffset = String(RING * (1 - p.pct))));
  $('#pn-chip').textContent = p.label;
  $('#pn-title').textContent =
    p.status === 'trial' ? "You're on the Pro trial" : p.status === 'active' ? `Your ${p.label} is active` : "You're on the free plan";
  $('#pn-sub').textContent =
    p.status === 'trial'
      ? 'Every Pro feature is included. After the trial you move to the free plan, or buy Pro any time; it starts when your trial ends, so you lose nothing.'
      : p.status === 'active'
        ? "Your plan doesn't renew automatically. We'll email you 3 days before it ends."
        : 'Schedule up to 5 buttons a month for free. Pro adds unlimited button schedules, Action Flows, reopen-and-press, repeats and WhatsApp messages.';
  $('#pn-plan').textContent = p.planName;
  $('#pn-end-label').textContent = p.endLabel;
  $('#pn-end').textContent = p.end;
  $('#buy-title').textContent = 'Choose what you need';
  $('#buy-sub').textContent = 'Button Scheduler, Timed Forms and Webhook Scheduler are billed separately. Choose monthly or annual access for each product.';
}

const PRODUCT_FEATURES = {
  extension: ['Unlimited button schedules', 'Record, edit and run multi-step Action Flows', 'Reopen-and-press and repeating schedules', 'WhatsApp text, photos, videos and batches'],
  forms: ['Up to 20 timed forms', 'Common question editing and managed response windows', 'Branded hosted pages and website embeds'],
  scheduler: ['More scheduled webhook jobs', 'Recurring HTTPS requests', 'Execution history and failure alerts'],
};

function renderProductPlans() {
  const root = $('#plan-cards');
  if (!root) return;
  root.replaceChildren(
    ...Object.values(PRODUCTS).map((product) => {
      const section = document.createElement('section');
      section.className = 'product-plan';
      const head = document.createElement('header');
      head.className = 'product-plan-head';
      const copy = document.createElement('div');
      const title = document.createElement('h3');
      title.textContent = product.name;
      const desc = document.createElement('p');
      desc.textContent = product.description;
      copy.append(title, desc);
      const access = acct.plan?.products?.[product.id] || (product.id === 'extension' ? acct.plan : null);
      const chip = document.createElement('span');
      chip.className = `product-plan-status${access?.status === 'active' ? ' active' : ''}`;
      chip.textContent =
        access?.status === 'active'
          ? `Active until ${fmtDate(access.paidUntil)}`
          : access?.status === 'trial'
            ? `Trial until ${fmtDate(access.trialEndsAt)}`
            : 'Free limits active';
      head.append(copy, chip);
      section.append(head);
      const plans = Object.values(PLANS).filter((p) => p.product === product.id).sort((a, b) => a.days - b.days);
      if (!plans.length) {
        const unavailable = document.createElement('p');
        unavailable.className = 'muted';
        unavailable.textContent = 'Purchases for this product are temporarily unavailable. Your existing access is unchanged.';
        section.append(unavailable);
      }
      for (const plan of plans) {
        const annualSaving = plan.interval === 'annual' && plans.some(p => p.interval === 'monthly' && plan.price < p.price * 12);
        const card = document.createElement('article');
        card.className = `pcard${annualSaving ? ' best' : ''}`;
        if (annualSaving) {
          const tag = document.createElement('span');
          tag.className = 'pc-tag';
          tag.textContent = 'Best value';
          card.append(tag);
        }
        const top = document.createElement('div');
        top.className = 'pc-top';
        const name = document.createElement('b');
        name.textContent = plan.interval === 'annual' ? 'Annual' : 'Monthly';
        const period = document.createElement('span');
        period.className = 'muted';
        period.textContent = `${plan.days} days of ${product.name}`;
        top.append(name, period);
        const price = document.createElement('div');
        price.className = 'pc-price';
        price.append(formatMoney(plan.price), Object.assign(document.createElement('small'), { textContent: ` for ${plan.days} days` }));
        const list = document.createElement('ul');
        list.className = 'pc-list';
        for (const feature of PRODUCT_FEATURES[product.id] || []) {
          const li = document.createElement('li');
          li.textContent = `✓ ${feature}`;
          list.append(li);
        }
        const button = document.createElement('button');
        button.type = 'button';
        button.className = plan.interval === 'annual' ? 'btn btn-block' : 'btn alt';
        button.dataset.buy = plan.id;
        const spinner = document.createElement('span');
        spinner.className = 'spin';
        spinner.setAttribute('aria-hidden', 'true');
        const label = document.createElement('span');
        label.textContent = `Buy ${plan.interval === 'annual' ? 'annual' : 'monthly'} · ${formatMoney(plan.price)}`;
        button.append(spinner, label);
        button.onclick = () => buy(plan.id, button);
        card.append(top, price, list, button);
        section.append(card);
      }
      return section;
    })
  );
}

function renderUser() {
  const u = acct.user;
  const first = u.name.split(' ')[0];
  const initial = (u.name.trim()[0] || u.email[0]).toUpperCase();
  const h = new Date().getHours();
  $('#hello').textContent = `${h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'}, ${first}`;
  for (const id of ['#um-av', '#p-av']) $(id).textContent = initial;
  $('#um-name').textContent = first;
  $('#um-full').textContent = u.name;
  $('#um-email').textContent = u.email;
  $('#vb-email').textContent = u.email;
  $('#verify-banner').hidden = u.emailVerified;

  $('#s-acc-value').textContent = u.emailVerified ? 'Verified' : 'Verify email';
  $('#s-acc-sub').textContent = `${u.email} · since ${fmtDate(u.createdAt)}`;
  $('#s-acc-ic').className = `stat-ic${u.emailVerified ? ' ok' : ' warn'}`;

  $('#p-name-big').textContent = u.name;
  $('#p-email-big').textContent = u.email;
  const v = $('#p-verified');
  v.className = `badge-v ${u.emailVerified ? 'ok' : 'warn'}`;
  v.textContent = u.emailVerified ? 'Email verified' : 'Email not verified';
  const f = $('#profile-form');
  f.name.value = u.name;
  f.email.value = u.email;
  f.phone.value = u.phone || '';
  $('#pf-since').value = fmtDate(u.createdAt);

  $('#sec-pw-text').textContent = u.hasPassword
    ? 'You can sign in with your email and password.'
    : 'No password yet. You sign in with Google; add a password to sign in with email too.';
  $('#change-pw').textContent = u.hasPassword ? 'Change password' : 'Add a password';
  $('#sec-g-text').textContent = u.google ? `Signed in with Google as ${u.email}.` : ACCOUNT.GOOGLE_CLIENT_ID ? 'Not connected. Use "Continue with Google" on the login page to link it.' : 'Not connected.';
  const g = $('#sec-g-badge');
  g.className = `badge-v ${u.google ? 'ok' : 'off'}`;
  g.textContent = u.google ? 'Connected' : 'Not connected';
  renderChecklist();
}

const EXT_TEXT = {
  checking: { chip: 'Checking', title: 'Looking for the extension…', text: '', value: 'Checking…', sub: '' },
  missing: {
    chip: 'Not detected',
    title: "We couldn't find the extension in this browser",
    text: 'Already installed? Enable Submit Later in this Chrome profile, allow it on submitlater.co.in, then reload this page. Otherwise, add it from the Chrome Web Store.',
    value: 'Not detected',
    sub: 'Enable the extension or add it to Chrome',
  },
  ready: {
    chip: 'Installed',
    title: 'Connect the extension to this account',
    text: "Guest schedules work without a Submit Later login. Connect this installation to use your account's trial or plan.",
    value: 'Not connected',
    sub: 'Installed · one click to connect',
  },
  other: {
    chip: 'Other account',
    title: 'The extension is signed in to another account',
    text: '',
    value: 'Other account',
    sub: '',
  },
  connected: {
    chip: 'Connected',
    title: 'The extension is connected',
    text: '',
    value: 'Connected',
    sub: '',
  },
};

function renderHubState(product, { value, label, state = 'neutral', ariaLabel = '' }) {
  const tile = $(`#hub-kpi-${product}`);
  const valueNode = $(`#hub-kpi-${product}-val`);
  const labelNode = $(`#hub-kpi-${product}-label`);
  const icon = $(`#hub-kpi-${product}-ic`);
  if (!tile || !valueNode || !labelNode || !icon) return;

  valueNode.textContent = value;
  labelNode.textContent = label;
  tile.dataset.state = state;
  tile.classList.toggle('is-ok', state === 'ok');
  tile.classList.toggle('is-warn', state === 'warn');
  tile.classList.toggle('is-action', state === 'action');
  icon.className = `hub-kpi-ic${state === 'ok' ? ' ok' : state === 'warn' ? ' warn' : ''}`;
  tile.setAttribute('aria-label', ariaLabel || `${value}. ${label}`);
}

function renderHubProductCount(product, count) {
  const forms = product === 'forms';
  if (!Number.isInteger(count) || count < 0) {
    renderHubState(product, {
      value: forms ? 'Open Timed Forms' : 'Open Webhooks',
      label: 'Count unavailable · open the tool',
      state: 'action',
    });
    return;
  }
  if (count === 0) {
    renderHubState(product, {
      value: forms ? 'Create a form' : 'Create a job',
      label: forms ? 'No timed forms yet' : 'No webhook jobs yet',
      state: 'action',
    });
    return;
  }
  renderHubState(product, {
    value: forms
      ? `${count} timed ${count === 1 ? 'form' : 'forms'}`
      : `${count} scheduled ${count === 1 ? 'job' : 'jobs'}`,
    label: forms ? 'Open Timed Forms' : 'Open Webhook Scheduler',
    state: 'ok',
  });
}

async function loadHubStats() {
  const [formsResult, jobsResult] = await Promise.allSettled([
    api('/forms'),
    api('/scheduler/jobs'),
  ]);
  const forms = formsResult.status === 'fulfilled' ? formsResult.value?.forms : null;
  const jobs = jobsResult.status === 'fulfilled' ? jobsResult.value?.jobs : null;
  renderHubProductCount('forms', Array.isArray(forms) ? forms.length : null);
  renderHubProductCount('jobs', Array.isArray(jobs) ? jobs.length : null);
}

function renderExt() {
  const s = acct.ext;
  const t = { ...EXT_TEXT[s] };
  if (s === 'connected') {
    t.text = `It's signed in as ${acct.user.email} and uses this account's trial or plan. You can schedule straight away.`;
    t.sub = `Signed in as ${acct.user.email}`;
  }
  if (s === 'other') {
    t.text = `It's signed in as ${acct.extEmail}. Connect it to switch to ${acct.user.email}.`;
    t.sub = `Signed in as ${acct.extEmail}`;
  }
  const hero = $('#ext-hero');
  hero.dataset.state = s;
  $('#ext-chip').textContent = t.chip;
  $('#ext-title').textContent = t.title;
  $('#ext-text').textContent = t.text;
  $('#ext-connect').hidden = !(s === 'ready' || s === 'other');
  $('#ext-connect').lastElementChild.textContent = s === 'other' ? 'Switch to this account' : 'Connect extension';
  $('#ext-install').hidden = s !== 'missing';
  $('#ext-recheck').hidden = s === 'connected' || s === 'checking';

  $('#s-ext-value').textContent = t.value;
  $('#s-ext-sub').textContent = t.sub;
  $('#s-ext-ic').className = `stat-ic${s === 'connected' ? ' ok' : s === 'missing' || s === 'other' ? ' warn' : ''}`;
  $('#nav-ext-dot').hidden = s === 'connected' || s === 'checking';
  const hubState = {
    checking: { value: 'Checking…', label: 'Looking for Button Scheduler', state: 'neutral' },
    missing: { value: 'Set up extension', label: 'Connect Button Scheduler in Chrome', state: 'warn' },
    ready: { value: 'Connect extension', label: 'Installed · connect this account', state: 'action' },
    other: { value: 'Switch account', label: 'Connected to another account', state: 'warn' },
    connected: { value: 'Connected', label: 'Open Button Scheduler settings', state: 'ok' },
  }[s];
  if (hubState) renderHubState('ext', hubState);
  renderChecklist();
}

function renderChecklist() {
  if (!acct.user) return;
  const done = {
    account: true,
    install: acct.ext === 'ready' || acct.ext === 'other' || acct.ext === 'connected',
    connect: acct.ext === 'connected',
    verify: acct.user.emailVerified,
  };
  const st = acct.plan?.status;
  $('.checklist [data-step="account"] .st-text > span').textContent =
    st === 'trial' ? 'Your 30 days of Pro have started.' : st === 'active' ? 'Your Pro plan is active.' : "You're on the free plan: 5 schedules a month.";
  let n = 0;
  for (const [step, ok] of Object.entries(done)) {
    $(`.checklist [data-step="${step}"]`).classList.toggle('done', ok);
    if (ok) n++;
  }
  // "Connect" only makes sense once it's installed.
  $('.checklist [data-step="connect"] .btn').hidden = !done.install;
  const total = Object.keys(done).length;
  $('#cl-count').textContent = n === total ? 'All done' : `${n} of ${total}`;
  $('#cl-count').classList.toggle('done', n === total);
  $('#cl-bar').classList.toggle('ok', n === total);
  $('#cl-bar').firstElementChild.style.width = `${(n / total) * 100}%`;
}

const paymentPdfLinks = new Map();
const paymentPdfRequests = new Map();

function pdfLinkExpiry(value) {
  let expiresAt = typeof value === 'number' ? value : Date.parse(value || '');
  if (expiresAt > 0 && expiresAt < 1e12) expiresAt *= 1000;
  return Number.isFinite(expiresAt) ? expiresAt : Date.now() + 4 * 60_000;
}

async function paymentPdfLink(txnId) {
  const cached = paymentPdfLinks.get(txnId);
  if (cached?.expiresAt > Date.now() + 30_000) return cached.url;
  if (paymentPdfRequests.has(txnId)) return paymentPdfRequests.get(txnId);
  const pending = api(`/payments/${encodeURIComponent(txnId)}/pdf-link`, { method: 'POST' })
    .then((result) => {
      const raw = result.url || result.link;
      if (!raw) throw new Error('The server did not return a PDF link.');
      const url = new URL(raw, `${ACCOUNT.API_URL}/`);
      if (url.origin !== new URL(ACCOUNT.API_URL).origin) throw new Error('The server returned an invalid PDF link.');
      const entry = { url: url.href, expiresAt: pdfLinkExpiry(result.expiresAt) };
      paymentPdfLinks.set(txnId, entry);
      return entry.url;
    })
    .finally(() => paymentPdfRequests.delete(txnId));
  paymentPdfRequests.set(txnId, pending);
  return pending;
}

async function copyPaymentPdfLink(url) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(url);
      return;
    } catch {}
  }
  const area = document.createElement('textarea');
  area.value = url;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  const copied = document.execCommand('copy');
  area.remove();
  if (!copied) throw new Error('Could not copy the link.');
}

function preparingPdfTab() {
  const tab = window.open('about:blank', '_blank');
  if (!tab) return null;
  tab.opener = null;
  tab.document.write('<!doctype html><meta name="referrer" content="no-referrer"><title>Preparing PDF receipt</title><p style="font:16px system-ui;padding:24px">Preparing your PDF receipt…</p>');
  tab.document.close();
  return tab;
}

async function runPaymentPdfAction(button, payment, action) {
  const tab = action === 'view' ? preparingPdfTab() : null;
  if (action === 'view' && !tab) return toast('Allow pop-ups for Submit Later, then try View again.');
  const original = button.textContent;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  button.textContent = action === 'copy' ? 'Copying…' : 'Preparing…';
  try {
    const url = await paymentPdfLink(payment.txnId);
    if (action === 'view') {
      tab.location.replace(url);
    } else if (action === 'download') {
      const downloadUrl = new URL(url);
      downloadUrl.searchParams.set('download', '1');
      const link = document.createElement('a');
      link.href = downloadUrl.href;
      link.download = `submit-later-receipt-${payment.txnId}.pdf`;
      link.rel = 'noopener noreferrer';
      document.body.append(link);
      link.click();
      link.remove();
    } else {
      await copyPaymentPdfLink(url);
      toast('Secure PDF link copied. It expires in 10 minutes.');
    }
  } catch (error) {
    tab?.close();
    toast(error instanceof ApiError ? messageFor(error) : error.message || 'Could not prepare the PDF receipt.');
  } finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
    button.textContent = original;
  }
}

function paymentPdfActions(payment) {
  if (payment.status !== 'success') {
    const empty = document.createElement('span');
    empty.className = 'invoice-pdf-empty';
    empty.textContent = '—';
    return empty;
  }
  const actions = document.createElement('div');
  actions.className = 'invoice-pdf-actions';
  for (const [action, label, className] of [
    ['view', 'View', 'btn sm soft'],
    ['download', 'Download', 'btn sm line'],
    ['copy', 'Copy link', 'btn sm line'],
  ]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = label;
    button.setAttribute('aria-label', `${label} PDF receipt for transaction ${payment.txnId}`);
    button.addEventListener('click', () => runPaymentPdfAction(button, payment, action));
    actions.append(button);
  }
  return actions;
}

function renderPayments(list) {
  const body = $('#payments tbody');
  $('#payments-empty').hidden = list.length > 0;
  $('#payments').hidden = list.length === 0;
  body.replaceChildren(
    ...list.map((p) => {
      const tr = document.createElement('tr');
      const cells = [
        fmtDate(p.createdAt),
        p.planName || (p.plan === 'custom' ? `${CUSTOM.name} · ${p.days} days` : `${PLANS[p.plan]?.name || p.plan} · ${PLANS[p.plan]?.period || ''}`),
        formatMoney(p.amount, p.currency || PLAN_CURRENCY),
        p.status === 'success' ? 'Paid' : p.status === 'pending' ? 'Pending' : 'Failed',
        p.txnId || '-',
      ];
      cells.forEach((text, i) => {
        const td = document.createElement('td');
        if (i === 3) {
          const chip = document.createElement('span');
          chip.className = `chip ${p.status}`;
          chip.textContent = text;
          td.append(chip);
        } else {
          td.textContent = text;
        }
        tr.append(td);
      });
      const pdf = document.createElement('td');
      pdf.append(paymentPdfActions(p));
      tr.append(pdf);
      return tr;
    })
  );
}

// PayU's hosted checkout is a plain form POST with fields signed by the server.
function postToPayu({ action, fields }) {
  const form = document.createElement('form');
  form.method = 'POST';
  form.action = action;
  for (const [k, v] of Object.entries(fields)) {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = k;
    input.value = v;
    form.append(input);
  }
  document.body.append(form);
  form.submit();
}

// Cashfree's hosted checkout opens from its own script (JS SDK v3) with the
// payment session our server created. Afterwards Cashfree sends the browser
// to our server, which checks the order and comes back here with ?payment=.
let cashfreeSdk;
function loadCashfree() {
  cashfreeSdk ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    const fail = () => {
      clearTimeout(timer);
      s.remove();
      cashfreeSdk = null;
      reject(Object.assign(new Error("The payment page couldn't load. Check your connection and try again."), { code: 'SDK' }));
    };
    const timer = setTimeout(fail, 15000);
    s.src = 'https://sdk.cashfree.com/js/v3/cashfree.js';
    s.onload = () => {
      clearTimeout(timer);
      if (globalThis.Cashfree) resolve(globalThis.Cashfree);
      else fail();
    };
    s.onerror = fail;
    document.head.append(s);
  });
  return cashfreeSdk;
}

async function goToCheckout(res) {
  if (res.provider === 'cashfree') {
    const Cashfree = await loadCashfree();
    const cf = Cashfree({ mode: res.mode === 'production' ? 'production' : 'sandbox' });
    const out = await cf.checkout({ paymentSessionId: res.paymentSessionId, redirectTarget: '_self' });
    if (out?.error) throw Object.assign(new Error(out.error.message || "The payment page couldn't open."), { code: 'SDK' });
    return;
  }
  postToPayu(res);
}

// What to buy: a plan id ('monthly', 'annual') or { offer: id } for a custom plan.
const startCheckout = (what, phone) => {
  const body = typeof what === 'string' ? { plan: what } : { offer: what.offer };
  const shown = typeof what === 'string' ? PLANS[what] : what;
  if (!shown) throw new ApiError('Reload pricing before starting checkout.', { code: 'PRICE_CHANGED' });
  body.expected = { amount: shown.price ?? shown.amount, currency: shown.currency || PLAN_CURRENCY };
  if (phone) body.phone = phone;
  return api('/checkout', { method: 'POST', body });
};
const whatLabel = (what) => (typeof what === 'string' ? `${PLANS[what].name} plan · ${formatMoney(PLANS[what].price)}` : `Custom plan · ${formatMoney(what.amount, what.currency)} for ${what.days} days`);

function showCheckoutError(err) {
  const box = $('#buy-notice');
  notice(box, err.code === 'PAYMENTS_OFF' ? 'info' : 'bad', messageFor(err));
  box.scrollIntoView({ block: 'center' });
  box.focus({ preventScroll: true });
}

async function refreshChangedPricing(err) {
  if (!['PRICE_CHANGED', 'OFFER_CURRENCY'].includes(err.code)) return;
  await loadPlanCatalog({ force: true });
  renderProductPlans();
  await loadOffers();
}

async function buy(what, btn) {
  const box = $('#buy-notice');
  notice(box, '', '');
  setBusy(btn, true);
  try {
    await goToCheckout(await startCheckout(what));
  } catch (err) {
    if (err.code === 'PHONE_REQUIRED' || err.field === 'phone') return askPhone(what, err);
    showCheckoutError(err);
    await refreshChangedPricing(err);
    if (err.code === 'OFFER_GONE' || err.code === 'OFFER_PAYING') loadOffers();
  } finally {
    setBusy(btn, false);
  }
}

// The payment partner needs a phone number for the receipt; asked once, then remembered.
function askPhone(what, error) {
  const dialog = $('#phone-dialog');
  const form = $('#phone-form');
  clearErrors(form);
  setBusy(form.querySelector('button[type=submit]'), false);
  if (!form.phone.value) form.phone.value = acct.user?.phone || '';
  if (error?.field === 'phone' && error.code !== 'PHONE_REQUIRED') fieldError(form, 'phone', messageFor(error));
  $('#phone-plan').textContent = whatLabel(what);
  form.onsubmit = async (e) => {
    e.preventDefault();
    clearErrors(form);
    const phone = form.phone.value.trim();
    if (!isInternationalPhone(phone)) {
      fieldError(form, 'phone', 'Enter a valid phone number with country code, such as +1 415 555 0123.');
      return form.phone.focus();
    }
    const btn = form.querySelector('button[type=submit]');
    setBusy(btn, true);
    try {
      await goToCheckout(await startCheckout(what, phone));
    } catch (err) {
      if (err.field === 'phone') return fieldError(form, 'phone', messageFor(err));
      // Anything else isn't about the number: show it on the page.
      dialog.close();
      showCheckoutError(err);
      await refreshChangedPricing(err);
      if (err.code === 'OFFER_GONE' || err.code === 'OFFER_PAYING') loadOffers();
    } finally {
      setBusy(btn, false);
    }
  };
  $('#phone-cancel').onclick = () => dialog.close();
  dialog.showModal();
  form.phone.focus();
}

// ---- Custom plans ------------------------------------------------------------

// Open custom plans an admin made for this person, each with a Pay button.
async function loadOffers() {
  const box = $('#offers');
  if (!box) return;
  const { offers } = await api('/offers').catch(() => ({ offers: [] }));
  box.hidden = !offers.length;
  box.replaceChildren(
    ...offers.map((o) => {
      const card = document.createElement('div');
      card.className = 'offer';
      const main = document.createElement('div');
      main.className = 'o-main';
      const title = document.createElement('b');
      title.textContent = `Your custom ${PRODUCTS[o.product]?.name || 'product'} plan for ${o.days} days`;
      const sub = document.createElement('div');
      sub.className = 'muted';
      sub.textContent = `${formatMoney(o.amount, o.currency || PLAN_CURRENCY)} · prepaid, never renews · pay by ${fmtDate(o.expiresAt)}`;
      main.append(title, sub);
      if (o.note) {
        const note = document.createElement('p');
        note.className = 'o-note muted';
        note.textContent = o.note;
        main.append(note);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-block';
      btn.style.width = 'auto';
      btn.innerHTML = '<span class="spin" aria-hidden="true"></span><span></span>';
      btn.lastChild.textContent = `Pay ${formatMoney(o.amount, o.currency || PLAN_CURRENCY)}`;
      btn.onclick = () => buy({ offer: o.id, amount: o.amount, days: o.days }, btn);
      if (o.paying) {
        // A payment for it is still being confirmed: don't invite a second one.
        btn.disabled = true;
        btn.lastChild.textContent = 'Payment being confirmed…';
      }
      card.append(main, btn);
      return card;
    })
  );
  return offers;
}

// "Request a custom plan": the help form, set to Custom plan, ready to type.
function askCustom() {
  const form = $('#help-form');
  if (!form) return;
  showView('billing');
  form.kind.value = 'custom';
  if (!form.message.value.trim()) form.message.value = 'How many people, and for how long? ';
  $('#help').scrollIntoView({ behavior: 'smooth', block: 'center' });
  form.message.focus();
  form.message.setSelectionRange(form.message.value.length, form.message.value.length);
}

// Only the public ID crosses the DOM. Session tokens go directly to the
// selected extension through Chrome, never through discovery events or URLs.
const discoveredExtensions = new Set();
window.addEventListener('submit-later:extension', (event) => {
  if (typeof event.detail === 'string' && /^[a-p]{32}$/.test(event.detail)) {
    discoveredExtensions.add(event.detail);
  }
});

// Sign-in can involve two 15-second API calls; a ping just reads local storage.
function sendTo(id, msg, timeout = msg.type === 'signin' ? 35000 : 2500) {
  return new Promise((resolve) => {
    if (!globalThis.chrome?.runtime?.sendMessage) return resolve(null);
    const timer = setTimeout(() => resolve(null), timeout);
    try {
      chrome.runtime.sendMessage(id, msg, (res) => {
        clearTimeout(timer);
        resolve(chrome.runtime.lastError ? null : res || null);
      });
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

let extensionId = null;
const requestedExtensionId = /^[a-p]{32}$/.test(params.get('extension') || '') ? params.get('extension') : null;
const sameEmail = (a, b) => !!a && !!b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
async function findExtension() {
  window.dispatchEvent(new Event('submit-later:discover'));
  const ids = [...new Set([...discoveredExtensions, ...ACCOUNT.EXTENSION_IDS])];
  const replies = await Promise.all(ids.map(async (id) => ({ id, ping: await sendTo(id, { type: 'ping' }) })));
  const installed = replies.filter(({ ping }) => ping?.ok === true && ping.enabled !== false);
  // If more than one copy is installed, prefer the one already using this
  // account. Otherwise keep the chosen copy, then prefer a discovered build.
  // An extension-initiated login must return to that same installation. A URL
  // alone cannot add a recipient: it must also be discovered or a legacy ID.
  const selected = requestedExtensionId ? installed.find(({ id }) => id === requestedExtensionId)
    : installed.find(({ ping }) => sameEmail(ping.email, acct.user?.email))
      || installed.find(({ id }) => id === extensionId) || installed[0];
  extensionId = selected?.id || null;
  return selected?.ping || null;
}

async function toExtension(msg) {
  if (!extensionId) await findExtension();
  if (!extensionId) return null;
  // Never retry a sign-in token against another installation.
  const reply = await sendTo(extensionId, msg);
  if (!reply) extensionId = null;
  return reply;
}

function updateExtensionState(ping) {
  if (!ping) acct.ext = 'missing';
  else if (sameEmail(ping.email, acct.user?.email)) acct.ext = 'connected';
  else if (ping.email) {
    acct.ext = 'other';
    acct.extEmail = ping.email;
  } else acct.ext = 'ready';
  renderExt();
}

let extensionCheck = null;
let extensionConnecting = false;
function checkExtension({ quiet = false } = {}) {
  if (!acct.user || extensionConnecting) return Promise.resolve();
  if (extensionCheck) return extensionCheck;
  if (!quiet) {
    acct.ext = 'checking';
    renderExt();
  }
  extensionCheck = findExtension().then(updateExtensionState).finally(() => { extensionCheck = null; });
  return extensionCheck;
}

async function connectExtension(btn) {
  if (extensionConnecting) return;
  extensionConnecting = true;
  if (btn) setBusy(btn, true);
  try {
    if (extensionCheck) await extensionCheck;
    if (!await findExtension()) throw new Error('Extension not found');
    const { refreshToken } = await api('/auth/extension-session', { method: 'POST' });
    const res = await toExtension({ type: 'signin', refreshToken, user: acct.user });
    if (!res?.ok || !sameEmail(res.email, acct.user.email)) throw new Error('Sign-in not confirmed');
    updateExtensionState(res);
    toast('Extension connected. You can close this tab.');
  } catch (err) {
    updateExtensionState(await findExtension());
    toast(err instanceof ApiError ? messageFor(err) : "Couldn't reach the extension. Make sure it's installed and turned on.");
  } finally {
    extensionConnecting = false;
    if (btn) setBusy(btn, false);
  }
}

async function logout() {
  const s = session.get();
  await request('/auth/logout', { method: 'POST', body: { refreshToken: s?.refreshToken } }).catch(() => {});
  session.clear();
  location.href = 'login.html';
}

function initAccountUi() {
  document.addEventListener('sl:product-count', (event) => {
    const product = event.detail?.product;
    if (product === 'forms' || product === 'jobs') renderHubProductCount(product, event.detail?.count);
  });

  // Views
  addEventListener('hashchange', () => {
    const view = location.hash.slice(1);
    showView(view);
    if (view === 'forms' && window.formsModule) formsModule.init();
    if (view === 'scheduler' && window.schedulerModule) schedulerModule.init();
  });
  const _initView = location.hash.slice(1);
  showView(_initView);
  if (_initView === 'forms' && window.formsModule) formsModule.init();
  if (_initView === 'scheduler' && window.schedulerModule) schedulerModule.init();

  // User menu
  const btn = $('#um-btn');
  const pop = $('#um-pop');
  btn.onclick = (e) => {
    e.stopPropagation();
    pop.hidden = !pop.hidden;
    btn.setAttribute('aria-expanded', String(!pop.hidden));
  };
  pop.addEventListener('click', (e) => {
    if (e.target.closest('a')) {
      pop.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
    }
  });
  document.addEventListener('click', (e) => {
    if (!pop.hidden && !e.target.closest('.user-menu')) {
      pop.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !pop.hidden) {
      pop.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
      btn.focus();
    }
  });

  document.querySelectorAll('[data-logout]').forEach((b) => (b.onclick = logout));
  document.querySelectorAll('[data-buy]').forEach((b) => (b.onclick = () => buy(b.dataset.buy, b)));
  $('#ask-custom')?.addEventListener('click', askCustom);
  document.querySelectorAll('[data-connect]').forEach((b) => (b.onclick = () => connectExtension(b)));
  $('#ext-recheck').onclick = checkExtension;
  window.addEventListener('focus', () => checkExtension({ quiet: true }));
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkExtension({ quiet: true });
  });

  const resend = async (b) => {
    try {
      await api('/auth/resend-verification', { method: 'POST' });
      b.textContent = 'Sent!';
      b.disabled = true;
      toast(`Verification link sent to ${acct.user.email}`);
    } catch (err) {
      toast(messageFor(err));
    }
  };
  $('#resend').onclick = () => resend($('#resend'));
  document.querySelectorAll('[data-resend]').forEach((b) => (b.onclick = () => resend(b)));

  $('#change-pw').onclick = async () => {
    const b = $('#change-pw');
    try {
      await request('/auth/forgot', { method: 'POST', body: { email: acct.user.email } });
      b.textContent = 'Link sent';
      b.disabled = true;
      toast(`We emailed a link to ${acct.user.email} to set your password.`);
    } catch (err) {
      toast(messageFor(err));
    }
  };

  // Profile
  $('#profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    clearErrors(form);
    $('#pf-saved').hidden = true;
    const name = form.name.value.trim();
    const phone = form.phone.value.trim();
    const ok = [
      fieldError(form, 'name', name ? '' : 'Enter your name.'),
      fieldError(form, 'phone', !phone || isInternationalPhone(phone) ? '' : 'Include the country code, such as +1 415 555 0123.'),
    ].every(Boolean);
    if (!ok) return form.querySelector('.invalid input')?.focus();
    const b = form.querySelector('button[type=submit]');
    setBusy(b, true);
    try {
      const body = { name, phone };
      const { user } = await api('/me', { method: 'PATCH', body });
      acct.user = user;
      session.set({ ...session.get(), user });
      renderUser();
      $('#pf-saved').hidden = false;
      toast('Profile saved');
    } catch (err) {
      if (!(err.field && fieldError(form, err.field, err.message) === false)) toast(messageFor(err));
    } finally {
      setBusy(b, false);
    }
  });

  // Delete account
  const dialog = $('#delete-dialog');
  $('#delete-open').onclick = () => dialog.showModal();
  $('#delete-cancel').onclick = () => dialog.close();
  $('#delete-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    if (form.confirm.value.trim().toLowerCase() !== 'delete') {
      fieldError(form, 'confirm', 'Type DELETE to confirm.');
      return;
    }
    const b = form.querySelector('button[type=submit]');
    setBusy(b, true);
    try {
      await api('/me', { method: 'DELETE' });
      session.clear();
      location.href = 'index.html';
    } catch (err) {
      fieldError(form, 'confirm', messageFor(err));
      setBusy(b, false);
    }
  });
}

async function initAccount() {
  if (!session.get()) {
    location.replace(`login.html?next=${encodeURIComponent('account.html' + location.search + location.hash)}`);
    return;
  }
  await loadPlanCatalog();
  initAccountUi();
  const box = $('#page-notice');
  const pay = params.get('payment');
  const PAY_MSG = {
    success: ['ok', 'Payment received, thank you! Your plan is active and a receipt is on its way to your inbox.'],
    failed: ['bad', "The payment didn't go through and you haven't been charged. You can try again below."],
    cancelled: ['info', 'Payment cancelled. You can pick a plan whenever you are ready.'],
    pending: ['info', "Your bank is still confirming the payment. Your plan switches on by itself as soon as it does, and we'll email you."],
  };

  let me;
  try {
    me = await api('/me');
  } catch (err) {
    if (err.status === 401) return location.replace(`login.html?expired=1&next=${encodeURIComponent('account.html' + location.search + location.hash)}`);
    notice(box, err.code === 'NOT_CONFIGURED' ? 'info' : 'bad', messageFor(err));
    return;
  }
  acct.user = me.user;
  acct.plan = me.plan;
  session.set({ ...session.get(), user: me.user });
  // Theme: the account's choice wins; a first choice made here is saved to it.
  // Changes from the picker are saved to the account and the extension.
  if (globalThis.SLTheme) {
    if (me.user.prefs) SLTheme.adopt(me.user.prefs);
    else api('/me', { method: 'PATCH', body: { prefs: SLTheme.get() } }).catch(() => {});
    SLTheme.onChange((prefs) => {
      api('/me', { method: 'PATCH', body: { prefs } }).catch(() => {});
      if (acct.ext === 'connected') toExtension({ type: 'theme', ...prefs });
    });
  }
  // Shown once: a reload shouldn't repeat the message or reopen checkout.
  if (pay || params.get('buy') || params.get('custom')) history.replaceState(null, '', location.pathname + location.hash);
  if (PAY_MSG[pay]) {
    notice(box, ...PAY_MSG[pay]);
    if (!location.hash) showView(pay === 'success' ? 'invoices' : 'billing');
  } else {
    notice(box, '', '');
  }
  renderUser();
  renderPlan();
  renderProductPlans();
  renderExt();
  loadHubStats();

  if (PLANS[params.get('buy')] && pay !== 'success') {
    location.hash = 'billing';
    $(`[data-buy="${params.get('buy')}"]`)?.click();
  }

  api('/payments')
    .then(({ payments }) => renderPayments(payments))
    .catch(() => renderPayments([]));
  initHelp();
  loadOffers();
  if (params.get('custom') === '1') askCustom();

  await checkExtension();
  const connect = params.get('connect');
  if (connect === '1' || connect === 'auto') {
    // A refresh must not silently reconnect after the user signs out later.
    const clean = new URL(location.href);
    clean.searchParams.delete('connect');
    history.replaceState(null, '', clean.pathname + clean.search + clean.hash);
    if (acct.ext === 'ready' || (connect === '1' && acct.ext === 'other')) {
      if (connect === '1') showView('extension');
      await connectExtension($('#ext-connect'));
    }
  }
}

// ---- Need help? (support requests) -----------------------------------------

const HELP_KINDS = { extend: 'Extend my plan', refund: 'Refund', problem: "Something isn't working", custom: 'Custom plan', other: 'Other' };

async function renderHelp() {
  const list = $('#help-list');
  if (!list) return;
  const { requests } = await api('/requests').catch(() => ({ requests: [] }));
  list.replaceChildren(
    ...requests.map((r) => {
      const li = document.createElement('li');
      const top = document.createElement('div');
      const b = document.createElement('b');
      b.textContent = HELP_KINDS[r.kind] || r.kind;
      top.append(b, ` · ${r.status === 'open' ? 'Open' : 'Answered'} · ${fmtDate(r.createdAt)}`);
      const msg = document.createElement('div');
      msg.className = 'muted';
      msg.textContent = r.message;
      li.append(top, msg);
      if (r.reply) {
        const rep = document.createElement('div');
        rep.className = 'reply';
        rep.textContent = r.reply;
        li.append(rep);
      }
      return li;
    })
  );
}

function initHelp() {
  const form = $('#help-form');
  if (!form) return;
  renderHelp();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors(form);
    const message = form.message.value.trim();
    if (message.length < 5) return fieldError(form, 'message', 'Tell us a little more.');
    const btn = form.querySelector('button[type=submit]');
    setBusy(btn, true);
    try {
      await api('/requests', { method: 'POST', body: { kind: form.kind.value, message } });
      form.reset();
      toast("Request sent. We'll reply here and by email.");
      renderHelp();
    } catch (err) {
      if (err.field) fieldError(form, err.field, err.message);
      else toast(err.message);
    } finally {
      setBusy(btn, false);
    }
  });
}

// ---- Start -----------------------------------------------------------------

initPasswordToggles();
({
  signup: initSignup,
  login: initLogin,
  forgot: initForgot,
  reset: initReset,
  verify: initVerify,
  account: initAccount,
})[document.body.dataset.page]?.();
