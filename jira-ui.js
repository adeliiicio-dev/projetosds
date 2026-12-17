/* ===== Report v2: consulta read-only de tickets no Jira ===== */

const JR_SLOTS = [
  { label: '18h–19h', from: '18:00', to: '19:00' },
  { label: '19h–20h', from: '19:00', to: '20:00' },
  { label: '20h–21h', from: '20:00', to: '21:00' },
  { label: '21h–22h', from: '21:00', to: '22:00' }
];

const JR_DAY_SHORT = (typeof RP_DAYS !== 'undefined' ? RP_DAYS : [
  { short: 'Seg' }, { short: 'Ter' }, { short: 'Qua' }, { short: 'Qui' },
  { short: 'Sex' }, { short: 'Sáb' }, { short: 'Dom' }
]).map(day => day.short);

const JR_USER_KEY = 'sds-report-v2-user';
const JR_SEARCH_TIMEOUT_MS = 600000;
const JR_SUBS = ['Chile', 'Peru', 'Colombia', 'Mexico'];
const JR_SLIDE = [
  { code: 'SAMCOL', sub: 'Colombia' },
  { code: 'SECH', sub: 'Chile' },
  { code: 'SEM', sub: 'Mexico' },
  { code: 'SEPR', sub: 'Peru' }
];

function jrLoadUser() {
  try {
    if (typeof localStorage === 'undefined') return '';
    const name = localStorage.getItem(JR_USER_KEY);
    return typeof name === 'string' ? name : '';
  } catch {
    return '';
  }
}

function jrSaveUser(name) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(JR_USER_KEY, name);
  } catch {
    /* a busca segue com o nome que está no campo */
  }
}

const jrState = {
  weekStart: '',
  days: new Set(),
  issues: [],
  info: null,
  transition: 'all',
  hideWeekend: true,
  loading: false,
  error: '',
  savedDays: [],
  period: 'current',
  range: null,
  picked: new Set(),
  notes: [],
  noteStatus: '',
  noteSaving: false,
  noteId: '',
  query: 'weekly',
  clarification: null,
  clarificationError: ''
};

const jsState = {
  weekStart: '',
  days: new Set(),
  loading: false,
  error: '',
  report: null,
  lists: {},
  listSeq: 0
};

function jrEsc(value) {
  if (typeof escapeHtml === 'function') return escapeHtml(value);
  return String(value ?? '').replace(/[&<>"']/g, ch => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

function jrAddDays(iso, count) {
  const [year, month, day] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

function jrMonday(iso) {
  const [year, month, day] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  const weekday = date.getUTCDay();
  const delta = weekday === 0 ? -6 : 1 - weekday;
  return jrAddDays(iso, delta);
}

function jrToday() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
}

function jrFmt(iso) {
  const [year, month, day] = iso.split('-');
  return `${day}/${month}/${year}`;
}

function jrWeekDates(monday) {
  return JR_DAY_SHORT.map((short, index) => ({ short, date: jrAddDays(monday, index) }));
}

function jrFilter(rows, transition) {
  const list = Array.isArray(rows) ? rows : [];
  if (transition === 'todo' || transition === 'clarification') {
    return list.filter(row => Array.isArray(row.kinds) && row.kinds.includes(transition));
  }
  return list.slice();
}

function jrRenderSlots() {
  const host = document.getElementById('jrSlots');
  const from = document.getElementById('jrFrom');
  const to = document.getElementById('jrTo');
  if (!host || !from || !to) return;
  const start = from.value.slice(0, 5);
  const end = to.value.slice(0, 5);
  host.innerHTML = JR_SLOTS.map(slot => {
    const on = slot.from === start && slot.to === end;
    const cls = on ? 'btn-samsung' : 'btn-outline-secondary';
    return `<button type="button" class="btn btn-sm ${cls}" data-jr-from="${slot.from}" data-jr-to="${slot.to}">${slot.label}</button>`;
  }).join('');
  jrApplyAllDay();
}

function jrAllDayOn() {
  const box = document.getElementById('jrAllDay');
  return !!(box && box.checked);
}

function jrApplyAllDay() {
  const allDay = jrAllDayOn();
  ['jrFrom', 'jrTo'].forEach(id => {
    const input = document.getElementById(id);
    if (input) input.disabled = allDay;
  });
  document.querySelectorAll('#jrSlots button').forEach(button => {
    button.disabled = allDay;
  });
}

function jrRenderDays() {
  const host = document.getElementById('jrDays');
  const label = document.getElementById('jrWeekLabel');
  const extra = document.getElementById('jrExtraDays');
  if (!host || !label || !extra) return;
  const dates = jrWeekDates(jrState.weekStart);
  label.textContent = `${jrFmt(dates[0].date)} – ${jrFmt(dates[6].date)}`;
  host.innerHTML = dates.map(day => {
    const checked = jrState.days.has(day.date) ? ' checked' : '';
    const shortDate = `${day.date.slice(8, 10)}/${day.date.slice(5, 7)}`;
    return `<label class="rp-check"><input type="checkbox" data-jr-day="${day.date}"${checked}> ${jrEsc(day.short)} ${shortDate}</label>`;
  }).join('');
  const outside = [...jrState.days].filter(day => !dates.some(item => item.date === day)).sort();
  extra.innerHTML = outside.map(day => (
    `<button type="button" class="btn btn-sm btn-outline-secondary" data-jr-drop="${day}">${jrFmt(day)} <i class="bi bi-x"></i></button>`
  )).join('');
}

function jrDayKey(day) {
  return `${day.date}|${encodeURIComponent(String(day.user || '').trim().toLowerCase())}`;
}

function jrWeekdayLabel(date) {
  const [year, month, day] = date.split('-').map(Number);
  const index = (new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7;
  return JR_DAY_SHORT[index] || '';
}

function jrCurrentUser() {
  const input = typeof document !== 'undefined' ? document.getElementById('jrUser') : null;
  return input ? input.value.trim() : '';
}

function jrFoldUser(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function jrSavedForCurrent() {
  const key = jrFoldUser(jrCurrentUser());
  if (!key) return [];
  return jrState.savedDays.filter(day => jrFoldUser(day.user) === key);
}

function jrSliceBands(slice) {
  if (slice && Array.isArray(slice.bands) && slice.bands.length) return slice.bands;
  return (slice && slice.hours || []).map((_, index) => ({ label: `Faixa ${index + 1}` }));
}

function jrSumSlices(list) {
  const weekdays = [0, 0, 0, 0, 0, 0, 0];
  const bands = [];
  const bandAt = new Map();
  list.forEach(slice => {
    jrSliceBands(slice).forEach(band => {
      if (!bandAt.has(band.label)) {
        bandAt.set(band.label, bands.length);
        bands.push({ label: band.label, from: band.from, to: band.to });
      }
    });
  });
  const hours = bands.map(() => 0);
  const subs = new Map();
  const ensure = name => {
    if (!subs.has(name)) subs.set(name, { name, days: [0, 0, 0, 0, 0, 0, 0], bands: bands.map(() => 0) });
    return subs.get(name);
  };
  let tickets = 0;
  list.forEach(slice => {
    (slice.weekdays || []).forEach((count, index) => { if (index < 7) weekdays[index] += count; });
    const sliceBands = jrSliceBands(slice);
    (slice.hours || []).forEach((count, index) => {
      const at = bandAt.get(sliceBands[index] && sliceBands[index].label);
      if (at != null) hours[at] += count;
    });
    tickets += slice.tickets || 0;
    (slice.subsidiaries || []).forEach(rec => {
      const row = ensure(rec.name);
      (rec.days || []).forEach((count, index) => { if (index < 7) row.days[index] += count; });
      (rec.bands || []).forEach((count, index) => {
        const at = bandAt.get(sliceBands[index] && sliceBands[index].label);
        if (at != null) row.bands[at] += count;
      });
    });
  });
  const subsidiaries = Array.from(subs.values()).sort((a, b) => {
    const total = rec => rec.days.reduce((sum, count) => sum + count, 0);
    return total(b) - total(a) || a.name.localeCompare(b.name, 'pt');
  });
  return { weekdays, hours, bands, subsidiaries, tickets };
}

function jrCountTable(caption, items, quantity) {
  const body = items.map(item => `<tr><th>${jrEsc(item.label)}</th><td class="num">${item.value}</td></tr>`).join('');
  const total = items.reduce((sum, item) => sum + item.value, 0);
  const head = quantity || 'Mudanças';
  return `<div class="table-wrap rp-fit"><table class="table table-sm table-dark table-bordered mb-0 rp-table">
    <thead><tr><th>${jrEsc(caption)}</th><th>${jrEsc(head)}</th></tr></thead>
    <tbody>${body}</tbody>
    <tfoot><tr><th>Total</th><th class="num">${total}</th></tr></tfoot>
  </table></div>`;
}

function jrRenderMetrics() {
  const host = document.getElementById('jrMetrics');
  if (!host) return;
  if (jrState.loading || typeof jiraSearch === 'undefined') {
    host.innerHTML = '';
    return;
  }
  const hasCurrent = !!(jrState.info && !jrState.error);
  if (!hasCurrent && !jrState.savedDays.length) {
    host.innerHTML = '';
    return;
  }
  let metrics;
  let summaryMetrics;
  let source;
  const ownSaved = jrSavedForCurrent();
  if (jrState.period === 'saved') {
    const chosen = ownSaved.filter(day => jrState.picked.has(jrDayKey(day)));
    const slices = chosen.map(day => (day.counts && day.counts.all) || { weekdays: [], hours: [], tickets: 0 });
    metrics = jrSumSlices(slices);
    summaryMetrics = metrics;
    source = chosen.length
      ? 'Números lidos do arquivo, só Request → To do e Request → Clarification desses nomes, sem nova consulta ao Jira.'
      : 'Escolha ao menos um dia salvo dessa pessoa.';
  } else {
    metrics = jiraSearch.metricsForRows(jrState.issues, jrCurrentUser(), 'all', jrState.range);
    summaryMetrics = metrics;
    const from = jrState.range ? jrState.range.timeFrom : '';
    const to = jrState.range ? jrState.range.timeTo : '';
    source = `Números da consulta atual, Request → To do e Request → Clarification, entre ${from} e ${to}.`;
  }
  const noun = metrics.tickets === 1 ? 'mudança' : 'mudanças';
  const savedBoxes = ownSaved.map(day => {
    const key = jrDayKey(day);
    const checked = jrState.picked.has(key) ? ' checked' : '';
    const label = `${jrFmt(day.date)} ${jrWeekdayLabel(day.date)} · ${day.user}`;
    return `<label class="rp-check"><input type="checkbox" data-jr-picked="${jrEsc(key)}"${checked}${jrState.period === 'saved' ? '' : ' disabled'}> ${jrEsc(label)}</label>`;
  }).join('');
  const subBoards = JR_SUBS.map(name => `<h4 class="m-0 mt-4">${jrEsc(name)}</h4>${jrMetricPair(jrSubCounts(metrics, name), metrics.bands, name)}${jrExtraTables(name)}`).join('');
  host.innerHTML = `<div class="section-card">
    <div class="section-title">
      <i class="bi bi-bar-chart text-accent fs-4"></i>
      <h4 class="m-0">Métricas</h4>
    </div>
    <div class="jr-days mb-2">
      <label class="rp-check"><input type="radio" name="jrPeriod" value="current"${jrState.period === 'current' ? ' checked' : ''}${hasCurrent ? '' : ' disabled'}> Consulta atual</label>
      <label class="rp-check"><input type="radio" name="jrPeriod" value="saved"${jrState.period === 'saved' ? ' checked' : ''}${ownSaved.length ? '' : ' disabled'}> Dias salvos</label>
    </div>
    <div class="jr-days mb-3">${savedBoxes}</div>
    <p class="muted mb-3">${metrics.tickets} ${noun} na faixa escolhida, no horário de Brasília. ${jrEsc(source)} Cada mudança entra em um dia e em uma faixa.</p>
    <h4 class="m-0 mb-3">Todas Subs</h4>
    ${jrMetricPair(metrics, metrics.bands, '')}
    ${jrExtraTables('')}
    ${subBoards}
    ${jrSummary(summaryMetrics)}
  </div>`;
}

function jrSubMatch(value, name) {
  if (!name) return true;
  const key = jrFoldSub(name);
  return String(value || '').split(',').map(jrFoldSub).filter(Boolean).includes(key);
}

function jrSliceSubTotal(slice, name) {
  if (!name) return (slice && slice.tickets) || 0;
  let total = 0;
  ((slice && slice.subsidiaries) || []).forEach(rec => {
    if (!jrSubMatch(rec.name, name)) return;
    total += (rec.days || []).reduce((sum, count) => sum + (count || 0), 0);
  });
  return total;
}

function jrBlockStats(rows, name) {
  let todo = 0;
  let clarification = 0;
  let corrected = 0;
  (rows || []).forEach(row => {
    if (!jrSubMatch(row && row.subsidiary, name)) return;
    const changes = row && row.payload && Array.isArray(row.payload.statusChanges) ? row.payload.statusChanges : [];
    changes.forEach(change => {
      if (change.kind === 'todo') todo += 1;
      else if (change.kind === 'clarification') clarification += 1;
    });
    if (row.corrected) corrected += 1;
  });
  return { todo, clarification, corrected };
}

function jrStatsFor(name) {
  if (jrState.period !== 'saved') return jrBlockStats(jrState.issues, name);
  const chosen = jrSavedForCurrent().filter(day => jrState.picked.has(jrDayKey(day)));
  const sum = kind => chosen.reduce((total, day) => {
    const slice = day.counts && day.counts[kind];
    return total + jrSliceSubTotal(slice, name);
  }, 0);
  const dates = new Set(chosen.map(day => day.date));
  const rows = (jrState.issues || []).filter(row => {
    const changes = row && row.payload && row.payload.statusChanges || [];
    return changes.some(change => dates.has(change.date));
  });
  return { todo: sum('todo'), clarification: sum('clarification'), corrected: jrBlockStats(rows, name).corrected };
}

function jrPeriodDates() {
  if (jrState.period === 'saved') {
    return jrSavedForCurrent().filter(day => jrState.picked.has(jrDayKey(day))).map(day => day.date);
  }
  const info = jrState.info || {};
  const queried = Array.isArray(info.queried) ? info.queried : [];
  const saved = Array.isArray(info.saved) ? info.saved.map(day => day.date) : [];
  return [...new Set(queried.concat(saved))];
}

function jrPriorityCount(sub, dates) {
  const wanted = new Set(dates);
  return (jrState.notes || []).filter(note => (
    note && note.priority === true && wanted.has(note.date) && Array.isArray(note.subsidiaries) && note.subsidiaries.includes(sub)
  )).length;
}

function jrSlideTable() {
  const dates = jrPeriodDates();
  const rows = JR_SLIDE.map(item => {
    const stats = jrStatsFor(item.sub);
    return {
      code: item.code,
      tickets: stats.todo + stats.clarification,
      todo: stats.todo,
      clarification: stats.clarification,
      priority: jrPriorityCount(item.sub, dates)
    };
  });
  const total = rows.reduce((sum, row) => ({
    tickets: sum.tickets + row.tickets,
    todo: sum.todo + row.todo,
    clarification: sum.clarification + row.clarification,
    priority: sum.priority + row.priority
  }), { tickets: 0, todo: 0, clarification: 0, priority: 0 });
  const share = (count, tickets) => {
    const percent = tickets ? Math.round((count / tickets) * 100) : 0;
    return `${count} (${percent}%)`;
  };
  const line = (label, row) => `<tr><th>${jrEsc(label)}</th><td class="num">${row.tickets}</td><td class="num">${share(row.todo, row.tickets)}</td><td class="num">${share(row.clarification, row.tickets)}</td><td class="num">${row.priority}</td></tr>`;
  const body = rows.map(row => line(row.code, row)).join('');
  return `<div class="table-wrap rp-fit"><table class="table table-sm table-dark table-bordered mb-0 rp-table">
    <thead><tr><th>Sub</th><th>Tickets (quantidade)</th><th>To do</th><th>Clarification</th><th>Priority request</th></tr></thead>
    <tbody>${body}</tbody>
    <tfoot>${line('Total', total)}</tfoot>
  </table></div>${jrGapTable()}`;
}

function jrMoveSubText(change, row) {
  if (change && change.subsidiary != null && change.subsidiary !== '') return change.subsidiary;
  return row && row.subsidiary != null ? row.subsidiary : '';
}

function jrGapMoves() {
  const none = [];
  const many = [];
  const dates = jrState.period === 'saved' ? new Set(jrPeriodDates()) : null;
  (jrState.issues || []).forEach(row => {
    const changes = row && row.payload && Array.isArray(row.payload.statusChanges) ? row.payload.statusChanges : [];
    changes.forEach(change => {
      if (!change || (change.kind !== 'todo' && change.kind !== 'clarification')) return;
      if (dates && !dates.has(change.date)) return;
      const hits = JR_SUBS.filter(name => jrSubMatch(jrMoveSubText(change, row), name));
      const bucket = hits.length === 0 ? none : hits.length > 1 ? many : null;
      if (!bucket) return;
      bucket.push(row && row.key ? String(row.key) : '');
    });
  });
  return { none, many };
}

function jrKeyList(keys) {
  const seen = [];
  keys.forEach(key => {
    if (key && !seen.includes(key)) seen.push(key);
  });
  return seen.join(', ');
}

function jrGapTable() {
  const gap = jrGapMoves();
  const rows = [];
  if (gap.none.length) rows.push({ label: 'No matching sub', count: gap.none.length, keys: jrKeyList(gap.none) });
  if (gap.many.length) rows.push({ label: 'More than one sub', count: gap.many.length, keys: jrKeyList(gap.many) });
  if (!rows.length) return '';
  const body = rows.map(row => `<tr><th>${jrEsc(row.label)}</th><td class="num">${row.count}</td><td>${jrEsc(row.keys)}</td></tr>`).join('');
  return `<div class="table-wrap rp-fit mt-3"><table class="table table-sm table-dark table-bordered mb-0 rp-table">
    <thead><tr><th></th><th>Mudanças</th><th>Tickets</th></tr></thead>
    <tbody>${body}</tbody>
  </table></div>`;
}

function jrExtraTables(name) {
  const stats = jrStatsFor(name);
  const types = jrCountTable('Tipo de movimentação', [
    { label: 'Request → To do', value: stats.todo },
    { label: 'Request → Clarification', value: stats.clarification }
  ]);
  const fixed = jrCountTable('Tickets corrigidos', [
    { label: 'Clarification → Request → To do', value: stats.corrected }
  ], 'Tickets');
  if (name) {
    return `<div class="rp-pair mt-3">
      <div class="rp-pane">${types}</div>
      <div class="rp-pane">${fixed}</div>
    </div>
    ${jrPromotionTable(name)}`;
  }
  return `<div class="rp-pair mt-3">
    <div class="rp-pane">${types}<div class="mt-3">${fixed}</div></div>
    <div class="rp-pane">${jrSlideTable()}</div>
  </div>
  ${jrLeadSentences()}
  ${jrPromotionTable('')}`;
}

function jrPromotionSource() {
  const issues = Array.isArray(jrState.issues) ? jrState.issues : [];
  if (jrState.period !== 'saved') return issues;
  const dates = new Set(jrPeriodDates());
  return issues.map(row => {
    const changes = (row && row.payload && row.payload.statusChanges || []).filter(change => dates.has(change && change.date));
    return { ...row, payload: { ...(row.payload || {}), statusChanges: changes } };
  });
}

function jrPromotionTable(name) {
  const items = typeof jiraSearch !== 'undefined' && jiraSearch.promotionCounts
    ? jiraSearch.promotionCounts(jrPromotionSource(), name, jrCurrentUser())
    : [];
  return `<div class="mt-3">${jrCountTable('Type of promotion', items, 'Quantity')}</div>`;
}

function jrCountWord(count, one, many) {
  return Number(count) === 1 ? one : many;
}

function jrTied(items) {
  const ranked = (items || []).filter(item => item && item.value > 0 && item.label);
  if (!ranked.length) return { names: 'none', value: 0 };
  const max = Math.max(...ranked.map(item => item.value));
  return {
    names: ranked.filter(item => item.value === max).map(item => item.label).join(', '),
    value: max
  };
}

function jrClockLabel(minutes) {
  const hour = Math.floor(Number(minutes) / 60);
  const minute = Number(minutes) % 60;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function jrRangeLabel(bands) {
  if (jrState.range && jrState.range.timeFrom && jrState.range.timeTo) {
    return `${jrState.range.timeFrom}–${jrState.range.timeTo}`;
  }
  const list = (bands || []).filter(band => Number.isFinite(Number(band.from)) && Number.isFinite(Number(band.to)));
  if (!list.length) return 'the selected period';
  const from = Math.min(...list.map(band => Number(band.from)));
  const to = Math.max(...list.map(band => Number(band.to)));
  return `${jrClockLabel(from)}–${jrClockLabel(to)}`;
}

function jrAllMetrics() {
  if (jrState.period === 'saved') {
    const slices = jrSavedForCurrent()
      .filter(day => jrState.picked.has(jrDayKey(day)))
      .map(day => (day.counts && day.counts.all) || { weekdays: [], hours: [], tickets: 0 });
    return jrSumSlices(slices);
  }
  if (typeof jiraSearch === 'undefined') return { weekdays: [], hours: [], bands: [] };
  return jiraSearch.metricsForRows(jrState.issues, jrCurrentUser(), 'all', jrState.range);
}

function jrChangeMinutes(change) {
  if (!change) return null;
  if (Number.isFinite(Number(change.minutes))) return Number(change.minutes);
  if (typeof jiraSearch === 'undefined' || !jiraSearch.zonedParts) return null;
  const parts = jiraSearch.zonedParts(change.at);
  return parts ? parts.minutes : null;
}

function jrInNight(change) {
  const minutes = jrChangeMinutes(change);
  return minutes != null && minutes >= 18 * 60 && minutes < 22 * 60;
}

function jrNightRows(rows) {
  return (rows || []).map(row => {
    const changes = ((row && row.payload && row.payload.statusChanges) || []).filter(change => (
      jrInNight(change) && (change.kind === 'todo' || change.kind === 'clarification')
    ));
    if (!changes.length) return null;
    return { ...row, payload: { ...(row.payload || {}), statusChanges: changes } };
  }).filter(Boolean);
}

function jrNightIndexes(bands) {
  return (bands || []).reduce((list, band, index) => {
    if (Number(band.from) >= 18 * 60 && Number(band.to) <= 22 * 60) list.push(index);
    return list;
  }, []);
}

function jrNightSaved() {
  const days = jrSavedForCurrent().filter(day => jrState.picked.has(jrDayKey(day)));
  const weekdays = [0, 0, 0, 0, 0, 0, 0];
  const bandAt = new Map();
  const bands = [];
  const hours = [];
  const totals = new Map(JR_SLIDE.map(item => [item.code, 0]));
  days.forEach(day => {
    const slice = day.counts && day.counts.all;
    if (!slice) return;
    const sliceBands = jrSliceBands(slice);
    const indexes = jrNightIndexes(sliceBands);
    let dayTotal = 0;
    indexes.forEach(index => {
      const band = sliceBands[index];
      const count = (slice.hours || [])[index] || 0;
      dayTotal += count;
      let at = bandAt.get(band.label);
      if (at == null) {
        at = bands.length;
        bandAt.set(band.label, at);
        bands.push(band);
        hours.push(0);
      }
      hours[at] += count;
    });
    const weekday = jrWeekdayIndex(day.date);
    if (weekday >= 0) weekdays[weekday] += dayTotal;
    (slice.subsidiaries || []).forEach(rec => {
      const night = indexes.reduce((sum, index) => sum + ((rec.bands || [])[index] || 0), 0);
      if (!night) return;
      JR_SLIDE.forEach(item => {
        if (jrSubMatch(rec.name, item.sub)) totals.set(item.code, totals.get(item.code) + night);
      });
    });
  });
  return {
    metrics: { weekdays, hours, bands },
    subs: JR_SLIDE.map(item => ({ label: item.code, value: totals.get(item.code) || 0 }))
  };
}

function jrNightSummary() {
  if (jrState.period === 'saved') return jrNightSaved();
  const rows = jrNightRows(jrState.issues);
  const metrics = typeof jiraSearch === 'undefined'
    ? { weekdays: [], hours: [], bands: [] }
    : jiraSearch.metricsForRows(rows, jrCurrentUser(), 'all', { timeFrom: '18:00', timeTo: '22:00' });
  return {
    metrics,
    subs: JR_SLIDE.map(item => {
      const stats = jrBlockStats(rows, item.sub);
      return { label: item.code, value: stats.todo + stats.clarification };
    })
  };
}

function jrThreeLines(metrics, subs, range) {
  const subsidiary = jrTied(subs);
  const band = jrTied((metrics.bands || []).map((item, index) => ({
    label: item.label,
    value: (metrics.hours || [])[index] || 0
  })));
  const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const weekday = jrTied(weekdays.map((label, index) => ({
    label,
    value: (metrics.weekdays || [])[index] || 0
  })));
  return `<p class="mb-1">The subsidiary with the most tickets in the period ${jrEsc(range)} was ${jrEsc(subsidiary.names)} with ${subsidiary.value} ${jrCountWord(subsidiary.value, 'ticket', 'tickets')}.</p>
    <p class="mb-1">The period with the most tickets is ${jrEsc(band.names)} with ${band.value} ${jrCountWord(band.value, 'ticket', 'tickets')}.</p>
    <p class="mb-1">The weekday with the most tickets was ${jrEsc(weekday.names)}.</p>`;
}

function jrLeadSentences() {
  const metrics = jrAllMetrics();
  const subs = JR_SLIDE.map(item => {
    const stats = jrStatsFor(item.sub);
    return { label: item.code, value: stats.todo + stats.clarification };
  });
  const night = jrNightSummary();
  const priority = jrTied(JR_SLIDE.map(item => ({
    label: item.code,
    value: jrPriorityCount(item.sub, jrPeriodDates())
  })));
  return `<div class="mt-3">
    ${jrThreeLines(metrics, subs, jrRangeLabel(metrics.bands))}
    <p class="mb-1">&nbsp;</p>
    <p class="mb-1"><strong>Night report</strong></p>
    ${jrThreeLines(night.metrics, night.subs, '18:00–22:00')}
    <p class="mb-0">The subsidiary with the most priority requests in the night period (tickets from 18:00 onward) was ${jrEsc(priority.names)} with ${priority.value} ${jrCountWord(priority.value, 'request', 'requests')}.</p>
  </div>`;
}

function jrFoldSub(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function jrSubCounts(metrics, name) {
  const key = jrFoldSub(name);
  const days = [0, 0, 0, 0, 0, 0, 0];
  const hours = (metrics.bands || []).map(() => 0);
  (metrics.subsidiaries || []).forEach(rec => {
    const parts = String(rec.name || '').split(',').map(jrFoldSub).filter(Boolean);
    if (!parts.includes(key)) return;
    (rec.days || []).forEach((count, index) => { if (index < 7) days[index] += count || 0; });
    (rec.bands || []).forEach((count, index) => { if (index < hours.length) hours[index] += count || 0; });
  });
  return { weekdays: days, hours };
}

function jrWeekdayIndex(date) {
  const match = String(date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return -1;
  const utc = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return (utc.getUTCDay() + 6) % 7;
}

function jrAddWeekdays(target, counts) {
  (counts || []).forEach((count, index) => { if (index < 7) target[index] += count || 0; });
}

function jrWeekdaySplit(name) {
  const todo = [0, 0, 0, 0, 0, 0, 0];
  const clarification = [0, 0, 0, 0, 0, 0, 0];
  if (jrState.period === 'saved') {
    jrSavedForCurrent().filter(day => jrState.picked.has(jrDayKey(day))).forEach(day => {
      const counts = day.counts || {};
      jrAddWeekdays(todo, name ? jrSubDays(counts.todo, name) : (counts.todo && counts.todo.weekdays));
      jrAddWeekdays(clarification, name ? jrSubDays(counts.clarification, name) : (counts.clarification && counts.clarification.weekdays));
    });
    return { todo, clarification };
  }
  (jrState.issues || []).forEach(row => {
    const changes = row && row.payload && Array.isArray(row.payload.statusChanges) ? row.payload.statusChanges : [];
    changes.forEach(change => {
      if (!jrSubMatch(change && (change.subsidiary || row.subsidiary), name)) return;
      const index = jrWeekdayIndex(change && change.date);
      if (index < 0) return;
      if (change.kind === 'todo') todo[index] += 1;
      else if (change.kind === 'clarification') clarification[index] += 1;
    });
  });
  return { todo, clarification };
}

function jrSubDays(slice, name) {
  const days = [0, 0, 0, 0, 0, 0, 0];
  ((slice && slice.subsidiaries) || []).forEach(rec => {
    if (!jrSubMatch(rec.name, name)) return;
    jrAddWeekdays(days, rec.days);
  });
  return days;
}

function jrWeekdayTable(name) {
  const split = jrWeekdaySplit(name);
  const hideWeekend = jrState.hideWeekend !== false;
  const shown = JR_DAY_SHORT.map((label, index) => ({ label, index })).filter(day => !(hideWeekend && day.index >= 5));
  const body = shown.map(day => {
    const todo = split.todo[day.index] || 0;
    const clarification = split.clarification[day.index] || 0;
    return `<tr><th>${jrEsc(day.label)}</th><td class="num">${todo}</td><td class="num">${clarification}</td><td class="num">${todo + clarification}</td></tr>`;
  }).join('');
  const todoTotal = shown.reduce((sum, day) => sum + (split.todo[day.index] || 0), 0);
  const clarTotal = shown.reduce((sum, day) => sum + (split.clarification[day.index] || 0), 0);
  const checked = hideWeekend ? ' checked' : '';
  return `<label class="rp-check mb-2"><input type="checkbox" data-jr-weekend${checked}> Ocultar fim de semana</label>
  <div class="table-wrap rp-fit"><table class="table table-sm table-dark table-bordered mb-0 rp-table">
    <thead><tr><th>Dia</th><th>To do</th><th>Clarification</th><th>Mudanças</th></tr></thead>
    <tbody>${body}</tbody>
    <tfoot><tr><th>Total</th><th class="num">${todoTotal}</th><th class="num">${clarTotal}</th><th class="num">${todoTotal + clarTotal}</th></tr></tfoot>
  </table></div>`;
}

function jrMetricPair(counts, bands, name) {
  const hours = (bands || []).map((band, index) => ({ label: band.label, value: (counts.hours || [])[index] || 0 }));
  return `<div class="rp-pair">
    <div class="rp-pane">${jrWeekdayTable(name)}</div>
    <div class="rp-pane">${jrCountTable('Hora', hours)}</div>
  </div>`;
}

function jrSummary(metrics) {
  const leaders = jiraSearch.metricLeaders(metrics || {});
  return `<div class="mt-4">
    <p class="mb-1"><strong>Sub com mais tickets noturnos:</strong> ${jrEsc(leaders.nightSubsidiary)}</p>
    <p class="mb-0"><strong>Faixa de horário com mais tickets:</strong> ${jrEsc(leaders.busiestBand)}</p>
  </div>`;
}

function jrMoveText(row, transition) {
  const changes = (row.payload && row.payload.statusChanges) || [];
  const kept = transition === 'todo' || transition === 'clarification'
    ? changes.filter(change => change.kind === transition)
    : changes;
  return kept.map(change => change.text || `${change.from || '—'} → ${change.to || '—'}`).join('\n');
}

function jrKeyCell(row) {
  const key = row.key || '—';
  if (!row.url) return jrEsc(key);
  return `<a class="jr-key" href="${jrEsc(row.url)}" target="_blank" rel="noopener">${jrEsc(key)}</a>`;
}

function jrQueryMode() {
  const picked = document.querySelector('input[name="jrQuery"]:checked');
  return picked && picked.value === 'clarification' ? 'clarification' : 'weekly';
}

function jrSyncSearchButton() {
  const button = document.getElementById('jrSearch');
  if (!button) return;
  button.disabled = jrState.loading;
  button.innerHTML = jrState.loading
    ? '<i class="bi bi-hourglass-split"></i> Consultando…'
    : '<i class="bi bi-search"></i> Consultar';
}

function jrClarificationTable(rows, showLeave) {
  if (!rows.length) return '<p class="muted mb-0">Nenhum ticket.</p>';
  const head = showLeave
    ? '<th>Ticket</th><th>Enviado para Clarification</th><th>Saiu para</th><th>Status no período</th>'
    : '<th>Ticket</th><th>Enviado para Clarification</th>';
  return `<div class="table-wrap"><table class="table table-sm table-dark table-bordered mb-0">
      <thead><tr>${head}</tr></thead>
      <tbody>${rows.map(row => `<tr>
        <td>${jrKeyCell(row)}${row.summary ? ` <span class="jr-summary">${jrEsc(row.summary)}</span>` : ''}</td>
        <td>${jrEsc(row.sentLabel || '—')}</td>
        ${showLeave ? `<td>${jrEsc(row.leftTo || '—')}</td><td>${jrEsc(row.passedLabel || '—')}</td>` : ''}
      </tr>`).join('')}</tbody>
    </table></div>`;
}

function jrRenderClarification() {
  const body = document.getElementById('jrClarificationBody');
  if (!body) return;
  if (jrState.loading && jrState.query === 'clarification') {
    body.innerHTML = '<p class="muted mb-0">Consultando o Jira…</p>';
    return;
  }
  if (jrState.clarificationError) {
    body.innerHTML = `<div class="result-banner result-fail"><i class="bi bi-exclamation-triangle-fill"></i><div><div class="result-title">Consulta não concluída</div><div class="result-sub">${jrEsc(jrState.clarificationError)}</div></div></div>`;
    return;
  }
  const data = jrState.clarification;
  if (!data) {
    body.innerHTML = '<p class="muted mb-0">Consulte para ver os tickets que estavam em Clarification.</p>';
    return;
  }
  const left = Array.isArray(data.left) ? data.left : [];
  const still = Array.isArray(data.still) ? data.still : [];
  const note = data.truncated ? '<p class="muted mb-3">A busca atingiu o limite e pode haver mais tickets.</p>' : '';
  body.innerHTML = `${note}
    <h5 class="mb-2">Tickets que foram para Clarification e depois saíram</h5>
    <p class="muted mb-2">Estavam em Clarification e o status mudou depois.</p>
    ${jrClarificationTable(left, true)}
    <h5 class="mb-2 mt-4">Tickets que ainda estão em Clarification</h5>
    ${jrClarificationTable(still)}`;
}

function jrApplyQueryMode() {
  jrState.query = jrQueryMode();
  const clarification = jrState.query === 'clarification';
  const block = document.getElementById('jrClarification');
  const tickets = document.getElementById('jrTickets');
  const metrics = document.getElementById('jrMetrics');
  if (block) block.hidden = !clarification;
  if (tickets) tickets.hidden = clarification;
  if (metrics) metrics.hidden = clarification;
  if (clarification) jrRenderClarification();
}

function jrReadFilters() {
  const user = document.getElementById('jrUser').value.trim();
  const allDay = jrAllDayOn();
  const timeFrom = document.getElementById('jrFrom').value.slice(0, 5);
  const timeTo = document.getElementById('jrTo').value.slice(0, 5);
  const days = [...jrState.days];
  if (!allDay && (!timeFrom || !timeTo || timeFrom >= timeTo)) {
    return {
      error: timeFrom && timeTo && timeFrom >= timeTo
        ? 'O horário final precisa ser depois do inicial.'
        : 'Informe a faixa de horário.'
    };
  }
  if (!days.length) return { error: 'Escolha ao menos um dia.' };
  return {
    user,
    allDay,
    timeFrom: allDay ? '00:00' : timeFrom,
    timeTo: allDay ? '24:00' : timeTo,
    days
  };
}

function jrRenderResults() {
  const message = document.getElementById('jrMessage');
  const meta = document.getElementById('jrMeta');
  const table = document.getElementById('jrTable');
  if (!message || !meta || !table) return;
  jrRenderMetrics();
  jrSyncSearchButton();

  const counts = typeof jiraSearch !== 'undefined'
    ? jiraSearch.countMoves(jrState.issues)
    : { all: 0, todo: 0, clarification: 0 };
  const countAll = document.getElementById('jrCountAll');
  const countTodo = document.getElementById('jrCountTodo');
  const countClar = document.getElementById('jrCountClar');
  if (countAll) countAll.textContent = jrState.info ? ` (${counts.all})` : '';
  if (countTodo) countTodo.textContent = jrState.info ? ` (${counts.todo})` : '';
  if (countClar) countClar.textContent = jrState.info ? ` (${counts.clarification})` : '';

  if (jrState.loading) {
    message.innerHTML = '<p class="muted mb-0">Consultando o Jira…</p>';
    meta.innerHTML = '';
    table.innerHTML = '';
    return;
  }
  if (jrState.error) {
    message.innerHTML = `<div class="result-banner result-fail"><i class="bi bi-exclamation-triangle-fill"></i><div><div class="result-title">Consulta não concluída</div><div class="result-sub">${jrEsc(jrState.error)}</div></div></div>`;
    meta.innerHTML = '';
    table.innerHTML = '';
    return;
  }
  message.innerHTML = '';
  if (!jrState.info) {
    meta.innerHTML = '';
    table.innerHTML = '<p class="muted mb-0">Faça uma consulta para ver os tickets.</p>';
    return;
  }

  const notes = [];
  if (jrState.info.truncated) notes.push('A busca atingiu o limite e pode haver mais tickets.');
  if (Array.isArray(jrState.info.saved) && jrState.info.saved.length) {
    const savedLabel = jrState.info.saved.map(day => jrFmt(day.date)).join(', ');
    notes.push(`Já salvo, sem nova consulta ao Jira: ${savedLabel}.`);
  }
  const visible = jrFilter(jrState.issues, jrState.transition);
  const selected = jrState.transition === 'todo' ? counts.todo : jrState.transition === 'clarification' ? counts.clarification : counts.all;
  const noun = selected === 1 ? 'mudança' : 'mudanças';
  meta.innerHTML = `<p class="muted mb-2">${selected} ${noun} neste filtro.</p>${notes.map(note => `<p class="muted mb-2">${jrEsc(note)}</p>`).join('')}`;
  table.innerHTML = visible.length ? `<div class="table-wrap"><table class="table table-sm table-dark table-bordered mb-0">
      <thead><tr><th>Key</th><th>Summary</th><th>Movimento</th></tr></thead>
      <tbody>${visible.map(row => `<tr>
        <td>${jrKeyCell(row)}</td>
        <td class="jr-summary" title="${jrEsc(row.summary)}">${jrEsc(row.summary || '—')}</td>
        <td class="jr-move">${jrEsc(jrMoveText(row, jrState.transition) || '—')}</td>
      </tr>`).join('')}</tbody>
    </table></div>` : '<p class="muted mb-0">Nenhum ticket para este filtro.</p>';
}

async function jrConsultClarification(filters) {
  jrState.loading = true;
  jrState.clarificationError = '';
  jrSyncSearchButton();
  jrRenderClarification();
  try {
    const response = await fetch('/api/jira/clarification', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        user: filters.user,
        allDay: filters.allDay,
        timeFrom: filters.timeFrom,
        timeTo: filters.timeTo,
        days: filters.days
      }),
      signal: AbortSignal.timeout(JR_SEARCH_TIMEOUT_MS)
    });
    let data = null;
    try { data = await response.json(); } catch { data = null; }
    if (!response.ok) throw new Error(data && data.error || 'Não foi possível consultar o Jira.');
    jrState.clarification = {
      left: Array.isArray(data.left) ? data.left : [],
      still: Array.isArray(data.still) ? data.still : [],
      truncated: !!(data && data.truncated)
    };
    jrState.clarificationError = '';
  } catch (err) {
    jrState.clarification = null;
    if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      jrState.clarificationError = 'O Jira demorou demais para responder.';
    } else if (!err || err.message === 'Failed to fetch' || /NetworkError|Failed to fetch/i.test(err.message || '')) {
      jrState.clarificationError = 'Não foi possível consultar o Jira. Abra a ferramenta com node server.js.';
    } else {
      jrState.clarificationError = err.message || 'Não foi possível consultar o Jira.';
    }
  } finally {
    jrState.loading = false;
    jrSyncSearchButton();
    jrRenderClarification();
  }
}

async function jrConsult(event) {
  event.preventDefault();
  if (jrState.loading) return;
  const filters = jrReadFilters();
  jrApplyQueryMode();
  if (filters.error) {
    if (jrState.query === 'clarification') {
      jrState.clarificationError = filters.error;
      jrState.clarification = null;
      jrRenderClarification();
    } else {
      jrState.error = filters.error;
      jrState.info = null;
      jrState.issues = [];
      jrRenderResults();
    }
    return;
  }
  jrSaveUser(filters.user);
  if (jrState.query === 'clarification') {
    await jrConsultClarification(filters);
    return;
  }
  const { user, timeFrom, timeTo, days } = filters;
  jrState.loading = true;
  jrState.error = '';
  jrRenderResults();
  try {
    const response = await fetch('/api/jira/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ user, allDay: filters.allDay, timeFrom, timeTo, days }),
      signal: AbortSignal.timeout(JR_SEARCH_TIMEOUT_MS)
    });
    let data = null;
    try { data = await response.json(); } catch { data = null; }
    if (!response.ok) throw new Error(data && data.error || 'Não foi possível consultar o Jira.');
    jrState.info = data;
    jrState.range = { timeFrom, timeTo };
    jrState.issues = Array.isArray(data.issues) ? data.issues : [];
    jrState.error = '';
    jrState.period = 'current';
    jrMergeSaved(Array.isArray(data.saved) ? data.saved : []);
  } catch (err) {
    jrState.info = null;
    jrState.issues = [];
    if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      jrState.error = 'O Jira demorou demais para responder.';
    } else if (!err || err.message === 'Failed to fetch' || /NetworkError|Failed to fetch/i.test(err.message || '')) {
      jrState.error = 'Não foi possível consultar o Jira. Abra a ferramenta com node server.js.';
    } else {
      jrState.error = err.message || 'Não foi possível consultar o Jira.';
    }
  } finally {
    jrState.loading = false;
    jrRenderResults();
  }
}

const jlState = {
  loading: false,
  error: '',
  report: null,
  filters: { key: '', summary: '', sub: '', status: '', path: '' }
};

function jlRender() {
  const host = document.getElementById('jlReport');
  const button = document.getElementById('jlSearch');
  const advanced = !!(document.getElementById('jlAdvanced') && document.getElementById('jlAdvanced').checked);
  if (button) {
    button.disabled = jlState.loading;
    button.innerHTML = jlState.loading
      ? '<i class="bi bi-hourglass-split"></i> Consultando…'
      : '<i class="bi bi-search"></i> Consultar';
  }
  if (!host) return;
  if (jlState.loading) {
    host.innerHTML = '<p class="muted mb-0">Consultando o Jira…</p>';
    return;
  }
  if (jlState.error) {
    host.innerHTML = `<div class="result-banner result-fail"><i class="bi bi-exclamation-triangle-fill"></i><div><div class="result-title">Consulta não concluída</div><div class="result-sub">${jrEsc(jlState.error)}</div></div></div>`;
    return;
  }
  const report = jlState.report;
  if (!report) {
    host.innerHTML = '<p class="muted mb-0">Informe a sub, o label, ou os dois.</p>';
    return;
  }
  const issues = Array.isArray(report.issues) ? report.issues : [];
  const columns = advanced
    ? ['key', 'summary', 'sub', 'status', 'path']
    : ['key', 'summary', 'sub', 'status'];
  if (!advanced) jlState.filters.path = '';
  const filters = {};
  columns.forEach(column => {
    const current = jlState.filters[column] || '';
    const values = typeof jiraSearch !== 'undefined' && jiraSearch.browseColumnValues
      ? jiraSearch.browseColumnValues(issues, column)
      : [];
    filters[column] = current && values.includes(current) ? current : '';
    jlState.filters[column] = filters[column];
  });
  const visible = typeof jiraSearch !== 'undefined' && jiraSearch.browseFilterRows
    ? jiraSearch.browseFilterRows(issues, filters)
    : issues;
  const note = report.truncated ? '<p class="muted mb-3">A busca atingiu o limite e pode haver mais tickets.</p>' : '';
  const filterCell = column => {
    const values = typeof jiraSearch !== 'undefined' && jiraSearch.browseColumnValues
      ? jiraSearch.browseColumnValues(issues, column)
      : [];
    const current = filters[column] || '';
    const options = ['<option value="">Todos</option>'].concat(values.map(value => {
      const selected = value === current ? ' selected' : '';
      return `<option value="${jrEsc(value)}"${selected}>${jrEsc(value)}</option>`;
    }));
    return `<select class="form-select form-select-sm" data-jl-filter="${column}">${options.join('')}</select>`;
  };
  const pathHead = advanced ? '<th>Status percorridos</th>' : '';
  const pathFilter = advanced ? `<th>${filterCell('path')}</th>` : '';
  const rows = visible.map(row => {
    const path = advanced
      ? `<td>${jrEsc(Array.isArray(row.path) && row.path.length ? row.path.join(', ') : '—')}</td>`
      : '';
    return `<tr>
      <td>${jrKeyCell(row)}</td>
      <td>${jrEsc(row.summary || '—')}</td>
      <td>${jrEsc(row.sub || '—')}</td>
      <td>${jrEsc(row.status || '—')}</td>
      ${path}
    </tr>`;
  }).join('');
  const body = rows || '<tr><td colspan="5" class="muted">Nenhum ticket para este filtro.</td></tr>';
  const redoneRows = report.redone && Array.isArray(report.redone.labels) ? report.redone.labels : [];
  const redone = redoneRows.length ? `<h4 class="mt-4 mb-3">Redone</h4>${jlRedoneTable(redoneRows)}` : '';
  host.innerHTML = `${note}<div class="table-wrap"><table class="table table-sm table-dark table-bordered mb-0">
      <thead>
        <tr>
          <th>Ticket</th>
          <th>Descrição</th>
          <th>Sub</th>
          <th>Status</th>
          ${pathHead}
        </tr>
        <tr>
          <th>${filterCell('key')}</th>
          <th>${filterCell('summary')}</th>
          <th>${filterCell('sub')}</th>
          <th>${filterCell('status')}</th>
          ${pathFilter}
        </tr>
      </thead>
      <tbody>${body}</tbody>
    </table></div>${redone}`;
}

function jlRedoneTable(labels) {
  return `<div class="table-wrap"><table class="table table-sm table-dark table-bordered mb-0">
      <thead><tr><th>Label</th><th>Quantidade</th><th>Percentual</th></tr></thead>
      <tbody>${labels.map(item => `<tr>
        <td>${jrEsc(item.label)}</td>
        <td>${Number.isFinite(item.count) ? item.count : 0}</td>
        <td>${jrEsc(item.percent || '0%')}</td>
      </tr>`).join('')}</tbody>
    </table></div>`;
}

async function jlConsult(event) {
  if (event) event.preventDefault();
  if (jlState.loading) return;
  const subInput = document.getElementById('jlSub');
  const labelInput = document.getElementById('jlLabel');
  const sub = subInput ? subInput.value.trim() : '';
  const label = labelInput ? labelInput.value.trim() : '';
  const fromInput = document.getElementById('jlDateFrom');
  const toInput = document.getElementById('jlDateTo');
  const dateFrom = fromInput ? fromInput.value.trim() : '';
  const dateTo = toInput ? toInput.value.trim() : '';
  const advanced = !!(document.getElementById('jlAdvanced') && document.getElementById('jlAdvanced').checked);
  if (!sub && !label) {
    jlState.error = 'Informe a sub ou o label.';
    jlState.report = null;
    jlRender();
    return;
  }
  if (dateFrom && dateTo && dateFrom > dateTo) {
    jlState.error = 'A data final precisa ser igual ou depois da inicial.';
    jlState.report = null;
    jlRender();
    return;
  }
  jlState.loading = true;
  jlState.error = '';
  jlState.filters = { key: '', summary: '', sub: '', status: '', path: '' };
  jlRender();
  try {
    const response = await fetch('/api/jira/browse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ sub, label, dateFrom, dateTo, advanced }),
      signal: AbortSignal.timeout(JR_SEARCH_TIMEOUT_MS)
    });
    let data = null;
    try { data = await response.json(); } catch { data = null; }
    if (!response.ok) throw new Error(data && data.error || 'Não foi possível consultar o Jira.');
    jlState.report = {
      truncated: !!(data && data.truncated),
      issues: Array.isArray(data && data.issues) ? data.issues : [],
      redone: data && data.redone ? data.redone : null
    };
    jlState.error = '';
  } catch (err) {
    jlState.report = null;
    if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      jlState.error = 'O Jira demorou demais para responder.';
    } else if (!err || err.message === 'Failed to fetch' || /NetworkError|Failed to fetch/i.test(err.message || '')) {
      jlState.error = 'Não foi possível consultar o Jira. Abra a ferramenta com node server.js.';
    } else {
      jlState.error = err.message || 'Não foi possível consultar o Jira.';
    }
  } finally {
    jlState.loading = false;
    jlRender();
  }
}

const hxState = { loading: false, error: '', rows: null, report: null };

function hxMoment(moment) {
  return jrEsc(moment && moment.text ? moment.text : 'Não passou');
}

function hxPreviewHtml(rows) {
  const body = rows.map(row => `<tr>
    <td>${jrEsc(row.day || '—')}</td>
    <td>${jrEsc(row.sub || '—')}</td>
    <td>${jrEsc(row.campaign || '—')}</td>
    <td>${jrEsc(row.start || '—')}</td>
    <td>${jrEsc(row.end || '—')}</td>
    <td>${(row.keys || []).map(key => jrEsc(key)).join('<br>') || '—'}</td>
  </tr>`).join('');
  return `<section class="section-card">
    <h4 class="m-0 mb-3">Leitura da planilha</h4>
    <div class="table-wrap"><table class="table table-sm table-dark table-bordered mb-0">
      <thead><tr>
        <th>Day requested</th>
        <th>Sub</th>
        <th>Campaign</th>
        <th>Início BRT</th>
        <th>Fim BRT</th>
        <th>Tickets</th>
      </tr></thead>
      <tbody>${body}</tbody>
    </table></div>
  </section>`;
}

function hxRender() {
  const preview = document.getElementById('hxPreview');
  const host = document.getElementById('hxReport');
  const read = document.getElementById('hxRead');
  const button = document.getElementById('hxGenerate');
  if (read) read.disabled = hxState.loading;
  if (button) {
    button.disabled = hxState.loading || !hxState.rows;
    button.innerHTML = hxState.loading
      ? '<i class="bi bi-hourglass-split"></i> Consultando…'
      : '<i class="bi bi-clipboard-data"></i> Gerar relatório';
  }
  if (preview) {
    preview.innerHTML = hxState.rows ? hxPreviewHtml(hxState.rows) : '';
  }
  if (!host) return;
  if (hxState.loading) {
    host.innerHTML = '<p class="muted mb-0">Consultando os tickets…</p>';
    return;
  }
  if (hxState.error) {
    host.innerHTML = `<div class="result-banner result-fail"><i class="bi bi-exclamation-triangle-fill"></i><div><div class="result-title">Consulta não concluída</div><div class="result-sub">${jrEsc(hxState.error)}</div></div></div>`;
    return;
  }
  const groups = hxState.report && Array.isArray(hxState.report.groups) ? hxState.report.groups : null;
  if (!groups) {
    host.innerHTML = hxState.rows
      ? ''
      : '<p class="muted mb-0">Leia a planilha para ver a prévia. O Jira só é consultado depois.</p>';
    return;
  }
  host.innerHTML = groups.map(group => {
    const rows = (group.tickets || []).map(ticket => `<tr>
      <td>${jrEsc(ticket.key)}${ticket.error ? `<div class="muted">${jrEsc(ticket.error)}</div>` : ''}</td>
      <td>${jrEsc(ticket.day || '—')}</td>
      <td>${jrEsc(ticket.campaign || '—')}</td>
      <td>${jrEsc(ticket.start || '—')}</td>
      <td>${jrEsc(ticket.end || '—')}</td>
      <td>${hxMoment(ticket.created)}</td>
      <td>${hxMoment(ticket.inProgress)}</td>
      <td>${hxMoment(ticket.productionOk)}</td>
    </tr>`).join('');
    return `<section class="section-card">
      <h4 class="m-0 mb-3">${jrEsc(group.sub)}</h4>
      <div class="table-wrap"><table class="table table-sm table-dark table-bordered mb-0">
        <thead><tr>
          <th>Ticket</th>
          <th>Day requested</th>
          <th>Campaign</th>
          <th>Início BRT</th>
          <th>Fim BRT</th>
          <th>New</th>
          <th>IN PROGRESS</th>
          <th>PRODUCTION OK</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
      ${hxShiftCounts(group.windows)}
    </section>`;
  }).join('');
}

function hxShiftCounts(windows) {
  const list = Array.isArray(windows) ? windows : [];
  if (!list.length) return '';
  const rows = list.map(item => {
    const opened = item && item.opened ? item.opened : { inside: 0, before: 0 };
    const closed = item && item.closed ? item.closed : { inside: 0, after: 0 };
    return `<tr>
      <td>${jrEsc(item && item.day || '—')}</td>
      <td>${jrEsc(item && item.hours || '—')}</td>
      <td>${jrEsc(item && item.worked || 0)}</td>
      <td>${jrEsc(opened.inside)}</td>
      <td>${jrEsc(opened.before)}</td>
      <td>${jrEsc(closed.inside)}</td>
      <td>${jrEsc(closed.after || 0)}</td>
    </tr>`;
  }).join('');
  return `<div class="table-wrap mt-3"><table class="table table-sm table-dark table-bordered mb-0">
    <thead><tr>
      <th>Data</th>
      <th>Hora</th>
      <th>Tickets trabalhados</th>
      <th>Criados durante o plantão</th>
      <th>Criados anteriormente</th>
      <th>Fechados durante o plantão</th>
      <th>Fechados posteriormente</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

function hxRead(event) {
  event.preventDefault();
  if (hxState.loading) return;
  const paste = document.getElementById('hxPaste');
  const text = paste ? paste.value : '';
  hxState.report = null;
  hxState.rows = null;
  hxState.error = '';
  if (!text.trim()) {
    hxState.error = 'Cole a planilha.';
    hxRender();
    return;
  }
  try {
    const parsed = window.jiraSearch.parseOvertimeSheet(text);
    hxState.rows = parsed.rows;
  } catch (err) {
    hxState.error = err && err.message ? err.message : 'Não foi possível ler a planilha.';
  }
  hxRender();
}

async function hxConsult(event) {
  event.preventDefault();
  if (hxState.loading || !hxState.rows) return;
  hxState.loading = true;
  hxState.error = '';
  hxState.report = null;
  hxRender();
  try {
    const response = await fetch('/api/jira/overtime', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ rows: hxState.rows }),
      signal: AbortSignal.timeout(JR_SEARCH_TIMEOUT_MS)
    });
    let data = null;
    try { data = await response.json(); } catch { data = null; }
    if (!response.ok) throw new Error(data && data.error || 'Não foi possível consultar o Jira.');
    hxState.report = { groups: Array.isArray(data && data.groups) ? data.groups : [] };
    hxState.error = '';
  } catch (err) {
    hxState.report = null;
    if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      hxState.error = 'O Jira demorou demais para responder.';
    } else if (!err || err.message === 'Failed to fetch' || /NetworkError|Failed to fetch/i.test(err.message || '')) {
      hxState.error = 'Não foi possível consultar o Jira. Abra a ferramenta com node server.js.';
    } else {
      hxState.error = err.message || 'Não foi possível consultar o Jira.';
    }
  } finally {
    hxState.loading = false;
    hxRender();
  }
}

function hxInit() {
  const form = document.getElementById('hxForm');
  const generate = document.getElementById('hxGenerate');
  const paste = document.getElementById('hxPaste');
  if (form) form.addEventListener('submit', hxRead);
  if (generate) generate.addEventListener('click', hxConsult);
  if (paste) {
    paste.addEventListener('input', () => {
      if (!hxState.rows && !hxState.report) return;
      hxState.rows = null;
      hxState.report = null;
      hxState.error = '';
      hxRender();
    });
  }
}

function jlInit() {
  const form = document.getElementById('jlForm');
  if (!form) return;
  form.addEventListener('submit', jlConsult);
  const report = document.getElementById('jlReport');
  if (report) report.addEventListener('change', event => {
    const select = event.target.closest('[data-jl-filter]');
    if (!select) return;
    jlState.filters[select.dataset.jlFilter] = select.value;
    jlRender();
  });
  const advanced = document.getElementById('jlAdvanced');
  if (!advanced) return;
  advanced.addEventListener('change', () => {
    const issues = jlState.report && Array.isArray(jlState.report.issues) ? jlState.report.issues : [];
    const needsPath = advanced.checked && issues.length && issues.some(row => !Array.isArray(row.path));
    if (needsPath) jlConsult();
    else jlRender();
  });
}

async function jrInspectTicket(event) {
  event.preventDefault();
  const output = document.getElementById('jrInspectOut');
  const button = document.getElementById('jrInspect');
  const input = document.getElementById('jrInspectKey');
  if (!output || !button || !input) return;
  const key = input.value.trim();
  if (!/^[A-Z][A-Z0-9]+-\d+$/i.test(key)) {
    output.innerHTML = '<p class="muted mb-0">Informe a chave do ticket, como PROJ-123.</p>';
    return;
  }
  button.disabled = true;
  output.innerHTML = '<p class="muted mb-0">Consultando esse ticket…</p>';
  try {
    const response = await fetch('/api/jira/issue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ key }),
      signal: AbortSignal.timeout(120000)
    });
    let data = null;
    try { data = await response.json(); } catch { data = null; }
    if (!response.ok) throw new Error((data && data.error) || 'Não foi possível consultar o ticket.');
    const issue = data && Object.prototype.hasOwnProperty.call(data, 'issue') ? data.issue : null;
    const shown = typeof jiraSearch !== 'undefined' && jiraSearch.stripSecrets ? jiraSearch.stripSecrets(issue, '') : issue;
    output.innerHTML = `<pre class="jr-payload">${jrEsc(JSON.stringify(shown, null, 2))}</pre>`;
  } catch (err) {
    const message = err && (err.name === 'TimeoutError' || err.name === 'AbortError')
      ? 'O Jira demorou demais para responder.'
      : ((err && err.message) || 'Não foi possível consultar o ticket.');
    output.innerHTML = `<p class="muted mb-0">${jrEsc(message)}</p>`;
  } finally {
    button.disabled = false;
  }
}

function jrMergeSaved(days) {
  days.forEach(day => {
    const key = jrDayKey(day);
    jrState.savedDays = jrState.savedDays.filter(item => jrDayKey(item) !== key);
    jrState.savedDays.push(day);
    jrState.picked.add(key);
  });
  jrState.savedDays.sort((a, b) => a.date.localeCompare(b.date) || String(a.user).localeCompare(String(b.user), 'pt'));
}

async function jrLoadSaved() {
  try {
    const response = await fetch('/api/jira/metrics', { headers: { Accept: 'application/json' } });
    const data = await response.json();
    const days = data && Array.isArray(data.days) ? data.days : [];
    jrState.savedDays = days;
    jrState.notes = data && Array.isArray(data.notes) ? data.notes : [];
    days.forEach(day => jrState.picked.add(jrDayKey(day)));
    if (!jrState.info && days.length) jrState.period = 'saved';
  } catch {
    /* a lista salva fica vazia se o servidor local não responder */
  }
  jrRenderResults();
  jrRenderNotes();
}

function jrSelectedDay() {
  const active = document.querySelector('#rpDays [data-rp-day].active');
  if (!active) return { id: '', date: '', name: '' };
  const name = active.querySelector('.country-tab-name');
  return {
    id: active.dataset.rpDay || '',
    date: active.dataset.rpDate || '',
    name: name ? name.textContent.trim() : ''
  };
}

function jrNoteDateValue() {
  const input = document.getElementById('jrNoteDate');
  if (input && /^\d{4}-\d{2}-\d{2}$/.test(input.value)) return input.value;
  return jrSelectedDay().date;
}

function jrSyncNoteDate(force) {
  const input = document.getElementById('jrNoteDate');
  const selected = jrSelectedDay();
  if (!input || !selected.date) return;
  if (force || !input.value) input.value = selected.date;
}

function jrRenderNotes() {
  const status = document.getElementById('jrNoteStatus');
  const list = document.getElementById('jrNoteList');
  const dayLine = document.getElementById('jrNoteDay');
  const date = jrNoteDateValue();
  if (dayLine) {
    dayLine.textContent = date ? `Esta anotação entra em ${jrFmt(date)}.` : 'Informe a data da anotação.';
  }
  if (status) status.textContent = jrState.noteStatus;
  const cancel = document.getElementById('jrNoteCancel');
  const save = document.getElementById('jrNoteSave');
  if (cancel) cancel.hidden = !jrState.noteId;
  if (save) save.innerHTML = jrState.noteId
    ? '<i class="bi bi-save"></i> Salvar alterações'
    : '<i class="bi bi-save"></i> Salvar anotação';
  if (!list) return;
  const notes = (Array.isArray(jrState.notes) ? jrState.notes : []).filter(note => note.date === date);
  if (!date) {
    list.innerHTML = '';
    return;
  }
  if (!notes.length) {
    list.innerHTML = '<p class="muted mb-0">Nenhuma anotação nesta data.</p>';
    return;
  }
  list.innerHTML = notes.map(note => `<article class="border rounded p-3 mb-2">
      <div class="d-flex flex-wrap align-items-center justify-content-between gap-2">
        <div>
          <strong>${jrEsc(note.title)}</strong>
          <span class="muted"> · ${jrEsc(jrFmt(note.date))} · ${jrEsc((note.subsidiaries || []).join(', '))}${note.priority ? ' · Priority request' : ''}</span>
        </div>
        <button type="button" class="btn btn-sm btn-outline-secondary" data-jr-edit="${jrEsc(note.id)}">Editar</button>
      </div>
      <p class="mb-0 mt-2">${jrEsc(note.description).replace(/\n/g, '<br>')}</p>
    </article>`).join('');
}

function jrClearNoteForm() {
  jrState.noteId = '';
  const title = document.getElementById('jrNoteTitle');
  const body = document.getElementById('jrNoteBody');
  const priority = document.getElementById('jrNotePriority');
  if (title) title.value = '';
  if (body) body.value = '';
  if (priority) priority.checked = false;
  document.querySelectorAll('input[name="jrNoteSub"]').forEach(box => { box.checked = false; });
}

function jrEditNote(id) {
  const note = (jrState.notes || []).find(item => item && item.id === id);
  if (!note) return;
  jrState.noteId = note.id;
  document.getElementById('jrNoteTitle').value = note.title || '';
  document.getElementById('jrNoteBody').value = note.description || '';
  const date = document.getElementById('jrNoteDate');
  if (date) date.value = note.date || '';
  document.getElementById('jrNotePriority').checked = note.priority === true;
  const subs = new Set(note.subsidiaries || []);
  document.querySelectorAll('input[name="jrNoteSub"]').forEach(box => { box.checked = subs.has(box.value); });
  jrState.noteStatus = 'Editando a anotação salva. Salvar atualiza essa anotação.';
  jrRenderNotes();
}

async function jrSaveNote(event) {
  event.preventDefault();
  if (jrState.noteSaving) return;
  const title = document.getElementById('jrNoteTitle').value.trim();
  const description = document.getElementById('jrNoteBody').value.trim();
  const subsidiaries = [...document.querySelectorAll('input[name="jrNoteSub"]:checked')].map(box => box.value);
  const date = jrNoteDateValue();
  const priority = !!document.getElementById('jrNotePriority').checked;
  if (!date || !title || !description || !subsidiaries.length) {
    jrState.noteStatus = 'Informe a data, o título, a descrição e ao menos uma subsidiary.';
    jrRenderNotes();
    return;
  }
  jrState.noteSaving = true;
  jrState.noteStatus = 'Salvando…';
  jrRenderNotes();
  try {
    const editing = jrState.noteId;
    const payload = { date, title, description, subsidiaries, priority };
    if (editing) payload.id = editing;
    const response = await fetch('/api/jira/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await response.json();
    if (!response.ok) throw new Error((data && data.error) || 'Não foi possível salvar a anotação.');
    jrState.notes = Array.isArray(data.notes) ? data.notes : [];
    jrClearNoteForm();
    jrState.noteStatus = editing ? `Anotação atualizada em ${jrFmt(date)}.` : `Anotação salva em ${jrFmt(date)}.`;
    jrRenderResults();
  } catch (err) {
    jrState.noteStatus = err.message || 'Não foi possível salvar a anotação.';
  } finally {
    jrState.noteSaving = false;
    jrRenderNotes();
  }
}

function jsAllDayOn() {
  const box = document.getElementById('jsAllDay');
  return !!(box && box.checked);
}

function jsApplyAllDay() {
  const allDay = jsAllDayOn();
  ['jsFrom', 'jsTo'].forEach(id => {
    const input = document.getElementById(id);
    if (input) input.disabled = allDay;
  });
  document.querySelectorAll('#jsSlots button').forEach(button => {
    button.disabled = allDay;
  });
}

function jsRenderSlots() {
  const host = document.getElementById('jsSlots');
  const from = document.getElementById('jsFrom');
  const to = document.getElementById('jsTo');
  if (!host || !from || !to) return;
  const start = from.value.slice(0, 5);
  const end = to.value.slice(0, 5);
  host.innerHTML = JR_SLOTS.map(slot => {
    const on = slot.from === start && slot.to === end;
    const cls = on ? 'btn-samsung' : 'btn-outline-secondary';
    return `<button type="button" class="btn btn-sm ${cls}" data-js-from="${slot.from}" data-js-to="${slot.to}">${slot.label}</button>`;
  }).join('');
  jsApplyAllDay();
}

function jsRenderDays() {
  const host = document.getElementById('jsDays');
  const label = document.getElementById('jsWeekLabel');
  const extra = document.getElementById('jsExtraDays');
  if (!host || !label || !extra) return;
  const dates = jrWeekDates(jsState.weekStart);
  label.textContent = `${jrFmt(dates[0].date)} – ${jrFmt(dates[6].date)}`;
  host.innerHTML = dates.map(day => {
    const checked = jsState.days.has(day.date) ? ' checked' : '';
    const shortDate = `${day.date.slice(8, 10)}/${day.date.slice(5, 7)}`;
    return `<label class="rp-check"><input type="checkbox" data-js-day="${day.date}"${checked}> ${jrEsc(day.short)} ${shortDate}</label>`;
  }).join('');
  const outside = [...jsState.days].filter(day => !dates.some(item => item.date === day)).sort();
  extra.innerHTML = outside.map(day => (
    `<button type="button" class="btn btn-sm btn-outline-secondary" data-js-drop="${day}">${jrFmt(day)} <i class="bi bi-x"></i></button>`
  )).join('');
}

function jsAverage(metric) {
  return metric && metric.average ? metric.average : '—';
}

function jsAfter(metric) {
  const count = metric && Number.isFinite(metric.count) ? metric.count : 0;
  const after = metric && Number.isFinite(metric.after18) ? metric.after18 : 0;
  return `${after} de ${count}`;
}

function jsRenderReport() {
  const host = document.getElementById('jsReport');
  const button = document.getElementById('jsSearch');
  if (button) {
    button.disabled = jsState.loading;
    button.innerHTML = jsState.loading
      ? '<i class="bi bi-hourglass-split"></i> Consultando…'
      : '<i class="bi bi-search"></i> Consultar';
  }
  if (!host) return;
  if (jsState.loading) {
    host.innerHTML = '<p class="muted mb-0">Consultando o Jira…</p>';
    return;
  }
  if (jsState.error) {
    host.innerHTML = `<div class="result-banner result-fail"><i class="bi bi-exclamation-triangle-fill"></i><div><div class="result-title">Consulta não concluída</div><div class="result-sub">${jrEsc(jsState.error)}</div></div></div>`;
    return;
  }
  const report = jsState.report;
  if (!report) {
    host.innerHTML = '<p class="muted mb-0">Consulte para ver Chile, Peru, Colombia e Mexico.</p>';
    return;
  }
  const note = report.truncated ? '<p class="muted mb-3">A busca atingiu o limite e pode haver mais tickets.</p>' : '';
  const subs = Array.isArray(report.subs) ? report.subs : [];
  const manyDays = jsState.days.size > 1;
  const ticketsHeader = manyDays ? 'Tickets abertos' : 'Tickets abertos no dia';
  const todoHeader = manyDays ? 'Request → To do' : 'Request → To do no dia';
  const rows = subs.map(sub => `<tr>
      <td>${jrEsc(sub.code)}</td>
      <td>${Number.isFinite(sub.tickets) ? sub.tickets : 0}</td>
      <td>${jrEsc(sub.createdBand || '—')}</td>
      <td>${jrEsc(jsAfter(sub.created))}</td>
      <td>${jrEsc(jsAverage(sub.newStay))}</td>
      <td>${jrEsc(jsAfter(sub.newRequest))}</td>
      <td>${sub.requestTodo && Number.isFinite(sub.requestTodo.count) ? sub.requestTodo.count : 0}</td>
      <td>${jrEsc(jsAfter(sub.requestTodo))}</td>
      <td>${sub.requestClarification && Number.isFinite(sub.requestClarification.count) ? sub.requestClarification.count : 0}</td>
      <td>${Number.isFinite(sub.previousTodo) ? sub.previousTodo : 0}</td>
    </tr>`).join('');
  jsState.lists = {};
  jsState.listSeq = 0;
  host.innerHTML = `${note}${jsSubsLead(report)}<div class="table-wrap"><table class="table table-sm table-dark table-bordered mb-0">
      <thead><tr>
        <th>Sub</th>
        <th>${jrEsc(ticketsHeader)}</th>
        <th>Faixa com mais criações</th>
        <th>Criados depois das 18:00 (new)</th>
        <th>Média em New</th>
        <th>New → Request depois das 18:00</th>
        <th>${jrEsc(todoHeader)}</th>
        <th>To do depois das 18:00</th>
        <th>Request → Clarification</th>
        <th>Request → To do vindo de dias anteriores</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    ${jsShareTable(report.share)}
    ${jsSubPanels(subs, report.all || jsAllSubs(subs))}
    <dialog id="jsTickets" class="js-dialog">
      <div class="js-dialog-card">
        <div class="d-flex justify-content-between align-items-center gap-3 mb-3">
          <h4 class="m-0" id="jsTicketsTitle"></h4>
          <button type="button" class="btn btn-sm btn-outline-light" data-js-close>Fechar</button>
        </div>
        <div id="jsTicketsList"></div>
      </div>
    </dialog>`;
}

function jsLeadLines(lines) {
  return (lines || []).map(line => `<p class="mb-1">${jrEsc(line)}</p>`).join('');
}

function jsSubsLead(report) {
  const lead = report && report.lead;
  if (!lead || !Array.isArray(lead.period) || !Array.isArray(lead.night)) return '';
  return `<div class="mt-3 mb-4">
    ${jsLeadLines(lead.period)}
    <p class="mb-1">&nbsp;</p>
    <p class="mb-1"><strong>Night report</strong></p>
    ${jsLeadLines(lead.night)}
  </div>`;
}

function jsShareTable(share) {
  const subs = share && Array.isArray(share.subs) ? share.subs : [];
  if (!subs.length) return '';
  const clarificationTotal = Number.isFinite(share.clarificationTotal) ? share.clarificationTotal : 0;
  const redoneTotal = Number.isFinite(share.redoneTotal) ? share.redoneTotal : 0;
  const body = subs.map(sub => `<tr>
      <td>${jrEsc(sub.code)} <span class="muted">${jrEsc(sub.name || '')}</span></td>
      <td class="num">${Number.isFinite(sub.clarification) ? sub.clarification : 0}</td>
      <td>${jrEsc(sub.clarificationPercent || '0%')}</td>
      <td class="num">${Number.isFinite(sub.redone) ? sub.redone : 0}</td>
      <td>${jrEsc(sub.redonePercent || '0%')}</td>
    </tr>`).join('');
  const clarificationPercent = clarificationTotal ? '100%' : '0%';
  const redonePercent = redoneTotal ? '100%' : '0%';
  return `<div class="table-wrap mt-4"><table class="table table-sm table-dark table-bordered mb-0">
      <thead><tr>
        <th>Sub</th>
        <th>Clarification</th>
        <th>%</th>
        <th>Redone</th>
        <th>%</th>
      </tr></thead>
      <tbody>${body}</tbody>
      <tfoot><tr>
        <th>Total</th>
        <th class="num">${clarificationTotal}</th>
        <th>${clarificationPercent}</th>
        <th class="num">${redoneTotal}</th>
        <th>${redonePercent}</th>
      </tr></tfoot>
    </table></div>`;
}

function jsQty(count, tickets, title) {
  const id = `jsq${jsState.listSeq}`;
  jsState.listSeq += 1;
  jsState.lists[id] = Array.isArray(tickets) ? tickets : [];
  return `<button type="button" class="js-qty" data-js-qty="${jrEsc(id)}" data-js-title="${jrEsc(title)}">${count}</button>`;
}

function jsDetailTable(caption, head, body, totalLabel, totalCount, totalTickets, totalTitle) {
  return `<div class="table-wrap rp-fit"><table class="table table-sm table-dark table-bordered mb-0 rp-table">
    <thead><tr><th>${jrEsc(caption)}</th><th>${jrEsc(head)}</th></tr></thead>
    <tbody>${body}</tbody>
    <tfoot><tr><th>${jrEsc(totalLabel)}</th><th class="num">${jsQty(totalCount, totalTickets, totalTitle)}</th></tr></tfoot>
  </table></div>`;
}

function jsWeekdayDetail(sub, detail) {
  const days = detail.weekdays || [];
  const quantityBody = days.map(day => {
    const tickets = day.tickets || [];
    return `<tr><th>${jrEsc(day.label)}</th><td class="num">${jsQty(tickets.length, tickets, `${sub.name} · ${day.label}`)}</td></tr>`;
  }).join('');
  const created = days.flatMap(day => day.tickets || []);
  const splitBody = days.map(day => {
    const todo = day.todo || [];
    const clarification = day.clarification || [];
    return `<tr>
      <th>${jrEsc(day.label)}</th>
      <td class="num">${jsQty(todo.length, todo, `${sub.name} · ${day.label} · To do`)}</td>
      <td class="num">${jsQty(clarification.length, clarification, `${sub.name} · ${day.label} · Clarification`)}</td>
    </tr>`;
  }).join('');
  const todo = days.flatMap(day => day.todo || []);
  const clarification = days.flatMap(day => day.clarification || []);
  return `${jsDetailTable('Dia', 'Quantidade', quantityBody, 'Total', created.length, created, `${sub.name} · Dias`)}
    <div class="mt-3"><div class="table-wrap rp-fit"><table class="table table-sm table-dark table-bordered mb-0 rp-table">
      <thead><tr><th>Dia</th><th>To do</th><th>Clarification</th></tr></thead>
      <tbody>${splitBody}</tbody>
      <tfoot><tr>
        <th>Total</th>
        <th class="num">${jsQty(todo.length, todo, `${sub.name} · To do`)}</th>
        <th class="num">${jsQty(clarification.length, clarification, `${sub.name} · Clarification`)}</th>
      </tr></tfoot>
    </table></div></div>`;
}

function jsHourDetail(sub, detail) {
  const hours = detail.hours || [];
  const body = hours.map(band => {
    const tickets = band.tickets || [];
    return `<tr><th>${jrEsc(band.label)}</th><td class="num">${jsQty(tickets.length, tickets, `${sub.name} · ${band.label}`)}</td></tr>`;
  }).join('');
  const all = hours.flatMap(band => band.tickets || []);
  return jsDetailTable('Hora', 'Quantidade', body, 'Total', all.length, all, `${sub.name} · Horas`);
}

function jsMoveDetail(sub, detail) {
  const moves = detail.moves || [];
  const body = moves.map(row => {
    const tickets = row.tickets || [];
    return `<tr><th>${jrEsc(row.label)}</th><td class="num">${jsQty(tickets.length, tickets, `${sub.name} · ${row.label}`)}</td></tr>`;
  }).join('');
  const all = moves.flatMap(row => row.tickets || []);
  return jsDetailTable('Tipo de movimentação', 'Mudanças', body, 'Total', all.length, all, `${sub.name} · Tipo de movimentação`);
}

function jsPromotionDetail(sub, detail) {
  const rows = detail.promotions && detail.promotions.length ? detail.promotions : [{ label: 'Nenhum', tickets: [] }];
  const body = rows.map(row => {
    const tickets = row.tickets || [];
    return `<tr><th>${jrEsc(row.label)}</th><td class="num">${jsQty(tickets.length, tickets, `${sub.name} · ${row.label}`)}</td></tr>`;
  }).join('');
  const all = (detail.promotions || []).flatMap(row => row.tickets || []);
  return jsDetailTable('Type of promotion', 'Quantidade', body, 'Total', all.length, all, `${sub.name} · Type of promotion`);
}

function jsRedoneDetail(sub, detail) {
  const labels = detail.redone && Array.isArray(detail.redone.labels) ? detail.redone.labels : [];
  const sum = detail.redone && Number.isFinite(detail.redone.sum)
    ? detail.redone.sum
    : labels.reduce((count, item) => count + (Number.isFinite(item.count) ? item.count : 0), 0);
  const body = labels.map(item => {
    const tickets = item.tickets || [];
    const count = Number.isFinite(item.count) ? item.count : tickets.length;
    return `<tr>
      <td>${jrEsc(item.label)}</td>
      <td class="num">${jsQty(count, tickets, `${sub.name} · ${item.label}`)}</td>
      <td>${jrEsc(item.percent || '0%')}</td>
    </tr>`;
  }).join('');
  return `<h4 class="mt-4 mb-3">Redone</h4><div class="table-wrap"><table class="table table-sm table-dark table-bordered mb-0">
      <thead><tr><th>Label</th><th>Quantidade</th><th>Percentual</th></tr></thead>
      <tbody>${body}</tbody>
    </table></div><p class="mt-2 mb-0"><strong>Soma total das labels:</strong> ${sum}</p>`;
}

function jsAllSubs(subs) {
  if (typeof jiraSearch === 'undefined' || typeof jiraSearch.allSubsDetail !== 'function') return null;
  return jiraSearch.allSubsDetail(subs);
}

function jsSubPanels(subs, all) {
  const blocks = [];
  if (all) blocks.push({ name: 'All subs', code: '', detail: all });
  (subs || []).forEach(sub => blocks.push(sub));
  return `<div class="js-panels">${blocks.map(sub => {
    const detail = sub.detail || { weekdays: [], hours: [], moves: [], promotions: [] };
    const code = sub.code ? ` <span class="muted">${jrEsc(sub.code)}</span>` : '';
    return `<details class="js-sub">
      <summary>${jrEsc(sub.name)}${code}</summary>
      <div class="js-sub-body">
        <div class="rp-pair">
          <div class="rp-pane">${jsWeekdayDetail(sub, detail)}</div>
          <div class="rp-pane">${jsHourDetail(sub, detail)}</div>
        </div>
        <div class="rp-pair mt-3">
          <div class="rp-pane">${jsMoveDetail(sub, detail)}</div>
          <div class="rp-pane">${jsPromotionDetail(sub, detail)}</div>
        </div>
        ${jsRedoneDetail(sub, detail)}
      </div>
    </details>`;
  }).join('')}</div>`;
}

function jsOpenTickets(title, tickets) {
  const dialog = document.getElementById('jsTickets');
  if (!dialog) return;
  const heading = document.getElementById('jsTicketsTitle');
  const list = document.getElementById('jsTicketsList');
  if (heading) heading.textContent = title || '';
  if (list) {
    const rows = Array.isArray(tickets) ? tickets : [];
    list.innerHTML = rows.length
      ? `<ul class="js-ticket-list">${rows.map(item => {
        const key = item && item.key ? item.key : '—';
        const url = item && item.url ? item.url : '';
        const label = url
          ? `<a class="jr-key" href="${jrEsc(url)}" target="_blank" rel="noopener">${jrEsc(key)}</a>`
          : jrEsc(key);
        return `<li>${label}</li>`;
      }).join('')}</ul>`
      : '<p class="muted mb-0">Nenhum ticket.</p>';
  }
  if (typeof dialog.showModal === 'function' && !dialog.open) dialog.showModal();
  else dialog.setAttribute('open', '');
}

function jsReadFilters() {
  const allDay = jsAllDayOn();
  const timeFrom = document.getElementById('jsFrom').value.slice(0, 5);
  const timeTo = document.getElementById('jsTo').value.slice(0, 5);
  const days = [...jsState.days];
  if (!allDay && (!timeFrom || !timeTo || timeFrom >= timeTo)) {
    return {
      error: timeFrom && timeTo && timeFrom >= timeTo
        ? 'O horário final precisa ser depois do inicial.'
        : 'Informe a faixa de horário.'
    };
  }
  if (!days.length) return { error: 'Escolha ao menos um dia.' };
  return { allDay, timeFrom, timeTo, days };
}

async function jsConsult(event) {
  event.preventDefault();
  if (jsState.loading) return;
  const filters = jsReadFilters();
  if (filters.error) {
    jsState.error = filters.error;
    jsState.report = null;
    jsRenderReport();
    return;
  }
  jsState.loading = true;
  jsState.error = '';
  jsRenderReport();
  try {
    const response = await fetch('/api/jira/subs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        allDay: filters.allDay,
        timeFrom: filters.timeFrom,
        timeTo: filters.timeTo,
        days: filters.days
      }),
      signal: AbortSignal.timeout(JR_SEARCH_TIMEOUT_MS)
    });
    let data = null;
    try { data = await response.json(); } catch { data = null; }
    if (!response.ok) throw new Error(data && data.error || 'Não foi possível consultar o Jira.');
    jsState.report = {
      truncated: !!(data && data.truncated),
      subs: Array.isArray(data.subs) ? data.subs : [],
      share: data && data.share ? data.share : null,
      all: data && data.all ? data.all : null,
      lead: data && data.lead ? data.lead : null
    };
    jsState.error = '';
  } catch (err) {
    jsState.report = null;
    if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      jsState.error = 'O Jira demorou demais para responder.';
    } else if (!err || err.message === 'Failed to fetch' || /NetworkError|Failed to fetch/i.test(err.message || '')) {
      jsState.error = 'Não foi possível consultar o Jira. Abra a ferramenta com node server.js.';
    } else {
      jsState.error = err.message || 'Não foi possível consultar o Jira.';
    }
  } finally {
    jsState.loading = false;
    jsRenderReport();
  }
}

function jsInit() {
  const form = document.getElementById('jsForm');
  if (!form || jsState.weekStart) return;
  const today = jrToday();
  jsState.weekStart = jrMonday(today);
  jsState.days = new Set([today]);
  jsRenderSlots();
  jsRenderDays();
  jsRenderReport();
  document.getElementById('jsPrevWeek').addEventListener('click', () => {
    jsState.weekStart = jrAddDays(jsState.weekStart, -7);
    jsRenderDays();
  });
  document.getElementById('jsNextWeek').addEventListener('click', () => {
    jsState.weekStart = jrAddDays(jsState.weekStart, 7);
    jsRenderDays();
  });
  document.getElementById('jsDays').addEventListener('change', event => {
    const box = event.target.closest('[data-js-day]');
    if (!box) return;
    if (box.checked) jsState.days.add(box.dataset.jsDay);
    else jsState.days.delete(box.dataset.jsDay);
  });
  document.getElementById('jsExtraDays').addEventListener('click', event => {
    const btn = event.target.closest('[data-js-drop]');
    if (!btn) return;
    jsState.days.delete(btn.dataset.jsDrop);
    jsRenderDays();
  });
  document.getElementById('jsSlots').addEventListener('click', event => {
    const btn = event.target.closest('[data-js-from]');
    if (!btn) return;
    document.getElementById('jsFrom').value = btn.dataset.jsFrom;
    document.getElementById('jsTo').value = btn.dataset.jsTo;
    jsRenderSlots();
  });
  document.getElementById('jsFrom').addEventListener('input', jsRenderSlots);
  document.getElementById('jsTo').addEventListener('input', jsRenderSlots);
  const allDay = document.getElementById('jsAllDay');
  if (allDay) allDay.addEventListener('change', jsApplyAllDay);
  form.addEventListener('submit', jsConsult);
  const report = document.getElementById('jsReport');
  if (report) report.addEventListener('click', event => {
    const close = event.target.closest('[data-js-close]');
    if (close) {
      const dialog = document.getElementById('jsTickets');
      if (dialog && typeof dialog.close === 'function' && dialog.open) dialog.close();
      else if (dialog) dialog.removeAttribute('open');
      return;
    }
    const qty = event.target.closest('[data-js-qty]');
    if (!qty) return;
    jsOpenTickets(qty.getAttribute('data-js-title') || '', jsState.lists[qty.getAttribute('data-js-qty')] || []);
  });
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => {
    const screen = document.getElementById('jrForm');
    if (!screen) return;
    const today = jrToday();
    jrState.weekStart = jrMonday(today);
    jrState.days = new Set([today]);
    const savedUser = jrLoadUser();
    if (savedUser) document.getElementById('jrUser').value = savedUser;
    jrRenderSlots();
    jrRenderDays();
    jrSyncNoteDate(true);
    jrRenderResults();
    jrApplyQueryMode();
    jrLoadSaved();
    jsInit();
    jlInit();
    hxInit();

    document.getElementById('jrPrevWeek').addEventListener('click', () => {
      jrState.weekStart = jrAddDays(jrState.weekStart, -7);
      jrRenderDays();
    });
    document.getElementById('jrNextWeek').addEventListener('click', () => {
      jrState.weekStart = jrAddDays(jrState.weekStart, 7);
      jrRenderDays();
    });
    document.getElementById('jrDays').addEventListener('change', event => {
      const box = event.target.closest('[data-jr-day]');
      if (!box) return;
      if (box.checked) jrState.days.add(box.dataset.jrDay);
      else jrState.days.delete(box.dataset.jrDay);
    });
    document.getElementById('jrExtraDays').addEventListener('click', event => {
      const btn = event.target.closest('[data-jr-drop]');
      if (!btn) return;
      jrState.days.delete(btn.dataset.jrDrop);
      jrRenderDays();
    });
    document.getElementById('jrSlots').addEventListener('click', event => {
      const btn = event.target.closest('[data-jr-from]');
      if (!btn) return;
      document.getElementById('jrFrom').value = btn.dataset.jrFrom;
      document.getElementById('jrTo').value = btn.dataset.jrTo;
      jrRenderSlots();
    });
    document.getElementById('jrFrom').addEventListener('input', jrRenderSlots);
    document.getElementById('jrTo').addEventListener('input', jrRenderSlots);
    const allDay = document.getElementById('jrAllDay');
    if (allDay) allDay.addEventListener('change', jrApplyAllDay);
    document.getElementById('jrUser').addEventListener('input', () => {
      jrSaveUser(document.getElementById('jrUser').value);
      jrRenderResults();
    });
    document.getElementById('jrForm').addEventListener('submit', jrConsult);
    document.getElementById('jrForm').addEventListener('change', event => {
      if (event.target && event.target.name === 'jrQuery') jrApplyQueryMode();
    });
    const inspectForm = document.getElementById('jrInspectForm');
    if (inspectForm) inspectForm.addEventListener('submit', jrInspectTicket);
    document.getElementById('jrNoteForm').addEventListener('submit', jrSaveNote);
    const noteList = document.getElementById('jrNoteList');
    if (noteList) noteList.addEventListener('click', event => {
      const button = event.target.closest('[data-jr-edit]');
      if (!button) return;
      jrEditNote(button.dataset.jrEdit);
    });
    const noteCancel = document.getElementById('jrNoteCancel');
    if (noteCancel) noteCancel.addEventListener('click', () => {
      jrClearNoteForm();
      jrState.noteStatus = '';
      jrRenderNotes();
    });
    const reportTabs = document.getElementById('jrReportTabs');
    if (reportTabs) reportTabs.addEventListener('click', event => {
      const tab = event.target.closest('[data-jr-tab]');
      if (!tab) return;
      const selected = tab.dataset.jrTab;
      const panels = {
        jira: 'jrTabJira',
        subs: 'jrTabSubs',
        browse: 'jrTabBrowse',
        notes: 'jrTabNotes',
        overtime: 'jrTabOvertime'
      };
      Object.entries(panels).forEach(([name, id]) => {
        const panel = document.getElementById(id);
        if (panel) panel.hidden = name !== selected;
      });
      reportTabs.querySelectorAll('[data-jr-tab]').forEach(button => {
        button.classList.toggle('active', button === tab);
      });
    });
    const reportDays = document.getElementById('rpDays');
    if (reportDays) reportDays.addEventListener('click', () => {
      jrSyncNoteDate(true);
      jrRenderNotes();
    });
    const noteDate = document.getElementById('jrNoteDate');
    if (noteDate) noteDate.addEventListener('input', jrRenderNotes);
    const applyMove = event => {
      const radio = event.target.closest('input[name="jrMove"]');
      if (!radio) return;
      jrState.transition = radio.value;
      jrRenderResults();
    };
    document.getElementById('jrMoves').addEventListener('change', applyMove);
    document.getElementById('jrMoves').addEventListener('click', applyMove);
    const metrics = document.getElementById('jrMetrics');
    metrics.addEventListener('change', event => {
      const weekend = event.target.closest('[data-jr-weekend]');
      if (weekend) {
        jrState.hideWeekend = weekend.checked;
        jrRenderMetrics();
        return;
      }
      const period = event.target.closest('input[name="jrPeriod"]');
      if (period) {
        jrState.period = period.value === 'saved' ? 'saved' : 'current';
        jrRenderResults();
        return;
      }
      const picked = event.target.closest('[data-jr-picked]');
      if (!picked) return;
      if (picked.checked) jrState.picked.add(picked.dataset.jrPicked);
      else jrState.picked.delete(picked.dataset.jrPicked);
      jrRenderResults();
    });
  });
}
