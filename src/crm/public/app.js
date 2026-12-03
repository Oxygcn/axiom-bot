// Панель axiom: без фреймворков и сборки. Данные — из /api, действия — через очередь команд бота.
const $ = (sel, root = document) => root.querySelector(sel);

const state = {
  page: 'overview',
  overview: null,
  online: false,
  halted: false,
  positions: { tab: 'open' },
  trades: { q: '', side: '', strategy: '', days: 0, offset: 0 },
  devs: { q: '', cls: 'all', sort: 'recent', offset: 0 },
};

const PAGES = {
  overview: { title: 'Обзор', render: renderOverview },
  positions: { title: 'Позиции', render: renderPositions },
  trades: { title: 'Сделки', render: renderTrades },
  signals: { title: 'Сигналы', render: renderSignals },
  devs: { title: 'Девы', render: renderDevs },
  narratives: { title: 'Нарративы', render: renderNarratives },
  settings: { title: 'Настройки', render: renderSettings },
};

let autoTimer = null;
let chromeTimer = null;
let debounceTimer = null;
let pageSeq = 0;
let enterTimer = null;

// ---- Утилиты ----------------------------------------------------------------

const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
const num = (v, d = 2) => isNum(v) ? Number(v).toFixed(d) : '—';
const signed = (v, d = 4) => isNum(v) ? `${Number(v) > 0 ? '+' : ''}${Number(v).toFixed(d)}` : '—';
const sol = (v, d = 4) => isNum(v) ? `${Number(v).toFixed(d)} SOL` : '—';
const pct = (v) => isNum(v) ? `${Number(v) > 0 ? '+' : ''}${Number(v).toFixed(1)}%` : '—';
const tone = (v) => Number(v) > 0 ? 'is-good' : Number(v) < 0 ? 'is-bad' : 'is-flat';
const shortAddr = (a) => a && a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : (a ?? '—');
const price = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n === 0) return '—';
  if (n >= 100) return n.toFixed(1);
  if (n >= 1) return n.toFixed(3);
  if (n >= 0.001) return n.toFixed(5);
  return n.toExponential(2);
};
const clock = (t) => t ? new Date(t).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—';
const dayTime = (t) => t ? new Date(t).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
const dayLabel = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;

function ago(t) {
  if (!t) return '—';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 10) return 'только что';
  if (s < 60) return `${s} с назад`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} мин назад`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} ч назад`;
  return `${Math.floor(h / 24)} дн назад`;
}

function option(value, label, current) {
  return `<option value="${esc(value)}"${String(current) === String(value) ? ' selected' : ''}>${esc(label)}</option>`;
}

function pageHead(title, desc, actions = '') {
  return `<div class="oxy-page-head">
    <div class="oxy-page-head__text">
      <h1 class="oxy-page-head__title">${esc(title)}</h1>
      ${desc ? `<span class="oxy-page-head__desc">${desc}</span>` : ''}
    </div>
    ${actions ? `<div class="oxy-page-head__actions">${actions}</div>` : ''}
  </div>`;
}

function empty(title, desc, action = '') {
  return `<div class="oxy-empty">
    <span class="oxy-empty__icon">${icon('inbox')}</span>
    <span class="oxy-empty__title">${esc(title)}</span>
    <span class="oxy-empty__desc">${esc(desc)}</span>
    ${action}
  </div>`;
}

function skeletonPage() {
  return `<div class="stack">
    <div class="skeleton-card oxy-card">
      <div class="skeleton-line oxy-skeleton skeleton-line--narrow"></div>
      <div class="skeleton-line oxy-skeleton skeleton-line--wide"></div>
    </div>
    <div class="grid-kpi">
      ${[0, 1, 2, 3].map(() => `<div class="oxy-metric"><div class="skeleton-line oxy-skeleton skeleton-line--narrow"></div><div class="skeleton-line oxy-skeleton skeleton-line--wide"></div></div>`).join('')}
    </div>
    <div class="oxy-card"><div class="skeleton-card"><div class="skeleton-line oxy-skeleton skeleton-line--wide"></div><div class="skeleton-block oxy-skeleton"></div></div></div>
  </div>`;
}

// ---- Сеть и хром -------------------------------------------------------------

async function api(path, opts = {}) {
  const init = { ...opts, headers: { ...(opts.headers ?? {}) } };
  if (opts.body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  const res = await fetch('/api' + path, init);
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try { message = (await res.json()).error ?? message; } catch { /* не JSON */ }
    throw new Error(message);
  }
  return res.json();
}

async function queue(cmd, arg) {
  const res = await api('/control', { method: 'POST', body: { cmd, arg } });
  return res.queued;
}

function toast(title, desc = '') {
  const host = $('#toasts');
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = `<div class="toast__title">${esc(title)}</div>${desc ? `<div class="toast__desc">${esc(desc)}</div>` : ''}`;
  host.append(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity 180ms'; setTimeout(() => el.remove(), 200); }, 4200);
}

function setBeat(online, at) {
  const beatDot = $('#beat .dot'); if (!beatDot) return;
  beatDot.className = 'dot ' + (online ? 'dot--on' : 'dot--idle');
  $('#beatText').textContent = online ? `на связи · ${clock(at)}` : (at ? `офлайн · ${clock(at)}` : 'нет данных');
  const chip = $('#botChip');
  if (chip) {
    $('.dot', chip).className = 'dot ' + (online ? 'dot--on' : 'dot--idle');
    $('.bot-chip__title', chip).textContent = online ? 'бот на связи' : 'бот офлайн';
    $('.bot-chip__sub', chip).textContent = online ? 'снимок каждые 2 с' : 'данные из файлов';
  }
}

function setHalt(halted) {
  state.halted = !!halted;
  const btn = $('#haltBtn');
  btn.className = 'oxy-btn oxy-btn--sm ' + (halted ? 'oxy-btn--secondary' : 'oxy-btn--danger');
  btn.innerHTML = icon(halted ? 'play' : 'pause') + `<span id="haltText">${halted ? 'Продолжить' : 'Стоп'}</span>`;
  btn.setAttribute('aria-label', halted ? 'Возобновить торговлю' : 'Остановить новые входы');
}

function applyOverview(o) {
  state.overview = o;
  state.online = !!o.online;
  state.halted = !!o.halted;
  setBeat(o.online, o.statusAt);
  setHalt(o.halted);
  $('#navPositions').textContent = o.openCount ? String(o.openCount) : '';
  $('#navDevs').textContent = o.counts?.devs ? String(o.counts.devs) : '';
}

async function syncChrome() {
  try { applyOverview(await api('/overview')); } catch { /* панель живёт и без последнего снимка */ }
}

// ---- Оверлеи ----------------------------------------------------------------

let lastFocus = null;

function openOverlay(id) {
  const el = document.getElementById(id);
  lastFocus = document.activeElement;
  el.classList.add('is-open');
  el.setAttribute('aria-hidden', 'false');
  setTimeout(() => { el.querySelector('button, [href], input, select, textarea')?.focus(); }, 40);
}

function closeOverlay(id) {
  const el = document.getElementById(id);
  el.classList.remove('is-open');
  el.setAttribute('aria-hidden', 'true');
  if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  lastFocus = null;
}

// ---- Роутер -----------------------------------------------------------------

function stopAuto() {
  if (autoTimer) clearInterval(autoTimer);
  autoTimer = null;
}

function startAuto() {
  stopAuto();
  autoTimer = setInterval(() => {
    if (document.hidden) return;
    if (document.querySelector('.oxy-overlay.is-open')) return;
    const def = PAGES[state.page];
    if (def) def.render($('#view')).catch(() => {});
  }, 5000);
}

async function render() {
  const hash = location.hash.replace(/^#\/?/, '');
  state.page = PAGES[hash] ? hash : 'overview';
  document.querySelectorAll('[data-page]').forEach(a => {
    if (a.dataset.page === state.page) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  const def = PAGES[state.page];
  $('#pageTitle').textContent = def.title;
  stopAuto();
  closeOverlay('drawer');
  closeSidebar();
  const seq = ++pageSeq;
  const view = $('#view');
  view.classList.remove('view-enter');
  clearTimeout(enterTimer);
  view.innerHTML = skeletonPage();
  view.classList.add('view-enter');
  window.scrollTo(0, 0);
  try {
    await def.render(view);
  } catch (e) {
    if (seq !== pageSeq) return;
    view.innerHTML = `<div class="oxy-card">${empty('Не удалось загрузить', e.message, `<button class="oxy-btn oxy-btn--sm oxy-btn--secondary" data-action="refresh">Повторить</button>`)}</div>`;
    return;
  } finally {
    clearTimeout(enterTimer);
    enterTimer = setTimeout(() => view.classList.remove('view-enter'), 1200);
  }
  if (seq === pageSeq && (state.page === 'overview' || state.page === 'positions')) startAuto();
}

// ---- Обзор -----------------------------------------------------------------

function metric(label, value, unit, sub, valueTone = '') {
  return `<div class="oxy-metric">
    <span class="oxy-metric__label">${esc(label)}</span>
    <div class="oxy-metric__row">
      <span class="oxy-metric__value ${valueTone}">${esc(value)}</span>
      ${unit ? `<span class="oxy-metric__unit">${esc(unit)}</span>` : ''}
    </div>
    <span class="metric__sub">${sub}</span>
  </div>`;
}

function statusNotice(o) {
  if (!o.online) {
    return `<div class="notice">
      ${icon('alert')}
      <div class="notice__body">
        <div class="notice__title">Бот не запущен</div>
        <div>Показываю последнее, что записано в файлы${o.statusAt ? ` · снимок ${clock(o.statusAt)}` : ''}.</div>
        <div class="notice__hint">Запуск: <code>npm run paper</code> или <code>npm run live</code>. Панель читает файлы, бот может работать рядом.</div>
      </div>
    </div>`;
  }
  if (o.hardStop) {
    return `<div class="notice notice--danger">
      ${icon('alert')}
      <div class="notice__body">
        <div class="notice__title">Жёсткий стоп</div>
        <div>Депо просело ниже порога maxDrawdownPct. Новые входы заблокированы до ручного возобновления.</div>
      </div>
      <button class="oxy-btn oxy-btn--sm oxy-btn--primary" data-action="resume">Возобновить</button>
    </div>`;
  }
  if (o.halted) {
    return `<div class="notice notice--warn">
      ${icon('pause')}
      <div class="notice__body">
        <div class="notice__title">Входы остановлены</div>
        <div>Новые позиции не открываются. Открытые позиции продолжают вестись.</div>
      </div>
      <button class="oxy-btn oxy-btn--sm oxy-btn--primary" data-action="resume">Возобновить</button>
    </div>`;
  }
  if (o.pauseUntil > Date.now()) {
    return `<div class="notice notice--warn">
      ${icon('pause')}
      <div class="notice__body">
        <div class="notice__title">Пауза после серии минусов</div>
        <div>Бот сам вернётся к входу в ${clock(o.pauseUntil)}.</div>
      </div>
    </div>`;
  }
  return '';
}

function openPositionsTable(o) {
  if (!o.openPositions.length) return empty('Открытых позиций нет', 'Бот откроет первую, когда сигнал пройдёт фильтры и подтверждение.');
  const rows = o.openPositions.slice(0, 6).map(p => `<tr>
    <td class="is-primary">${esc(p.symbol)}<span class="sub">${esc(p.strategy)}${p.planLabel ? ` · ${esc(p.planLabel)}` : ''}</span></td>
    <td class="is-num">${price(p.entryPrice)}</td>
    <td class="is-num">x${num(p.x, 2)}</td>
    <td>${healthCell(p.health)}</td>
    <td class="is-num">${sol(p.valueSol)}</td>
    <td class="is-num"><span class="${tone(p.pnlSol)}">${signed(p.pnlSol)}</span></td>
  </tr>`).join('');
  return `<div class="oxy-table-wrap"><table class="oxy-table oxy-table--dense">
    <thead><tr><th>Монета</th><th class="is-num">Вход</th><th class="is-num">x</th><th>Health</th><th class="is-num">Позиция</th><th class="is-num">PnL</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

function recentTradesTable(o) {
  if (!o.recentTrades.length) return empty('Сделок ещё нет', 'Первая запись появится в data/trades.jsonl после входа.');
  const rows = o.recentTrades.map(t => `<tr>
    <td class="mono">${dayTime(t.t)}</td>
    <td>${sideBadge(t.side)}</td>
    <td class="is-primary">${esc(t.symbol || '?')}</td>
    <td>${esc(t.strategy ?? 'momentum')}</td>
    <td class="is-num">${num(t.sol, 4)}</td>
    <td class="is-num">${isNum(t.pnl) ? `<span class="${tone(t.pnl)}">${signed(t.pnl)}</span>` : '—'}</td>
  </tr>`).join('');
  return `<div class="oxy-table-wrap"><table class="oxy-table oxy-table--dense">
    <thead><tr><th>Время</th><th>Сторона</th><th>Монета</th><th>Стратегия</th><th class="is-num">SOL</th><th class="is-num">PnL</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

function strategiesTable(o) {
  if (!o.byStrategy.length) return empty('Нет данных по стратегиям', 'Таблица соберётся из trades.jsonl, когда появятся первые сделки.');
  const rows = o.byStrategy.map(s => `<tr>
    <td class="is-primary">${esc(s.strategy)}</td>
    <td class="is-num">${s.buys}</td>
    <td class="is-num">${s.closed}</td>
    <td class="is-num">${s.closed ? `${num(s.winrate, 0)}%` : '—'}</td>
    <td class="is-num"><span class="${tone(s.pnl)}">${signed(s.pnl)}</span></td>
  </tr>`).join('');
  return `<div class="oxy-table-wrap"><table class="oxy-table oxy-table--dense">
    <thead><tr><th>Стратегия</th><th class="is-num">Входы</th><th class="is-num">Закрыто</th><th class="is-num">WR</th><th class="is-num">PnL</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

function chartCard(o) {
  const max = Math.max(0.000001, ...o.byDay.map(d => Math.abs(d.pnl)));
  const sum = o.byDay.reduce((a, d) => a + d.pnl, 0);
  const empty = o.byDay.every(d => !d.trades);
  const bars = o.byDay.map((d, i) => {
    const h = Math.max(2, Math.round(Math.abs(d.pnl) / max * 100));
    return `<div class="chart__col" title="${d.day}: ${signed(d.pnl, 4)} SOL, ${d.trades} закрытых">
      <div class="chart__up">${d.pnl > 0 ? `<i class="chart__bar chart__bar--pos" style="height:${h}%;--i:${i}"></i>` : ''}</div>
      <div class="chart__down">${d.pnl < 0 ? `<i class="chart__bar chart__bar--neg" style="height:${h}%;--i:${i}"></i>` : ''}</div>
      <span class="chart__label">${dayLabel(d.day)}</span>
    </div>`;
  }).join('');
  return `<div class="oxy-card">
    <div class="section-head"><span class="section-head__title">PnL по дням</span><span class="section-head__meta">14 дней · <span class="${tone(sum)}">${signed(sum)} SOL</span></span></div>
    <div class="chart">
      ${bars}
      ${empty ? '<span class="chart__hint"><span>за 14 дней закрытых сделок нет</span></span>' : ''}
    </div>
  </div>`;
}

function healthCell(h) {
  if (!isNum(h)) return '<span class="is-flat">—</span>';
  const v = Math.max(0, Math.min(100, Number(h)));
  const cls = v >= 70 ? 'good' : v >= 40 ? 'mid' : 'weak';
  return `<span class="health" title="health ${v} из 100"><span class="health__track"><span class="health__fill health__fill--${cls}" style="width:${v}%"></span></span><span class="health__num">${v}</span></span>`;
}

function sideBadge(side) {
  const label = side === 'buy' ? 'buy' : side === 'sell' ? 'sell' : 'add';
  return `<span class="oxy-badge side side--${label}"><span class="oxy-badge__dot"></span>${label}</span>`;
}

async function renderOverview(view) {
  const o = await api('/overview');
  applyOverview(o);
  const stats = o.stats;
  view.innerHTML = `
    ${pageHead('Обзор', `${o.mode} · ${o.online ? `бот на связи, снимок ${clock(o.statusAt)}` : 'бот офлайн, данные из файлов'}`,
      `<a class="oxy-btn oxy-btn--sm oxy-btn--secondary" href="/api/export/trades.csv">${icon('download')}CSV сделок</a>`)}
    <div class="stack">
      ${statusNotice(o)}
      <section class="grid-kpi">
        ${metric('equity', num(o.equity, 4), 'SOL', `баланс ${num(o.balance, 4)} SOL · ${o.equityIsLive ? 'live' : 'оценка по входу'}`)}
        ${metric('pnl за день', `${o.dayPnlPct > 0 ? '+' : ''}${num(o.dayPnlPct, 2)}`, '%', `старт дня ${num(o.dayStartBalance, 4)} SOL`, tone(o.dayPnlPct))}
        ${metric('pnl всего', signed(stats.pnl), 'SOL', `${stats.closed} закрытых · WR ${num(stats.winrate, 0)}%`, tone(stats.pnl))}
        ${metric('комиссии', num(o.feesSol, 4), 'SOL', `${stats.buys + stats.adds} входов · PF ${Number.isFinite(stats.profitFactor) ? num(stats.profitFactor, 2) : '∞'}`)}
      </section>
      <div class="grid-2">
        <div class="stack">
          <div class="oxy-card">
            <div class="section-head">
              <span class="section-head__title">Открытые позиции</span>
              <a class="oxy-btn oxy-btn--sm oxy-btn--ghost" href="#/positions">Все</a>
            </div>
            ${openPositionsTable(o)}
          </div>
          <div class="oxy-card">
            <div class="section-head">
              <span class="section-head__title">Последние сделки</span>
              <a class="oxy-btn oxy-btn--sm oxy-btn--ghost" href="#/trades">Журнал</a>
            </div>
            ${recentTradesTable(o)}
          </div>
        </div>
        <div class="stack">
          <div class="oxy-card">
            <div class="section-head"><span class="section-head__title">Стратегии</span><span class="section-head__meta">${o.counts.tradesTotal} записей</span></div>
            ${strategiesTable(o)}
          </div>
          ${chartCard(o)}
        </div>
      </div>
    </div>`;
}

// ---- Позиции ----------------------------------------------------------------

async function renderPositions(view) {
  const [open, closed] = await Promise.all([
    api('/positions?scope=open'),
    api('/positions?scope=closed&limit=200'),
  ]);
  const tab = state.positions.tab;
  const openRows = open.items;
  const closedRows = closed.items;

  const tabs = `<div class="oxy-tabs" role="tablist">
    <button class="oxy-tab" role="tab" data-action="pos-tab" data-tab="open" aria-selected="${tab === 'open'}">Открытые · ${openRows.length}</button>
    <button class="oxy-tab" role="tab" data-action="pos-tab" data-tab="closed" aria-selected="${tab === 'closed'}">Закрытые · ${closedRows.length}</button>
  </div>`;

  let body = '';
  if (tab === 'open') {
    body = open.online
      ? openTable(openRows)
      : `<div class="notice">${icon('alert')}<div class="notice__body"><div class="notice__title">Нет live-статуса</div><div>Цены и health появятся, когда бот запустится и начнёт писать data/status.json.</div></div></div>${openTable(openRows)}`;
  } else {
    body = closedTable(closedRows);
  }

  view.innerHTML = `${pageHead('Позиции', `${openRows.length} открыто · ${closedRows.length} закрыто · ${sol(openRows.reduce((a, p) => a + (p.valueSol ?? 0), 0))} в работе`, '')}
    <div class="stack">${tabs}${body}</div>`;
}

function openTable(items) {
  if (!items.length) return `<div class="oxy-card">${empty('Открытых позиций нет', 'Бот держит слоты свободными, пока не появится сигнал с достаточным score.')}</div>`;
  const rows = items.map(p => `<tr>
    <td class="is-primary">${esc(p.symbol)}<span class="sub">${esc(p.strategy)}${p.adds ? ` · докупок ${p.adds}` : ''}${p.planLabel ? ` · ${esc(p.planLabel)}` : ''}</span></td>
    <td class="is-num">${price(p.entryPrice)}<span class="sub">${sol(p.investedSol)}</span></td>
    <td class="is-num">${price(p.price)}</td>
    <td class="is-num">x${num(p.x, 2)}<span class="sub">пик x${num(p.peakX, 2)}</span></td>
    <td>${healthCell(p.health)}</td>
    <td class="is-num">${sol(p.valueSol)}<span class="sub">${p.remainingPct < 100 ? `осталось ${num(p.remainingPct, 0)}%` : 'полная'}</span></td>
    <td class="is-num"><span class="${tone(p.pnlSol)}">${signed(p.pnlSol)}</span><span class="sub ${tone(p.pnlPct)}">${pct(p.pnlPct)}</span></td>
    <td>${ago(p.openedAt)}</td>
    <td class="actions">
      <button class="oxy-btn oxy-btn--sm oxy-btn--secondary row-btn" data-action="close-position"
        data-mint="${esc(p.mint)}" data-symbol="${esc(p.symbol)}" data-pct="${num(p.remainingPct, 0)}" data-value="${num(p.valueSol, 4)}"
        ${p.stale ? 'disabled title="Нет цены для продажи"' : ''}>Закрыть</button>
    </td>
  </tr>`).join('');
  return `<div class="oxy-card"><div class="oxy-table-wrap"><table class="oxy-table">
    <thead><tr><th>Монета</th><th class="is-num">Вход</th><th class="is-num">Цена</th><th class="is-num">x</th><th>Health</th><th class="is-num">Позиция</th><th class="is-num">PnL</th><th>Возраст</th><th></th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div></div>`;
}

function closedTable(items) {
  if (!items.length) return `<div class="oxy-card">${empty('Закрытых позиций нет', 'История появится в data/positions.json после первого выхода.')}</div>`;
  const rows = items.map(p => `<tr>
    <td class="is-primary">${esc(p.symbol || '?')}<span class="sub">${esc(p.strategy ?? 'momentum')}</span></td>
    <td>${dayTime(p.openedAt)}</td>
    <td>${p.closedAt ? dayTime(p.closedAt) : '—'}</td>
    <td class="oxy-truncate" style="max-width:220px" title="${esc(p.closeReason ?? '')}">${esc(p.closeReason ?? '—')}</td>
    <td class="is-num">${sol(p.invested)}</td>
    <td class="is-num">${sol(p.realizedSol)}</td>
    <td class="is-num"><span class="${tone(p.pnl)}">${signed(p.pnl)}</span><span class="sub ${tone(p.pnlPct)}">${pct(p.pnlPct)}</span></td>
  </tr>`).join('');
  return `<div class="oxy-card"><div class="oxy-table-wrap"><table class="oxy-table">
    <thead><tr><th>Монета</th><th>Открыта</th><th>Закрыта</th><th>Причина</th><th class="is-num">Вложено</th><th class="is-num">Получено</th><th class="is-num">PnL</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div></div>`;
}

// ---- Сделки -----------------------------------------------------------------

const STRATEGIES = [['', 'Все стратегии'], ['momentum', 'momentum'], ['early', 'early'], ['dev', 'dev'], ['narrative', 'narrative']];
const PERIODS = [['0', 'Всё время'], ['1', '24 часа'], ['7', '7 дней'], ['30', '30 дней']];

async function renderTrades(view) {
  const s = state.trades;
  view.innerHTML = `${pageHead('Сделки', 'Журнал входов, докупок и выходов из data/trades.jsonl', '')}
    <div class="filters">
      <div class="oxy-input-wrap">${icon('search')}<input class="oxy-input" data-field="trades.q" value="${esc(s.q)}" placeholder="Тикер, mint или причина" aria-label="Поиск по сделкам"></div>
      <div class="oxy-segmented">
        ${[['', 'Все'], ['buy', 'Покупки'], ['sell', 'Продажи'], ['add', 'Докупки']].map(([v, l]) => `<button class="oxy-segmented__opt" data-action="trades-side" data-side="${v}" aria-pressed="${s.side === v}">${l}</button>`).join('')}
      </div>
      <select class="oxy-select" data-field="trades.strategy" aria-label="Стратегия">${STRATEGIES.map(([v, l]) => option(v, l, s.strategy)).join('')}</select>
      <select class="oxy-select" data-field="trades.days" aria-label="Период">${PERIODS.map(([v, l]) => option(v, l, s.days)).join('')}</select>
      <span class="filters__spacer"></span>
      <a class="oxy-btn oxy-btn--sm oxy-btn--secondary" href="/api/export/trades.csv">${icon('download')}CSV</a>
    </div>
    <div id="tradesHost"><div class="oxy-card"><div class="skeleton-card"><div class="skeleton-block oxy-skeleton"></div></div></div></div>`;
  await refreshTrades();
}

async function refreshTrades() {
  const s = state.trades;
  const qs = new URLSearchParams({ limit: '100', offset: String(s.offset) });
  if (s.side) qs.set('side', s.side);
  if (s.strategy) qs.set('strategy', s.strategy);
  if (s.q.trim()) qs.set('q', s.q.trim());
  if (s.days) qs.set('days', String(s.days));
  const data = await api('/trades?' + qs);
  const host = $('#tradesHost');
  if (!host) return;
  const rows = data.items.map(t => `<tr>
    <td class="mono">${dayTime(t.t)}</td>
    <td>${sideBadge(t.side)}</td>
    <td class="is-primary">${esc(t.symbol || '?')}<span class="sub mono">${shortAddr(t.mint)}</span></td>
    <td>${esc(t.strategy ?? 'momentum')}</td>
    <td class="is-num">${num(t.sol, 4)}</td>
    <td class="is-num mono">${price(t.price)}</td>
    <td class="is-num">${isNum(t.pnl) ? `<span class="${tone(t.pnl)}">${signed(t.pnl)}</span>` : '—'}</td>
    <td class="oxy-truncate" style="max-width:260px" title="${esc(t.reason ?? '')}">${esc(t.reason ?? '—')}</td>
  </tr>`).join('');
  host.innerHTML = `<div class="oxy-card">
    ${data.items.length ? `<div class="oxy-table-wrap"><table class="oxy-table">
      <thead><tr><th>Время</th><th>Сторона</th><th>Монета</th><th>Стратегия</th><th class="is-num">SOL</th><th class="is-num">Цена</th><th class="is-num">PnL</th><th>Причина</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>${pager(data, 'trades')}`
    : empty('Ничего не найдено', 'Измени фильтры или период: журнал пишется только при сделках.')}
  </div>`;
}

// ---- Сигналы ----------------------------------------------------------------

async function renderSignals(view) {
  const data = await api('/signals?limit=200');
  const rows = data.items.map(s => `<tr>
    <td class="mono">${dayTime(s.t)}</td>
    <td class="is-primary">${esc(s.symbol || '?')}</td>
    <td class="is-num"><span class="oxy-badge ${s.score >= 65 ? 'oxy-badge--solid' : ''}">${num(s.score, 0)}</span></td>
    <td>${esc(s.strategy ?? 'momentum')}</td>
    <td class="is-num mono">${price(s.price)}</td>
    <td class="oxy-truncate" style="max-width:420px" title="${esc((s.reasons ?? []).join(', '))}">${esc((s.reasons ?? []).join(' · ') || '—')}</td>
  </tr>`).join('');
  view.innerHTML = `${pageHead('Сигналы', `${data.items.length} последних записей из data/signals.jsonl`, '')}
    <div class="oxy-card">${data.items.length ? `<div class="oxy-table-wrap"><table class="oxy-table">
      <thead><tr><th>Время</th><th>Монета</th><th class="is-num">Score</th><th>Стратегия</th><th class="is-num">Цена</th><th>Причины</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>` : empty('Сигналов пока нет', 'Бот пишет сигнал, когда токен прошёл фильтры и подтверждение, но ещё не куплен.')}</div>`;
}

// ---- Девы -------------------------------------------------------------------

const DEV_SORTS = [
  ['recent', 'Последний запуск'], ['launches', 'Запусков'], ['launches24h', 'За 24 часа'],
  ['success', 'Успехов'], ['rate', 'Доля успеха'], ['bestMcap', 'Лучший mcap'], ['peak', 'Медианный пик'], ['rugs', 'Рагов'],
];
const CLASS_LABEL = { white: 'white', black: 'black', good: 'good', bad: 'bad', serial: 'serial', unknown: 'unknown' };
const CLASS_TONE = { white: 'success', good: 'success', black: 'danger', bad: 'danger', serial: 'warning' };

function classBadge(cls) {
  const t = CLASS_TONE[cls];
  return `<span class="oxy-badge ${t ? `oxy-badge--${t}` : ''}">${esc(CLASS_LABEL[cls] ?? cls)}</span>`;
}

function devChips(data) {
  const items = [
    ['all', 'Все', data.counts.all], ['good', 'good', data.counts.good], ['bad', 'bad', data.counts.bad],
    ['serial', 'serial', data.counts.serial], ['white', 'white', data.counts.white],
    ['black', 'black', data.counts.black], ['unknown', 'unknown', data.counts.unknown ?? 0],
  ];
  return items.map(([k, l, n]) => `<button class="chip" data-action="devs-cls" data-cls="${k}" aria-pressed="${state.devs.cls === k}">${l}<span class="chip__count">${n ?? 0}</span></button>`).join('');
}

function devTable(data) {
  if (!data.items.length) return empty('Никого не нашли', 'Попробуй другой запрос или сбрось фильтр класса.');
  const rows = data.items.map(r => `<tr class="rowlink" data-dev="${esc(r.addr)}" tabindex="0">
    <td class="is-primary mono">${shortAddr(r.addr)}<span class="sub">${esc(r.symbols || '—')}</span></td>
    <td>${classBadge(r.cls)}</td>
    <td class="is-num">${r.launches}</td>
    <td class="is-num">${r.success}/${r.finished}</td>
    <td class="is-num">${r.rugs || '—'}</td>
    <td class="is-num">${r.launches24h || '—'}</td>
    <td class="is-num">${r.finished ? `${num(r.rate * 100, 0)}%` : '—'}</td>
    <td class="is-num">${num(r.bestMcap, 0)}</td>
    <td class="is-num">${r.medianPeakX ? `x${num(r.medianPeakX, 2)}` : '—'}</td>
    <td>${ago(r.lastSeen)}</td>
    <td>${r.note || r.tags.length ? `<span class="tag" title="${esc(r.note)}">${r.tags.length ? esc(r.tags[0]) : 'заметка'}</span>` : ''}</td>
  </tr>`).join('');
  return `<div class="oxy-table-wrap"><table class="oxy-table oxy-table--dense">
    <thead><tr><th>Адрес</th><th>Класс</th><th class="is-num">Запусков</th><th class="is-num">Успехи</th><th class="is-num">Rug</th><th class="is-num">24ч</th><th class="is-num">%</th><th class="is-num">Лучший</th><th class="is-num">Пик</th><th>Последний</th><th></th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>${pager(data, 'devs')}`;
}

async function renderDevs(view) {
  const s = state.devs;
  const data = await api('/devs?' + devQuery());
  view.innerHTML = `${pageHead('Девы', 'Репутация deployer-кошельков, заметки и ручные списки. Класс считается по истории в data/devs.json.', '')}
    <div class="stack">
      <div class="filters">
        <div class="oxy-input-wrap">${icon('search')}<input class="oxy-input" data-field="devs.q" value="${esc(s.q)}" placeholder="Адрес, тикер или заметка" aria-label="Поиск дева"></div>
        <select class="oxy-select" data-field="devs.sort" aria-label="Сортировка">${DEV_SORTS.map(([v, l]) => option(v, l, s.sort)).join('')}</select>
        <span class="filters__spacer"></span>
        <span class="oxy-card__desc" id="devTotal">${data.total} совпадений</span>
      </div>
      <div class="chips" id="devChips">${devChips(data)}</div>
      <div class="oxy-card" id="devHost">${devTable(data)}</div>
    </div>`;
}

function devQuery() {
  const s = state.devs;
  const qs = new URLSearchParams({ limit: '50', offset: String(s.offset), sort: s.sort });
  if (s.q.trim()) qs.set('q', s.q.trim());
  if (s.cls !== 'all') qs.set('cls', s.cls);
  return qs;
}

async function refreshDevs() {
  const data = await api('/devs?' + devQuery());
  const host = $('#devHost');
  if (!host) return;
  host.innerHTML = devTable(data);
  const total = $('#devTotal');
  if (total) total.textContent = `${data.total} совпадений`;
  const chips = $('#devChips');
  if (chips) chips.innerHTML = devChips(data);
}

async function openDev(addr) {
  let d;
  try { d = await api(`/devs/${addr}`); }
  catch (e) { toast('Не удалось открыть дева', e.message); return; }
  const st = d.stat;
  const cls = d.blacklisted ? 'black' : d.whitelisted ? 'white' : (st?.cls ?? 'unknown');
  const last = d.tokens[0]?.last ?? 0;
  $('#drawerContent').innerHTML = `
    <div class="drawer__head">
      <div>
        <div class="drawer__title"><span class="drawer__addr">${esc(addr)}</span>${classBadge(cls)}</div>
        <div class="drawer__sub">${d.tokens.length} токенов · последний запуск ${ago(last)}</div>
      </div>
      <button class="oxy-btn oxy-btn--ghost oxy-btn--icon oxy-btn--sm" data-close="drawer" aria-label="Закрыть">${icon('x')}</button>
    </div>
    <div class="drawer__body">
      <div class="drawer__block">
        <span class="drawer__label">История</span>
        ${statGrid(st)}
      </div>
      <div class="drawer__block">
        <span class="drawer__label">Ручной список</span>
        <div class="drawer__actions">
          <button class="oxy-btn oxy-btn--sm ${cls === 'white' ? 'oxy-btn--primary' : 'oxy-btn--secondary'}" data-action="dev-class" data-cls="white">Белый</button>
          <button class="oxy-btn oxy-btn--sm ${cls === 'black' ? 'oxy-btn--primary' : 'oxy-btn--secondary'}" data-action="dev-class" data-cls="black">Чёрный</button>
          <button class="oxy-btn oxy-btn--sm ${cls !== 'white' && cls !== 'black' ? 'oxy-btn--primary' : 'oxy-btn--secondary'}" data-action="dev-class" data-cls="auto">Авто</button>
          <button class="oxy-btn oxy-btn--sm oxy-btn--ghost" data-action="copy" data-value="${esc(addr)}">${icon('copy')}Адрес</button>
          <a class="oxy-btn oxy-btn--sm oxy-btn--ghost" href="https://solscan.io/account/${esc(addr)}" target="_blank" rel="noopener">${icon('external')}Solscan</a>
        </div>
        <div class="oxy-hint">Список пишется в config.json, бот получает reload на следующем тике. Класс bad/serial блокирует вход у всех стратегий.</div>
      </div>
      <div class="drawer__block">
        <span class="drawer__label">Заметка</span>
        <div class="note-form">
          <textarea class="oxy-textarea" id="devNote" maxlength="4000" placeholder="Что известно про дева: почерк, каналы, повторные запуски">${esc(d.note)}</textarea>
          <input class="oxy-input" id="devTags" maxlength="200" value="${esc((d.tags ?? []).join(', '))}" placeholder="Теги через запятую: rug, cto, поток">
          <div class="note-form__foot">
            <button class="oxy-btn oxy-btn--sm oxy-btn--primary" data-action="save-note" data-addr="${esc(addr)}">Сохранить</button>
          </div>
        </div>
      </div>
      <div class="drawer__block">
        <span class="drawer__label">Токены · ${d.tokens.length}</span>
        <div class="oxy-card">${tokensTable(d.tokens)}</div>
      </div>
      ${d.trades.length ? `<div class="drawer__block">
        <span class="drawer__label">Сделки бота</span>
        <div class="oxy-card">${devTradesTable(d.trades)}</div>
      </div>` : ''}
    </div>`;
  openOverlay('drawer');
}

function statGrid(st) {
  if (!st) return `<div class="oxy-hint">По этому адресу ещё нет истории: бот не видел его запусков.</div>`;
  const cells = [
    ['Запусков', st.launches], ['Завершено', st.finished], ['Успехов', st.success],
    ['Доля успеха', `${num(st.rate * 100, 0)}%`], ['Рагов', st.rugs], ['За 24 часа', st.launches24h],
    ['Лучший mcap', `${num(st.bestMcap, 0)} SOL`], ['Медианный пик', st.medianPeakX ? `x${num(st.medianPeakX, 2)}` : '—'], ['Класс', classBadge(st.cls)],
  ];
  return `<div class="stat-grid">${cells.map(([k, v]) => `<div class="stat"><div class="stat__label">${esc(k)}</div><div class="stat__value">${v}</div></div>`).join('')}</div>`;
}

function tokensTable(tokens) {
  if (!tokens.length) return empty('Токенов нет', 'Бот ещё не видел запусков этого дева.');
  const rows = tokens.map(t => `<tr>
    <td class="is-primary">${esc(t.symbol)}</td>
    <td>${dayTime(t.first)}</td>
    <td class="is-num">${num(t.maxMcap, 1)}</td>
    <td class="is-num">${t.peakDevPct ? `${num(t.peakDevPct, 1)}%` : '—'}</td>
    <td>${t.migrated ? '<span class="oxy-badge oxy-badge--success">migrated</span>' : t.devSold ? '<span class="oxy-badge oxy-badge--danger">дев слил</span>' : '<span class="is-flat">—</span>'}</td>
  </tr>`).join('');
  return `<div class="oxy-table-wrap scroll-y"><table class="oxy-table oxy-table--dense">
    <thead><tr><th>Тикер</th><th>Первый раз</th><th class="is-num">Макс. mcap</th><th class="is-num">Доля дева</th><th>Итог</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

function devTradesTable(trades) {
  const rows = trades.map(t => `<tr>
    <td class="mono">${dayTime(t.t)}</td>
    <td>${sideBadge(t.side)}</td>
    <td class="is-primary">${esc(t.symbol || '?')}</td>
    <td class="is-num">${num(t.sol, 4)}</td>
    <td class="is-num">${isNum(t.pnl) ? `<span class="${tone(t.pnl)}">${signed(t.pnl)}</span>` : '—'}</td>
  </tr>`).join('');
  return `<div class="oxy-table-wrap scroll-y"><table class="oxy-table oxy-table--dense">
    <thead><tr><th>Время</th><th>Сторона</th><th>Монета</th><th class="is-num">SOL</th><th class="is-num">PnL</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

// ---- Нарративы --------------------------------------------------------------

async function renderNarratives(view) {
  const o = await api('/overview');
  applyOverview(o);
  const items = o.status?.narratives ?? [];
  const rows = items.map(n => `<tr>
    <td class="is-primary">${esc(n.word)}</td>
    <td class="is-num">${n.launches}</td>
    <td class="is-num">${n.runners}</td>
    <td>${esc(n.leader ?? '—')}</td>
    <td class="is-num">${num(n.leaderMcap, 0)} SOL</td>
  </tr>`).join('');
  view.innerHTML = `${pageHead('Нарративы', 'Темы, вокруг которых массово запускают токены. Считаются в памяти бота за последний час.', '')}
    <div class="oxy-card">
      ${items.length ? `<div class="oxy-table-wrap"><table class="oxy-table">
        <thead><tr><th>Тема</th><th class="is-num">Запусков</th><th class="is-num">Ракет</th><th>Лидер</th><th class="is-num">Mcap лидера</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>`
      : empty(o.online ? 'Пока ни одной темы' : 'Бот офлайн', o.online
        ? 'Нужно минимум два токена с общим словом за час. Как только тема наберёт массу — появится здесь.'
        : 'Список тем живёт в памяти бота. Запусти его, обнови панель — таблица соберётся заново.')}
    </div>`;
}

// ---- Настройки --------------------------------------------------------------

async function renderSettings(view) {
  const [cfg, ctl] = await Promise.all([api('/config'), api('/control')]);
  const r = cfg.risk ?? {};
  const e = cfg.exits ?? {};
  const lists = (items, cls) => items.length
    ? `<div class="chips">${items.map(a => `<button class="chip" data-dev="${esc(a)}">${shortAddr(a)}</button>`).join('')}</div>`
    : `<span class="oxy-hint">пусто</span>`;
  const logRows = ctl.log.map(x => `<tr>
    <td class="mono">${dayTime(x.t)}</td>
    <td>${esc(cmdLabel(x.cmd))}${x.arg ? `<span class="sub mono">${shortAddr(x.arg)}</span>` : ''}</td>
    <td><span class="oxy-badge ${x.status === 'ok' ? 'oxy-badge--success' : x.status === 'error' ? 'oxy-badge--danger' : ''}">${esc(x.status)}</span></td>
    <td class="oxy-truncate" style="max-width:280px" title="${esc(x.result)}">${esc(x.result || '—')}</td>
  </tr>`).join('');
  view.innerHTML = `${pageHead('Настройки', 'Пороги читаются из config.json. Меняешь файл — жми reload, бот подхватит без рестарта.', `<button class="oxy-btn oxy-btn--sm oxy-btn--secondary" data-action="reload-config">${icon('refresh')}Перечитать config</button>`)}
    <div class="grid-2 grid-2--even">
      <div class="oxy-card">
        <div class="section-head"><span class="section-head__title">Риск</span><span class="section-head__meta">${esc(cfg.profile ?? 'config.json')}</span></div>
        ${kv([
          ['Старт баланса', `${num(r.startBalance, 3)} SOL`], ['Размер позиции', `${num(r.positionPct, 2)}%`],
          ['Макс. позиций', r.maxOpenPositions], ['Дневной стоп', `${num(r.dailyStopPct, 1)}%`],
          ['Кулдаун', `${num(r.cooldownSec / 60, 0)} мин`], ['Резерв', `${num(r.reserveSol, 3)} SOL`],
          ['Макс. просадка', r.maxDrawdownPct ? `${num(r.maxDrawdownPct, 1)}%` : 'выкл.'], ['Пауза за минусы', r.lossStreakPause || 'выкл.'],
        ])}
      </div>
      <div class="oxy-card">
        <div class="section-head"><span class="section-head__title">Выходы</span><span class="section-head__meta">базовые</span></div>
        ${kv([
          ['Стоп', `${num(e.stopLossPct, 1)}%`], ['Жёсткий стоп', `${num(e.hardStopPct, 1)}%`],
          ['Трейлинг', `${num(e.trailingPct, 1)}%`], ['Тайм-стоп', `${num(e.timeStopSec / 60, 0)} мин`],
          ['Откат на тейке', `${num(e.tpPullbackPct, 1)}%`], ['Stale', `${num(e.staleSec, 0)} с`],
          ['Комиссия Axiom', `${num(cfg.execution?.feePct, 2)}%`], ['За транзакцию', `${num(cfg.execution?.feePerTxSol, 4)} SOL`],
        ])}
      </div>
    </div>
    <div class="stack">
      <div class="oxy-card">
        <div class="section-head"><span class="section-head__title">Стратегии</span><span class="section-head__meta">${cfg.strategies.length}</span></div>
        <div class="oxy-table-wrap"><table class="oxy-table oxy-table--dense strategies-table">
          <thead><tr><th>Название</th><th>Статус</th><th class="is-num">Порог</th><th class="is-num">Позиция</th><th class="is-num">Макс. позиций</th></tr></thead>
          <tbody>${cfg.strategies.map(s => `<tr>
            <td class="is-primary">${esc(s.name)}</td>
            <td>${s.enabled ? '<span class="oxy-badge oxy-badge--success">вкл</span>' : '<span class="oxy-badge">выкл</span>'}</td>
            <td class="is-num">${s.minScore ?? '—'}</td>
            <td class="is-num">${s.positionPct ?? '—'}%</td>
            <td class="is-num">${s.maxOpen ?? '—'}</td>
          </tr>`).join('')}</tbody>
        </table></div>
      </div>
      <div class="grid-2 grid-2--even">
        <div class="oxy-card">
          <div class="section-head"><span class="section-head__title">Белый список</span><span class="section-head__meta">${cfg.devs.whitelist.length}</span></div>
          <div class="oxy-card__body">${lists(cfg.devs.whitelist, 'white')}</div>
        </div>
        <div class="oxy-card">
          <div class="section-head"><span class="section-head__title">Чёрный список</span><span class="section-head__meta">${cfg.devs.blacklist.length}</span></div>
          <div class="oxy-card__body">${lists(cfg.devs.blacklist, 'black')}</div>
        </div>
      </div>
      <div class="oxy-card">
        <div class="section-head"><span class="section-head__title">Журнал команд</span><span class="section-head__meta">${ctl.online ? 'бот на связи' : 'бот офлайн'}</span></div>
        ${ctl.log.length ? `<div class="oxy-table-wrap"><table class="oxy-table oxy-table--dense">
          <thead><tr><th>Время</th><th>Команда</th><th>Статус</th><th>Результат</th></tr></thead>
          <tbody>${logRows}</tbody>
        </table></div>` : empty('Команд ещё не было', 'Стоп/старт, закрытие позиции и reload конфига попадают сюда.')}
      </div>
    </div>`;
}

const kv = (rows) => `<div class="kv">${rows.map(([k, v]) => `<div><div class="kv__k">${esc(k)}</div><div class="kv__v">${v}</div></div>`).join('')}</div>`;
const cmdLabel = (c) => ({ halt: 'Стоп', resume: 'Старт', close: 'Закрыть позицию', reload: 'Reload конфига' }[c] ?? c);

// ---- Пагинация --------------------------------------------------------------

function pager(data, prefix) {
  const from = data.total ? data.offset + 1 : 0;
  const to = Math.min(data.offset + data.limit, data.total);
  return `<div class="pagination">
    <span>${from}–${to} из ${data.total}</span>
    <div class="pagination__btns">
      <button class="oxy-btn oxy-btn--sm oxy-btn--secondary" data-action="${prefix}-prev" ${data.offset <= 0 ? 'disabled' : ''}>${icon('chev-left')}Назад</button>
      <button class="oxy-btn oxy-btn--sm oxy-btn--secondary" data-action="${prefix}-next" ${to >= data.total ? 'disabled' : ''}>Дальше${icon('chev-right')}</button>
    </div>
  </div>`;
}

// ---- Действия ---------------------------------------------------------------

let pendingClose = null;

function confirmClose(btn) {
  pendingClose = {
    mint: btn.dataset.mint,
    symbol: btn.dataset.symbol,
    pct: btn.dataset.pct,
    value: btn.dataset.value,
  };
  $('#confirmDesc').innerHTML = `${esc(pendingClose.symbol)} · остаток ${esc(pendingClose.pct)}% · ${sol(Number(pendingClose.value))}. Продажа пойдёт по последней цене из фида, отменить её нельзя.`;
  openOverlay('confirm');
}

async function submitClose() {
  if (!pendingClose) return;
  const { mint, symbol } = pendingClose;
  closeOverlay('confirm');
  try {
    await queue('close', mint);
    toast(`Закрываю ${symbol}`, state.online ? 'Команда у бота, ждём подтверждения брокера.' : 'Бот офлайн: команда сгорит через 2 минуты, если он не подхватит.');
    setTimeout(() => { if (state.page === 'positions') render(); syncChrome(); }, 1800);
  } catch (e) {
    toast('Не удалось поставить команду', e.message);
  }
  pendingClose = null;
}

async function setDevClass(cls) {
  const addr = state.drawerAddr;
  if (!addr) return;
  try {
    await api(`/devs/${addr}/class`, { method: 'POST', body: { cls } });
    toast('Список обновлён', cls === 'auto' ? 'Дев вернулся к автоматическому классу.' : cls === 'white' ? 'Добавлен в белый список, бот перечитает config.' : 'Добавлен в чёрный список, входы заблокированы.');
    await openDev(addr);
    if (state.page === 'devs') refreshDevs();
  } catch (e) {
    toast('Не удалось обновить список', e.message);
  }
}

async function saveNote(addr) {
  const note = $('#devNote')?.value ?? '';
  const tags = ($('#devTags')?.value ?? '').split(',').map(t => t.trim()).filter(Boolean);
  try {
    await api(`/devs/${addr}/note`, { method: 'POST', body: { note, tags } });
    toast('Заметка сохранена', tags.length ? `Теги: ${tags.join(', ')}` : 'Без тегов.');
    if (state.page === 'devs') refreshDevs();
  } catch (e) {
    toast('Не удалось сохранить', e.message);
  }
}

async function toggleTradesSide(side) {
  state.trades.side = side;
  state.trades.offset = 0;
  document.querySelectorAll('[data-action="trades-side"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.side === side)));
  await refreshTrades();
}

async function handleAction(el) {
  const action = el.dataset.action;
  if (action === 'refresh') return render();
  if (action === 'pos-tab') { state.positions.tab = el.dataset.tab; return render(); }
  if (action === 'close-position') return confirmClose(el);
  if (action === 'resume') {
    try {
      await queue('resume');
      toast('Торговля возобновлена', 'Бот снова ищет сигналы.');
      setHalt(false);
      setTimeout(() => { syncChrome(); if (state.page !== 'settings') render(); }, 1200);
    } catch (e) { toast('Не удалось', e.message); }
    return;
  }
  if (action === 'trades-side') return toggleTradesSide(el.dataset.side);
  if (action === 'trades-prev' || action === 'trades-next') {
    state.trades.offset = Math.max(0, state.trades.offset + (action === 'trades-next' ? 100 : -100));
    return refreshTrades();
  }
  if (action === 'devs-cls') {
    state.devs.cls = el.dataset.cls;
    state.devs.offset = 0;
    return refreshDevs();
  }
  if (action === 'devs-prev' || action === 'devs-next') {
    state.devs.offset = Math.max(0, state.devs.offset + (action === 'devs-next' ? 50 : -50));
    return refreshDevs();
  }
  if (action === 'dev-class') return setDevClass(el.dataset.cls);
  if (action === 'save-note') return saveNote(el.dataset.addr);
  if (action === 'copy') {
    try { await navigator.clipboard.writeText(el.dataset.value); toast('Адрес скопирован', shortAddr(el.dataset.value)); }
    catch { toast('Буфер недоступен', el.dataset.value); }
    return;
  }
  if (action === 'reload-config') {
    try {
      await queue('reload');
      toast('config.json перечитан', 'execution.* (комиссии) применится после рестарта бота.');
    } catch (e) { toast('Не удалось', e.message); }
  }
}

// ---- Слушатели --------------------------------------------------------------

document.addEventListener('click', (e) => {
  const overlay = e.target.closest('.oxy-overlay');
  if (e.target.classList.contains('oxy-overlay') && overlay?.id) { closeOverlay(overlay.id); return; }

  const closeBtn = e.target.closest('[data-close]');
  if (closeBtn) { closeOverlay(closeBtn.dataset.close); return; }

  const actionEl = e.target.closest('[data-action]');
  if (actionEl) {
    e.preventDefault();
    handleAction(actionEl).catch(err => toast('Ошибка', err.message));
    return;
  }

  const devRow = e.target.closest('[data-dev]');
  if (devRow) {
    state.drawerAddr = devRow.dataset.dev;
    openDev(devRow.dataset.dev);
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const open = document.querySelector('.oxy-overlay.is-open');
    if (open) closeOverlay(open.id);
    closeSidebar();
  }
  if (e.key === 'Enter' && e.target.matches('[data-dev]')) {
    state.drawerAddr = e.target.dataset.dev;
    openDev(e.target.dataset.dev);
  }
  if (e.key !== 'Tab') return;
  const open = document.querySelector('.oxy-overlay.is-open');
  if (!open) return;
  const focusable = [...open.querySelectorAll('a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])')]
    .filter(x => x.offsetParent !== null);
  if (!focusable.length) return;
  const first = focusable[0], last = focusable[focusable.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});

document.addEventListener('input', (e) => {
  const field = e.target.dataset?.field;
  if (field === 'devs.q') {
    state.devs.q = e.target.value;
    state.devs.offset = 0;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => refreshDevs().catch(() => {}), 250);
  }
  if (field === 'trades.q') {
    state.trades.q = e.target.value;
    state.trades.offset = 0;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => refreshTrades().catch(() => {}), 250);
  }
});

document.addEventListener('change', (e) => {
  const field = e.target.dataset?.field;
  if (field === 'devs.sort') {
    state.devs.sort = e.target.value;
    state.devs.offset = 0;
    refreshDevs().catch(() => {});
  }
  if (field === 'trades.strategy') {
    state.trades.strategy = e.target.value;
    state.trades.offset = 0;
    refreshTrades().catch(() => {});
  }
  if (field === 'trades.days') {
    state.trades.days = Number(e.target.value);
    state.trades.offset = 0;
    refreshTrades().catch(() => {});
  }
});

function closeSidebar() { $('#sidebar')?.classList.remove('is-open'); }

// ---- Старт ------------------------------------------------------------------

function boot() {
  $('#menuBtn').addEventListener('click', () => $('#sidebar').classList.toggle('is-open'));
  $('#refreshBtn').addEventListener('click', () => { syncChrome(); render(); });

  const onHalt = async () => {
    const cmd = state.halted ? 'resume' : 'halt';
    try {
      await queue(cmd);
      setHalt(cmd === 'halt');
      toast(cmd === 'halt' ? 'Входы остановлены' : 'Торговля возобновлена',
        cmd === 'halt' ? 'Открытые позиции продолжают вестись.' : 'Бот снова ищет сигналы.');
      setTimeout(() => { syncChrome(); if (state.page !== 'settings' && state.page !== 'trades') render(); }, 1200);
    } catch (e) {
      toast('Команда не ушла', e.message);
    }
  };
  $('#haltBtn').addEventListener('click', onHalt);
  $('#confirmOk').addEventListener('click', submitClose);

  document.querySelectorAll('[data-page]').forEach(a => a.addEventListener('click', () => closeSidebar()));
  window.addEventListener('hashchange', render);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncChrome(); });

  if (!location.hash) history.replaceState(null, '', '#/overview');
  syncChrome();
  chromeTimer = setInterval(syncChrome, 8000);
  render();
}

boot();
