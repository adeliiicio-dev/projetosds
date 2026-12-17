/* ===== Report v2: monta a busca read-only e lê o payload do Jira ===== */

const JIRA_PAGE_SIZE = 50;
const JIRA_MAX_ISSUES = 1000;
const JIRA_FIELDS = ['summary', 'status', 'assignee', 'updated', 'issuetype'];
const CLARIFICATION_FIELDS = ['summary', 'status', 'issuetype'];
const TRIAGE_ISSUE_TYPES = ['Knox Approval', 'Customer Success', '3PD Project', 'Operations'];
const COE_SUBSIDIARIES_NAME = 'COE_subsidiaries';
const PROMOTION_FIELD_ID = 'customfield_25803';
const JIRA_TZ = 'America/Sao_Paulo';

function fail(status, message) {
  const err = new Error(message);
  err.status = status;
  throw err;
}

function isTime(value) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function toMinutes(value) {
  const [hour, minute] = value.split(':').map(Number);
  return hour * 60 + minute;
}

function isIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function minuteBefore(value) {
  const total = toMinutes(value) - 1;
  const hour = Math.floor(total / 60);
  const minute = total % 60;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function jqlQuote(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function jiraStamp(day, time) {
  return `${day.replace(/-/g, '/')} ${time}`;
}

function assertSearchInput(input) {
  if (!input || typeof input !== 'object') fail(400, 'Filtros inválidos.');
  const user = String(input.user || '').trim();
  const names = searchUsers(user);
  const allDay = input.allDay === true;
  const timeFrom = String(input.timeFrom || '').trim().slice(0, 5);
  const timeTo = String(input.timeTo || '').trim().slice(0, 5);
  const days = Array.isArray(input.days) ? input.days.map(day => String(day || '').trim()) : [];
  if (user.length > 500 || /[\u0000-\u001f]/.test(user)) fail(400, 'Nome de usuário inválido.');
  if (!allDay) {
    if (!isTime(timeFrom) || !isTime(timeTo)) fail(400, 'Informe a faixa de horário.');
    if (toMinutes(timeFrom) >= toMinutes(timeTo)) fail(400, 'O horário final precisa ser depois do inicial.');
  }
  const uniqueDays = [...new Set(days)].sort();
  if (!uniqueDays.length) fail(400, 'Escolha ao menos um dia.');
  if (uniqueDays.length > 31 || uniqueDays.some(day => !isIsoDate(day))) fail(400, 'Dia inválido.');
  return {
    user: names.length ? user : '',
    timeFrom: allDay ? '00:00' : timeFrom,
    timeTo: allDay ? '24:00' : timeTo,
    days: uniqueDays,
    allDay
  };
}

function searchUsers(user) {
  return String(user || '').split(',').map(name => name.trim()).filter(Boolean);
}

function triagemSubClause(fieldId) {
  const field = browseField(fieldId);
  const values = [];
  SUBS_BLOCKS.forEach(block => {
    const options = field === 'cf[19176]' ? [block.name] : [block.name, block.code];
    options.forEach(value => {
      if (!values.includes(value)) values.push(value);
    });
  });
  return `(${values.map(value => `${field} = ${jqlQuote(value)}`).join(' OR ')})`;
}

function triagemScope(fieldId) {
  return `project = ${SUBS_PROJECT_KEY} AND ${triagemSubClause(fieldId)}`;
}

function triagemWindows(clean) {
  const end = minuteBefore(clean.timeTo);
  return clean.days.map(day => ({
    start: jqlQuote(jiraStamp(day, clean.timeFrom)),
    stop: jqlQuote(jiraStamp(day, end))
  }));
}

function issueTypeJql() {
  return `issuetype in (${TRIAGE_ISSUE_TYPES.map(name => jqlQuote(name)).join(', ')})`;
}

function allowedIssueType(issue) {
  const fields = issue && issue.fields ? issue.fields : {};
  return TRIAGE_ISSUE_TYPES.includes(issueTypeName(fields.issuetype));
}

function buildSearchJql(filters) {
  const clean = assertSearchInput(filters);
  const users = searchUsers(clean.user);
  const windows = triagemWindows(clean);
  const types = issueTypeJql();
  if (!users.length) {
    const when = windows.map(bounds => `status changed DURING (${bounds.start}, ${bounds.stop})`).join(' OR ');
    return `(${triagemScope(filters && filters.subsidiaryField)} AND (${when}) AND ${types}) ORDER BY updated DESC`;
  }
  const when = windows.flatMap(bounds => (
    users.map(user => `status changed BY ${jqlQuote(user)} DURING (${bounds.start}, ${bounds.stop})`)
  )).join(' OR ');
  return `((${when}) AND ${types}) ORDER BY updated DESC`;
}

function buildClarificationJql(filters) {
  const clean = assertSearchInput(filters);
  const users = searchUsers(clean.user);
  const during = triagemWindows(clean).map(bounds => (
    `status WAS ${jqlQuote('Clarification')} DURING (${bounds.start}, ${bounds.stop})`
  )).join(' OR ');
  const types = issueTypeJql();
  if (!users.length) return `(${triagemScope(filters && filters.subsidiaryField)} AND (${during}) AND ${types}) ORDER BY updated DESC`;
  const byUser = users.map(user => `status changed BY ${jqlQuote(user)} TO ${jqlQuote('Clarification')}`).join(' OR ');
  return `((${during}) AND (${byUser}) AND ${types}) ORDER BY updated DESC`;
}

function foldStatus(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const ORIGINAL_NEW = /original\s*:\s*([^[\]]+?)\s*\[\s*\d+\s*\]\s*new\s*:\s*([^[\]]+?)\s*\[\s*\d+\s*\]/i

function cleanStatus(value) {
  let text = String(value || '').replace(/\s+/g, ' ').trim();
  text = text.replace(/^(original|new)\s*:\s*/i, '').trim();
  const cut = text.indexOf('[');
  if (cut >= 0) text = text.slice(0, cut).trim();
  return text;
}

function statusEnds(from, to) {
  const found = `${from || ''}\n${to || ''}`.match(ORIGINAL_NEW);
  if (found) return { from: found[1].trim(), to: found[2].trim() };
  return { from: cleanStatus(from), to: cleanStatus(to) };
}

function isClarificationName(value) {
  const name = foldStatus(value);
  return name === 'clarification' || name === 'clarificacao';
}

function statusMoveKind(from, to) {
  const ends = statusEnds(from, to);
  if (foldStatus(ends.from) !== 'request') return '';
  const dest = foldStatus(ends.to);
  if (dest === 'to do' || dest === 'todo') return 'todo';
  if (dest === 'clarification' || dest === 'clarificacao') return 'clarification';
  return '';
}

function samePerson(query, author) {
  const wanted = foldStatus(query);
  if (!wanted) return false;
  const raw = String(query || '').trim().toLowerCase();
  const values = [];
  if (typeof author === 'string') values.push(author);
  else if (author) {
    ['displayName', 'name', 'key', 'accountId', 'emailAddress'].forEach(key => {
      if (author[key]) values.push(author[key]);
    });
  }
  const words = wanted.split(' ').filter(Boolean);
  return values.some(value => {
    if (String(value).trim().toLowerCase() === raw) return true;
    const name = foldStatus(value);
    if (!name) return false;
    if (name === wanted) return true;
    const nameWords = name.split(' ').filter(Boolean);
    return words.every(word => nameWords.includes(word));
  });
}

function personName(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  return value.displayName || value.name || value.emailAddress || '';
}

function statusName(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  return value.name || '';
}

function zonedParts(iso, timeZone = JIRA_TZ) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const bag = {};
  new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date).forEach(part => { bag[part.type] = part.value; });
  let hour = Number(bag.hour);
  if (hour === 24) hour = 0;
  return {
    date: `${bag.year}-${bag.month}-${bag.day}`,
    minutes: hour * 60 + Number(bag.minute)
  };
}

function buildWindows(filters) {
  const start = toMinutes(filters.timeFrom);
  const end = toMinutes(filters.timeTo);
  return filters.days.map(date => ({ date, start, end }));
}

function instantInWindows(iso, windows) {
  const parts = zonedParts(iso);
  if (!parts) return false;
  return windows.some(window => (
    window.date === parts.date && parts.minutes >= window.start && parts.minutes < window.end
  ));
}

function wallClock(iso) {
  const match = String(iso || '').match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})/);
  if (!match) return null;
  return { date: match[1], minutes: Number(match[2]) * 60 + Number(match[3]) };
}

function windowHit(parts, windows) {
  if (!parts) return false;
  return windows.some(window => (
    window.date === parts.date && parts.minutes >= window.start && parts.minutes < window.end
  ));
}

function qualifyingParts(iso, windows) {
  const zoned = zonedParts(iso);
  if (windowHit(zoned, windows)) return zoned;
  const wall = wallClock(iso);
  if (windowHit(wall, windows)) return wall;
  return null;
}

function formatParts(parts) {
  if (!parts || !parts.date) return '';
  const [, month, day] = parts.date.split('-');
  const hour = String(Math.floor(parts.minutes / 60)).padStart(2, '0');
  const minute = String(parts.minutes % 60).padStart(2, '0');
  return `${day}/${month}, ${hour}:${minute}`;
}

function authorNames(author) {
  if (!author) return [];
  if (typeof author === 'string') return [author];
  return ['displayName', 'name', 'key'].map(key => author[key]).filter(Boolean);
}

function nameTokens(value) {
  return foldStatus(value).split(' ').filter(word => word.length >= 3);
}

function tokensCover(needles, hay) {
  return needles.every(word => hay.some(part => part === word || part.startsWith(word)));
}

function authorMatchesOne(user, author) {
  const query = nameTokens(user);
  const names = authorNames(author);
  if (!query.length || !names.length) return false;
  return names.some(name => {
    const parts = nameTokens(name);
    if (!parts.length) return false;
    return tokensCover(query, parts) || tokensCover(parts, query);
  });
}

function authorMatches(user, author) {
  const names = searchUsers(user);
  if (!names.length) return false;
  return names.some(name => authorMatchesOne(name, author));
}

function historyList(issue) {
  const changelog = issue && issue.changelog;
  if (!changelog) return [];
  if (Array.isArray(changelog)) return changelog;
  if (Array.isArray(changelog.histories)) return changelog.histories;
  if (Array.isArray(changelog.values)) return changelog.values;
  return [];
}

function statusText(name, id) {
  const text = name != null && String(name).trim() ? String(name) : '';
  if (text) return text;
  const raw = id != null ? String(id) : '';
  if (raw && !/^\d+$/.test(raw)) return raw;
  return '';
}

function statusHistory(issue) {
  const out = [];
  historyList(issue).forEach(history => {
    const author = personName(history && history.author);
    const at = history && history.created ? history.created : '';
    const items = history && Array.isArray(history.items) ? history.items : [];
    items.forEach(item => {
      const rawFrom = statusText(item && item.fromString, item && item.from);
      const rawTo = statusText(item && item.toString, item && item.to);
      const field = String(item && item.field || '');
      const parsed = `${rawFrom}\n${rawTo}`.match(ORIGINAL_NEW);
      const status = field.toLowerCase() === 'status' || !!parsed;
      if (!status) return;
      const ends = parsed
        ? { from: parsed[1].trim(), to: parsed[2].trim() }
        : statusEnds(rawFrom, rawTo);
      out.push({
        from: ends.from,
        to: ends.to,
        at,
        author: history && history.author,
        authorName: author,
        field,
        status: true,
        kind: statusMoveKind(ends.from, ends.to)
      });
    });
  });
  return out;
}

function formatWhen(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: JIRA_TZ,
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  }).format(date);
}

function oneMove(move) {
  const label = move.status ? `${move.from || '—'} → ${move.to || '—'}` : `Alterou ${move.field || 'campo'}`;
  const when = move.parts ? formatParts(move.parts) : (move.at ? formatWhen(move.at) : '');
  return when ? `${label} · ${when}` : label;
}

function backToRequest(from, to) {
  const start = foldStatus(from);
  const dest = foldStatus(to);
  return (start === 'clarification' || start === 'clarificacao') && dest === 'request';
}

function correctedInPeriod(history) {
  const steps = (Array.isArray(history) ? history : [])
    .filter(move => move && move.status && move.inWindow)
    .slice()
    .sort((a, b) => {
      const left = Date.parse(a.at);
      const right = Date.parse(b.at);
      if (!Number.isNaN(left) && !Number.isNaN(right) && left !== right) return left - right;
      return String(a.at || '').localeCompare(String(b.at || ''));
    });
  let stage = 0;
  for (const move of steps) {
    const kind = move.byUser ? statusMoveKind(move.from, move.to) : '';
    if (kind === 'clarification') stage = 1;
    else if (stage === 1 && backToRequest(move.from, move.to)) stage = 2;
    else if (stage === 2 && kind === 'todo') return true;
  }
  return false;
}

function changeKind(change) {
  if (!change) return '';
  if (change.kind === 'todo' || change.kind === 'clarification') return change.kind;
  return statusMoveKind(change.from, change.to);
}

function metricParts(change) {
  if (!change) return null;
  if (change.date && Number.isFinite(Number(change.minutes))) {
    return { date: change.date, minutes: Number(change.minutes) };
  }
  return zonedParts(change.at);
}

function fieldKey(name) {
  return foldStatus(name).replace(/[^a-z0-9]/g, '');
}

function validFieldId(value) {
  const id = String(value || '');
  return /^(customfield_\d+|[A-Za-z][A-Za-z0-9_]*)$/.test(id) ? id : '';
}

function fieldIdByName(payload, name) {
  const list = Array.isArray(payload)
    ? payload
    : (payload && Array.isArray(payload.values) ? payload.values : []);
  const wanted = fieldKey(name);
  const wantedLabel = String(name || '').trim().replace(/:+$/, '').trim();
  const matches = list.filter(field => (
    fieldKey(field && (field.name || field.untranslatedName)) === wanted && validFieldId(field && field.id)
  ));
  if (!matches.length) return '';
  const exact = matches.find(field => {
    const labels = [field.name, field.untranslatedName].map(label => String(label || '').trim().replace(/:+$/, '').trim());
    return labels.includes(wantedLabel) || labels.includes(String(name || '').trim());
  });
  return validFieldId((exact || matches[0]).id);
}

function subsidiaryFieldId(payload) {
  return fieldIdByName(payload, COE_SUBSIDIARIES_NAME);
}

function stripSecrets(value, token) {
  const secret = String(token || '');
  const clean = text => {
    let out = String(text);
    if (secret.length >= 8) out = out.split(secret).join('…');
    out = out.replace(/Bearer\s+\S+/gi, 'Bearer …');
    out = out.replace(/([?&](?:access_token|token|api_token|bearer)=)[^&\s]+/gi, '$1…');
    return out;
  };
  const walk = item => {
    if (typeof item === 'string') return clean(item);
    if (Array.isArray(item)) return item.map(walk);
    if (item && typeof item === 'object') {
      const out = {};
      Object.keys(item).forEach(key => { out[key] = walk(item[key]); });
      return out;
    }
    return item;
  };
  return walk(value);
}

function promotionValue(field) {
  if (field == null || field === '') return '';
  if (typeof field === 'string' || typeof field === 'number' || typeof field === 'boolean') {
    return String(field).replace(/\s+/g, ' ').trim();
  }
  if (typeof field !== 'object' || Array.isArray(field)) return '';
  if (!Object.prototype.hasOwnProperty.call(field, 'value') || field.value == null || field.value === '') return '';
  return promotionValue(field.value);
}

function readConfigurationRaw(fields, fieldId) {
  if (!fields || !fieldId || !Object.prototype.hasOwnProperty.call(fields, fieldId)) return null;
  return fields[fieldId] == null ? null : fields[fieldId];
}

function issueTypeName(issuetype) {
  if (!issuetype || typeof issuetype !== 'object' || Array.isArray(issuetype)) return '';
  const name = issuetype.name;
  if (typeof name !== 'string' && typeof name !== 'number' && typeof name !== 'boolean') return '';
  return String(name).replace(/\s+/g, ' ').trim();
}

function storedIssueType(source) {
  if (!source || !Object.prototype.hasOwnProperty.call(source, 'issueType')) return '';
  const type = source.issueType;
  if (typeof type !== 'string' && typeof type !== 'number' && typeof type !== 'boolean') return '';
  return String(type).replace(/\s+/g, ' ').trim();
}

function promotionName(change, row) {
  const holder = change && Object.prototype.hasOwnProperty.call(change, 'configurationType')
    ? change
    : (row && Object.prototype.hasOwnProperty.call(row, 'configurationType') ? row : null);
  const parent = holder ? promotionValue(holder.configurationType) : '';
  if (parent) return parent;
  const typeName = storedIssueType(change) || storedIssueType(row);
  if (holder) return typeName || '(vazio)';
  const stored = change && change.promotion != null ? change.promotion : (row && row.promotion);
  return promotionValue(stored) || typeName || '(vazio)';
}

function subsidiaryIncludes(value, name) {
  if (!name) return true;
  const key = String(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  return String(value || '').split(',').map(part => part.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()).filter(Boolean).includes(key);
}

function promotionCounts(rows, subsidiaryName, user) {
  const counts = new Map();
  const wanted = foldStatus(user);
  (Array.isArray(rows) ? rows : []).forEach(row => {
    const changes = row && row.payload && Array.isArray(row.payload.statusChanges) ? row.payload.statusChanges : [];
    changes.forEach(change => {
      const kind = changeKind(change);
      if (kind !== 'todo' && kind !== 'clarification') return;
      if (wanted && change && change.author && !authorMatches(user, change.author)) return;
      const subsidiary = change && change.subsidiary != null && change.subsidiary !== ''
        ? change.subsidiary
        : (row && row.subsidiary);
      if (!subsidiaryIncludes(subsidiary, subsidiaryName)) return;
      const label = promotionName(change, row);
      counts.set(label, (counts.get(label) || 0) + 1);
    });
  });
  return [...counts.entries()]
    .filter(([, value]) => value > 0)
    .map(([label, value]) => ({ label: label || '(vazio)', value }))
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label, 'en'));
}

function subsidiaryText(value) {
  if (value == null || value === '') return '';
  if (typeof value === 'string' || typeof value === 'number') return String(value).trim();
  if (Array.isArray(value)) return value.map(subsidiaryText).filter(Boolean).join(', ');
  if (typeof value === 'object') {
    if (value.value != null && value.value !== '') return subsidiaryText(value.value);
    if (value.name != null && value.name !== '') return subsidiaryText(value.name);
  }
  return '';
}

function readSubsidiary(fields, fieldId) {
  const source = fields && fieldId && Object.prototype.hasOwnProperty.call(fields, fieldId)
    ? fields[fieldId]
    : (fields && (fields.COE_subsidiaries != null ? fields.COE_subsidiaries : fields.coeSubsidiaries));
  return subsidiaryText(source) || '(vazio)';
}

function clockLabel(minutes) {
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  return minute ? `${hour}h${String(minute).padStart(2, '0')}` : `${hour}h`;
}

function hourBands(timeFrom, timeTo) {
  const endIsDay = timeTo === '24:00';
  if (!isTime(timeFrom || '') || (!isTime(timeTo || '') && !endIsDay)) return [];
  const start = toMinutes(timeFrom);
  const end = endIsDay ? 24 * 60 : toMinutes(timeTo);
  if (end <= start) return [];
  const bands = [];
  let cursor = start;
  while (cursor < end) {
    const bandEnd = Math.min(end, (Math.floor(cursor / 60) + 1) * 60);
    bands.push({
      from: cursor,
      to: bandEnd,
      label: `${clockLabel(cursor)}–${clockLabel(bandEnd)}`
    });
    cursor = bandEnd;
  }
  return bands;
}

function weekdayIndex(date) {
  const match = String(date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return -1;
  const utc = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return (utc.getUTCDay() + 6) % 7;
}

function metricsForRows(rows, user, transition, range) {
  const bands = hourBands(range && range.timeFrom, range && range.timeTo);
  const weekdays = [0, 0, 0, 0, 0, 0, 0];
  const hours = bands.map(() => 0);
  const subs = new Map();
  const wanted = foldStatus(user);
  const touch = name => {
    if (!subs.has(name)) {
      subs.set(name, {
        name,
        days: [0, 0, 0, 0, 0, 0, 0],
        bands: bands.map(() => 0)
      });
    }
    return subs.get(name);
  };
  (Array.isArray(rows) ? rows : []).forEach(row => {
    const changes = row && row.payload && Array.isArray(row.payload.statusChanges) ? row.payload.statusChanges : [];
    changes.forEach(change => {
      const kind = changeKind(change);
      if (kind !== 'todo' && kind !== 'clarification') return;
      if ((transition === 'todo' || transition === 'clarification') && kind !== transition) return;
      if (wanted && change && change.author && !authorMatches(user, change.author)) return;
      const parts = metricParts(change);
      if (!parts) return;
      const day = weekdayIndex(parts.date);
      const band = bands.findIndex(item => parts.minutes >= item.from && parts.minutes < item.to);
      if (day < 0 || band < 0) return;
      weekdays[day] += 1;
      hours[band] += 1;
      const rec = touch(subsidiaryText(change && change.subsidiary) || '(vazio)');
      rec.days[day] += 1;
      rec.bands[band] += 1;
    });
  });
  const tickets = weekdays.reduce((sum, count) => sum + count, 0);
  const subsidiaries = Array.from(subs.values()).sort((a, b) => {
    const total = rec => rec.days.reduce((sum, count) => sum + count, 0);
    return total(b) - total(a) || a.name.localeCompare(b.name, 'pt');
  });
  return { weekdays, hours, bands, subsidiaries, tickets };
}

function leaderNames(items) {
  const ranked = items.filter(item => item && item.value > 0 && item.label);
  if (!ranked.length) return 'Nenhum';
  const max = Math.max(...ranked.map(item => item.value));
  return ranked.filter(item => item.value === max).map(item => item.label).join(', ');
}

function metricLeaders(metrics) {
  const bands = metrics && Array.isArray(metrics.bands) ? metrics.bands : [];
  const hours = metrics && Array.isArray(metrics.hours) ? metrics.hours : [];
  const subs = metrics && Array.isArray(metrics.subsidiaries) ? metrics.subsidiaries : [];
  const night = subs.map(rec => ({
    label: rec.name,
    value: (rec.bands || []).reduce((sum, count, index) => {
      const band = bands[index];
      return band && Number(band.from) >= 18 * 60 ? sum + (count || 0) : sum;
    }, 0)
  }));
  const slots = bands.map((band, index) => ({ label: band.label, value: hours[index] || 0 }));
  return {
    nightSubsidiary: leaderNames(night),
    busiestBand: leaderNames(slots)
  };
}

function countMoves(rows) {
  let todo = 0;
  let clarification = 0;
  (Array.isArray(rows) ? rows : []).forEach(row => {
    const changes = row && row.payload && Array.isArray(row.payload.statusChanges) ? row.payload.statusChanges : [];
    changes.forEach(change => {
      const kind = changeKind(change);
      if (kind === 'todo') todo += 1;
      else if (kind === 'clarification') clarification += 1;
    });
  });
  return { all: todo + clarification, todo, clarification };
}

function toRow(issue, windows, user, fieldId, token) {
  const fields = issue && issue.fields ? issue.fields : {};
  const configurationType = stripSecrets(readConfigurationRaw(fields, PROMOTION_FIELD_ID), token);
  const issueType = issueTypeName(fields.issuetype ? stripSecrets(fields.issuetype, token) : null);
  const promotion = promotionValue(configurationType) || issueType;
  const history = statusHistory(issue).map(move => {
    const parts = move.at ? qualifyingParts(move.at, windows) : null;
    return {
      ...move,
      parts,
      inWindow: !!parts,
      byUser: searchUsers(user).length ? authorMatches(user, move.author) : true
    };
  });
  const statusMoves = history.filter(move => (
    move.status && move.inWindow && move.byUser && (move.kind === 'todo' || move.kind === 'clarification')
  ));
  const kinds = [...new Set(statusMoves.map(move => move.kind))];
  const shown = statusMoves;
  const subsidiary = readSubsidiary(fields, fieldId);
  const corrected = correctedInPeriod(history);
  return {
    key: issue && issue.key ? issue.key : '',
    summary: typeof fields.summary === 'string' ? fields.summary : '',
    status: statusName(fields.status),
    assignee: personName(fields.assignee),
    moveText: shown.map(oneMove).join('\n'),
    subsidiary,
    promotion,
    configurationType,
    issueType,
    corrected,
    kinds,
    inWindow: statusMoves.length > 0,
    payload: {
      key: issue && issue.key ? issue.key : '',
      fields: {
        summary: fields.summary ?? null,
        status: fields.status ?? null,
        assignee: fields.assignee ?? null,
        updated: fields.updated ?? null,
        configurationType
      },
      statusChanges: statusMoves.map(move => ({
        from: move.from,
        to: move.to,
        at: move.at,
        date: move.parts.date,
        minutes: move.parts.minutes,
        author: authorNames(move.author).join(' '),
        subsidiary,
        promotion,
        configurationType,
        issueType,
        kind: move.kind,
        text: oneMove(move)
      }))
    }
  };
}

function buildRows(issues, filters) {
  const windows = buildWindows(filters);
  const rows = [];
  let dropped = 0;
  issues.forEach(issue => {
    if (!allowedIssueType(issue)) {
      dropped += 1;
      return;
    }
    const row = toRow(issue, windows, filters.user, filters.subsidiaryField, filters.token);
    if (!row.inWindow) {
      dropped += 1;
      return;
    }
    rows.push(row);
  });
  return { rows, dropped };
}

function filterByTransition(rows, transition) {
  const list = Array.isArray(rows) ? rows : [];
  if (transition === 'todo' || transition === 'clarification') {
    return list.filter(row => Array.isArray(row.kinds) && row.kinds.includes(transition));
  }
  return list.slice();
}

async function collectIssues(postPage, jql, fields = JIRA_FIELDS) {
  const issues = [];
  const seen = new Set();
  let startAt = 0;
  let total = Infinity;
  let truncated = false;

  while (issues.length < total) {
    const body = { jql, fields, startAt, maxResults: JIRA_PAGE_SIZE };
    const page = await postPage(body);
    const batch = page && Array.isArray(page.issues) ? page.issues : [];
    const pageTotal = Number(page && page.total);
    if (Number.isFinite(pageTotal)) total = pageTotal;
    if (!batch.length) break;
    let added = 0;
    for (const issue of batch) {
      const key = issue && issue.key;
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      issues.push(issue);
      added += 1;
      if (issues.length >= JIRA_MAX_ISSUES) break;
    }
    if (!added) break;
    if (issues.length >= JIRA_MAX_ISSUES && issues.length < total) truncated = true;
    if (issues.length >= total || issues.length >= JIRA_MAX_ISSUES) break;
    if (batch.length < JIRA_PAGE_SIZE) break;
    const next = startAt + batch.length;
    if (next <= startAt) break;
    startAt = next;
  }

  return {
    issues,
    total: Number.isFinite(total) ? total : issues.length,
    truncated,
    changelog: false
  };
}

function clockParts(iso) {
  return zonedParts(iso) || wallClock(iso);
}

function partsCompare(left, right) {
  if (left.date !== right.date) return left.date < right.date ? -1 : 1;
  return left.minutes - right.minutes;
}

function cleanStatusLabel(value, token) {
  const cleaned = stripSecrets(value || '', token);
  return typeof cleaned === 'string' ? cleaned : '';
}

function periodPath(history, windows, token) {
  const changes = [];
  (Array.isArray(history) ? history : []).forEach(move => {
    const parts = clockParts(move && move.at);
    const name = cleanStatusLabel(move && move.to, token);
    if (!parts || !foldStatus(name)) return;
    changes.push({ name, at: move.at || '', parts });
  });
  const steps = [];
  const push = step => {
    const prev = steps[steps.length - 1];
    if (prev && prev.name === step.name) return;
    steps.push(step);
  };
  (Array.isArray(windows) ? windows : []).forEach(window => {
    const start = { date: window.date, minutes: window.start };
    const end = { date: window.date, minutes: window.end };
    let before = null;
    const inside = [];
    changes.forEach(change => {
      if (partsCompare(change.parts, start) < 0) before = change;
      else if (partsCompare(change.parts, end) < 0) inside.push(change);
    });
    if (before) push(before);
    inside.forEach(push);
  });
  return steps;
}

function periodPathLabel(steps) {
  if (!steps.length) return '';
  const names = steps.map(step => step.name).join(' → ');
  const last = steps[steps.length - 1];
  const when = last.parts ? formatParts(last.parts) : '';
  return when ? `${names} · ${when}` : names;
}

function stayOverlapsWindow(entry, leave, windows) {
  if (!entry) return false;
  return windows.some(window => {
    const start = { date: window.date, minutes: window.start };
    const end = { date: window.date, minutes: window.end };
    if (partsCompare(entry, end) >= 0) return false;
    if (!leave) return true;
    return partsCompare(leave, start) > 0;
  });
}

function clarificationGroups(issues, filters) {
  const clean = assertSearchInput(filters);
  const windows = buildWindows(clean);
  const token = filters && filters.token;
  const left = [];
  const still = [];
  (Array.isArray(issues) ? issues : []).forEach(issue => {
    if (!allowedIssueType(issue)) return;
    const fields = issue && issue.fields || {};
    const history = statusHistory(issue).slice().sort((a, b) => {
      const leftAt = Date.parse(a.at);
      const rightAt = Date.parse(b.at);
      if (!Number.isNaN(leftAt) && !Number.isNaN(rightAt) && leftAt !== rightAt) return leftAt - rightAt;
      return String(a.at || '').localeCompare(String(b.at || ''));
    });
    const stays = [];
    let open = null;
    history.forEach(move => {
      if (isClarificationName(move.to)) {
        if (!open) open = { at: move.at, byUser: searchUsers(clean.user).length ? authorMatches(clean.user, move.author) : true };
        return;
      }
      if (open && foldStatus(move.to)) {
        stays.push({ ...open, leaveAt: move.at, leaveTo: move.to, knownLeave: true });
        open = null;
      }
    });
    const current = isClarificationName(statusName(fields.status));
    if (open) stays.push({ ...open, leaveAt: null, knownLeave: false });
    const passedSteps = periodPath(history, windows, token);
    const passed = passedSteps.map(step => step.name);
    const passedLabel = periodPathLabel(passedSteps);
    stays.forEach(stay => {
      if (!stay.byUser) return;
      const entry = clockParts(stay.at);
      if (!entry) return;
      let overlaps = false;
      if (stay.knownLeave) {
        const leave = clockParts(stay.leaveAt);
        overlaps = leave ? stayOverlapsWindow(entry, leave, windows) : windowHit(entry, windows);
      } else if (current) {
        overlaps = stayOverlapsWindow(entry, null, windows);
      } else {
        overlaps = windowHit(entry, windows);
      }
      if (!overlaps) return;
      const cleaned = stripSecrets(fields.summary == null ? '' : fields.summary, token);
      const row = {
        key: String(issue.key || ''),
        summary: typeof cleaned === 'string' ? cleaned : '',
        sentAt: stay.at || '',
        sentLabel: formatParts(entry)
      };
      if (!row.key) return;
      if (stay.knownLeave || !current) {
        const leave = stay.knownLeave ? clockParts(stay.leaveAt) : null;
        const destination = stay.leaveTo || (!current ? statusName(fields.status) : '');
        const leftTo = stripSecrets(destination || '', token);
        row.leftTo = typeof leftTo === 'string' ? leftTo : '';
        row.leftAt = stay.knownLeave ? (stay.leaveAt || '') : '';
        row.leftLabel = leave ? formatParts(leave) : '';
        row.passed = passed;
        row.passedLabel = passedLabel;
        left.push(row);
      } else still.push(row);
    });
  });
  const bySent = (a, b) => {
    const leftAt = Date.parse(a.sentAt);
    const rightAt = Date.parse(b.sentAt);
    if (!Number.isNaN(leftAt) && !Number.isNaN(rightAt) && leftAt !== rightAt) return leftAt - rightAt;
    return String(a.key).localeCompare(String(b.key));
  };
  left.sort(bySent);
  still.sort(bySent);
  return { left, still };
}

const SUBS_PROJECT_KEY = 'LC';
const SUBS_FIELDS = ['summary', 'status', 'created', 'issuetype'];
const SUBS_AFTER_MINUTE = 18 * 60;
const SUBS_BLOCKS = [
  { code: 'SAMCOL', name: 'Colombia', keys: ['colombia', 'samcol'] },
  { code: 'SECH', name: 'Chile', keys: ['chile', 'sech'] },
  { code: 'SEM', name: 'Mexico', keys: ['mexico', 'sem'] },
  { code: 'SEPR', name: 'Peru', keys: ['peru', 'sepr'] }
];

function shiftIsoDate(iso, days) {
  const [year, month, day] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function nextIsoDate(iso) {
  return shiftIsoDate(iso, 1);
}

function assertSubsInput(input) {
  if (!input || typeof input !== 'object') fail(400, 'Filtros inválidos.');
  const allDay = input.allDay === true;
  const timeFrom = String(input.timeFrom || '').trim().slice(0, 5);
  const timeTo = String(input.timeTo || '').trim().slice(0, 5);
  const days = Array.isArray(input.days) ? input.days.map(day => String(day || '').trim()) : [];
  if (!allDay) {
    if (!isTime(timeFrom) || !isTime(timeTo)) fail(400, 'Informe a faixa de horário.');
    if (toMinutes(timeFrom) >= toMinutes(timeTo)) fail(400, 'O horário final precisa ser depois do inicial.');
  }
  const uniqueDays = [...new Set(days)].sort();
  if (!uniqueDays.length) fail(400, 'Escolha ao menos um dia.');
  if (uniqueDays.length > 31 || uniqueDays.some(day => !isIsoDate(day))) fail(400, 'Dia inválido.');
  return {
    timeFrom: allDay ? '00:00' : timeFrom,
    timeTo: allDay ? '24:00' : timeTo,
    days: uniqueDays,
    allDay
  };
}

function subsBounds(day, clean) {
  if (clean.allDay) {
    return {
      start: jqlQuote(jiraStamp(day, '00:00')),
      stop: jqlQuote(jiraStamp(nextIsoDate(day), '00:00'))
    };
  }
  return {
    start: jqlQuote(jiraStamp(day, clean.timeFrom)),
    stop: jqlQuote(jiraStamp(day, clean.timeTo))
  };
}

function buildSubsJql(filters) {
  const clean = assertSubsInput(filters);
  const project = `project = ${SUBS_PROJECT_KEY}`;
  const clauses = clean.days.flatMap(day => {
    const bounds = subsBounds(day, clean);
    return [
      `((${project} AND created >= ${bounds.start} AND created < ${bounds.stop}) AND ${issueTypeJql()})`,
      `((${project} AND status changed AFTER ${bounds.start} BEFORE ${bounds.stop}) AND ${issueTypeJql()})`
    ];
  });
  return `${clauses.join(' OR ')} ORDER BY updated DESC`;
}

function isNewName(value) {
  return foldStatus(value) === 'new';
}

function isRequestName(value) {
  return foldStatus(value) === 'request';
}

function sortedStatusHistory(issue) {
  return statusHistory(issue).slice().sort((a, b) => {
    const leftAt = Date.parse(a.at);
    const rightAt = Date.parse(b.at);
    if (!Number.isNaN(leftAt) && !Number.isNaN(rightAt) && leftAt !== rightAt) return leftAt - rightAt;
    return String(a.at || '').localeCompare(String(b.at || ''));
  });
}

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const total = Math.round(ms / 60000);
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  if (hours && minutes) return `${hours}h ${String(minutes).padStart(2, '0')}min`;
  if (hours) return `${hours}h`;
  return `${minutes}min`;
}

function averageClock(items, style) {
  if (!items.length) return '';
  const mean = items.reduce((sum, item) => sum + item.minutes, 0) / items.length;
  const rounded = Math.round(mean);
  const hour = Math.floor(rounded / 60);
  const minute = ((rounded % 60) + 60) % 60;
  if (style === 'label') return `${hour}h ${String(minute).padStart(2, '0')}min`;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function averageDuration(items) {
  if (!items.length) return '';
  const mean = items.reduce((sum, item) => sum + item.ms, 0) / items.length;
  return formatDuration(mean);
}

function clockSummary(items, style) {
  return {
    average: averageClock(items, style),
    count: items.length,
    after18: items.filter(item => item.minutes > SUBS_AFTER_MINUTE).length
  };
}

function creationBand(items) {
  if (!items.length) return '';
  const counts = new Map();
  items.forEach(item => {
    const hour = Math.floor(item.minutes / 60);
    counts.set(hour, (counts.get(hour) || 0) + 1);
  });
  let best = 0;
  counts.forEach(count => { if (count > best) best = count; });
  return [...counts.keys()]
    .filter(hour => counts.get(hour) === best)
    .sort((left, right) => left - right)
    .map(hour => `das ${hour} às ${hour + 1} hrs`)
    .join(', ');
}

function durationSummary(items) {
  return {
    average: averageDuration(items),
    count: items.length,
    after18: items.filter(item => item.after18).length
  };
}

function subsForText(text) {
  const parts = String(text || '').split(',').map(part => foldStatus(part)).filter(Boolean);
  return SUBS_BLOCKS.filter(block => block.keys.some(key => parts.includes(key)));
}

function newStaysFor(issue, windows, asOfMs) {
  const fields = issue && issue.fields ? issue.fields : {};
  const history = sortedStatusHistory(issue);
  const created = fields.created || '';
  const stays = [];
  let open = null;
  if (history.length && isNewName(history[0].from) && created) open = { at: created };
  else if (!history.length && isNewName(statusName(fields.status)) && created) open = { at: created };
  history.forEach(move => {
    if (isNewName(move.to)) {
      if (!open) open = { at: move.at };
      return;
    }
    if (open && foldStatus(move.to)) {
      stays.push({ at: open.at, leaveAt: move.at, knownLeave: true });
      open = null;
    }
  });
  if (open && isNewName(statusName(fields.status))) {
    stays.push({ at: open.at, leaveAt: null, knownLeave: false });
  }
  return stays.filter(stay => {
    const entry = clockParts(stay.at);
    if (!entry) return false;
    const leave = stay.knownLeave ? clockParts(stay.leaveAt) : null;
    if (stay.knownLeave && !leave) return windowHit(entry, windows);
    return stayOverlapsWindow(entry, stay.knownLeave ? leave : null, windows);
  }).map(stay => {
    const entryMs = Date.parse(stay.at);
    const endMs = stay.knownLeave ? Date.parse(stay.leaveAt) : asOfMs;
    const leave = stay.knownLeave ? clockParts(stay.leaveAt) : null;
    const after18 = !stay.knownLeave || !!(leave && leave.minutes > SUBS_AFTER_MINUTE);
    if (!Number.isFinite(entryMs) || !Number.isFinite(endMs) || endMs < entryMs) return null;
    return { ms: endMs - entryMs, after18 };
  }).filter(Boolean);
}

function requestTodoStays(issue, windows) {
  const fields = issue && issue.fields ? issue.fields : {};
  const history = sortedStatusHistory(issue);
  const created = fields.created || '';
  let requestStart = history.length && isRequestName(history[0].from) && created ? created : '';
  const rows = [];
  history.forEach(move => {
    if (statusMoveKind(move.from, move.to) === 'todo') {
      const parts = clockParts(move.at);
      const startMs = Date.parse(requestStart);
      const endMs = Date.parse(move.at);
      if (requestStart && parts && windowHit(parts, windows) && Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
        rows.push({ ms: endMs - startMs, after18: parts.minutes > SUBS_AFTER_MINUTE, date: parts.date, minutes: parts.minutes });
      }
      requestStart = '';
      return;
    }
    if (isRequestName(move.to)) {
      if (!requestStart) requestStart = move.at;
      return;
    }
    if (requestStart && foldStatus(move.to)) requestStart = '';
  });
  return rows;
}

function requestClarificationStays(issue, windows) {
  const fields = issue && issue.fields ? issue.fields : {};
  const history = sortedStatusHistory(issue);
  const created = fields.created || '';
  let requestStart = history.length && isRequestName(history[0].from) && created ? created : '';
  const rows = [];
  history.forEach(move => {
    const kind = statusMoveKind(move.from, move.to);
    if (kind === 'todo' || kind === 'clarification') {
      const parts = clockParts(move.at);
      const startMs = Date.parse(requestStart);
      const endMs = Date.parse(move.at);
      if (kind === 'clarification' && requestStart && parts && windowHit(parts, windows) && Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
        rows.push({ ms: endMs - startMs, after18: parts.minutes > SUBS_AFTER_MINUTE, date: parts.date, minutes: parts.minutes });
      }
      requestStart = '';
      return;
    }
    if (isRequestName(move.to)) {
      if (!requestStart) requestStart = move.at;
      return;
    }
    if (requestStart && foldStatus(move.to)) requestStart = '';
  });
  return rows;
}

const SUBS_DAY_LABELS = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];

function subsTicket(key, options) {
  const clean = String(key || '');
  let url = '';
  if (clean && options && typeof options.browse === 'function') {
    const built = options.browse(clean);
    url = typeof built === 'string' ? built : '';
  }
  return { key: clean, url };
}

function subsPromotionLabel(fields) {
  const configured = promotionValue(fields && fields[PROMOTION_FIELD_ID]);
  if (configured) return configured;
  return issueTypeName(fields && fields.issuetype) || '(vazio)';
}

function recordSubsMoves(bucket, stays, kind, promotion, ticket) {
  stays.forEach(stay => {
    if (!stay.date) return;
    bucket.moves.push({
      kind,
      date: stay.date,
      minutes: stay.minutes,
      promotion,
      ticket
    });
  });
}

function subsDetail(moves, bands, creations) {
  const weekdays = SUBS_DAY_LABELS.map(label => ({ label, tickets: [], todo: [], clarification: [] }));
  const hours = (bands || []).map(band => ({ label: band.label, tickets: [] }));
  const seen = new Set();
  const todo = [];
  const clarification = [];
  const promotions = new Map();
  (creations || []).forEach(item => {
    const key = item.ticket && item.ticket.key;
    if (key && seen.has(key)) return;
    if (key) seen.add(key);
    const band = (bands || []).findIndex(entry => item.minutes >= entry.from && item.minutes < entry.to);
    if (band < 0) return;
    hours[band].tickets.push(item.ticket);
    const day = weekdayIndex(item.date);
    if (day < 0 || day >= weekdays.length) return;
    weekdays[day].tickets.push(item.ticket);
  });
  (moves || []).forEach(move => {
    const ticket = move.ticket;
    const kind = move.kind === 'clarification' ? 'clarification' : 'todo';
    (kind === 'clarification' ? clarification : todo).push(ticket);
    const day = weekdayIndex(move.date);
    if (day >= 0 && day < weekdays.length) weekdays[day][kind].push(ticket);
    const name = move.promotion || '(vazio)';
    if (!promotions.has(name)) promotions.set(name, []);
    promotions.get(name).push(ticket);
  });
  return {
    weekdays: weekdays.map(day => ({
      label: day.label,
      tickets: day.tickets,
      todo: day.todo,
      clarification: day.clarification
    })),
    hours,
    moves: [
      { label: 'Request → To do', tickets: todo },
      { label: 'Request → Clarification', tickets: clarification }
    ],
    promotions: [...promotions.entries()]
      .map(([label, tickets]) => ({ label, tickets }))
      .sort((left, right) => right.tickets.length - left.tickets.length || left.label.localeCompare(right.label, 'pt'))
  };
}

function subsRedone(items) {
  const rows = Array.isArray(items) ? items : [];
  const holders = {};
  REDONE_LABELS.forEach(label => { holders[label] = []; });
  rows.forEach(item => {
    const seen = new Set();
    (item.values || []).forEach(label => {
      if (seen.has(label) || !holders[label]) return;
      seen.add(label);
      holders[label].push(item.ticket);
    });
  });
  const sum = REDONE_LABELS.reduce((count, label) => count + holders[label].length, 0);
  return {
    total: rows.length,
    sum,
    labels: REDONE_LABELS.map(label => ({
      label,
      count: holders[label].length,
      percent: redonePercent(holders[label].length, sum),
      tickets: holders[label]
    }))
  };
}

function concatTickets(lists) {
  const tickets = [];
  (lists || []).forEach(list => {
    (list || []).forEach(ticket => tickets.push(ticket));
  });
  return tickets;
}

function allSubsDetail(subs) {
  const details = (Array.isArray(subs) ? subs : []).map(sub => (sub && sub.detail) || {});
  const weekdays = SUBS_DAY_LABELS.map((label, index) => {
    const days = details.map(detail => (detail.weekdays || [])[index] || {});
    return {
      label: (days[0] && days[0].label) || label,
      tickets: concatTickets(days.map(day => day.tickets)),
      todo: concatTickets(days.map(day => day.todo)),
      clarification: concatTickets(days.map(day => day.clarification))
    };
  });
  const hourLabels = [];
  details.forEach(detail => {
    (detail.hours || []).forEach(band => {
      if (band && band.label && !hourLabels.includes(band.label)) hourLabels.push(band.label);
    });
  });
  const hours = hourLabels.map(label => ({
    label,
    tickets: concatTickets(details.map(detail => {
      const band = (detail.hours || []).find(item => item.label === label);
      return band ? band.tickets : [];
    }))
  }));
  const moves = ['Request → To do', 'Request → Clarification'].map(label => ({
    label,
    tickets: concatTickets(details.map(detail => {
      const row = (detail.moves || []).find(item => item.label === label);
      return row ? row.tickets : [];
    }))
  }));
  const promotionMap = new Map();
  details.forEach(detail => {
    (detail.promotions || []).forEach(row => {
      if (!row || !row.label) return;
      if (!promotionMap.has(row.label)) promotionMap.set(row.label, []);
      (row.tickets || []).forEach(ticket => promotionMap.get(row.label).push(ticket));
    });
  });
  const redoneLabels = REDONE_LABELS.map(label => ({
    label,
    tickets: concatTickets(details.map(detail => {
      const row = ((detail.redone && detail.redone.labels) || []).find(item => item.label === label);
      return row ? row.tickets : [];
    }))
  }));
  const redoneSum = redoneLabels.reduce((count, row) => count + row.tickets.length, 0);
  return {
    weekdays,
    hours,
    moves,
    promotions: [...promotionMap.entries()]
      .map(([label, tickets]) => ({ label, tickets }))
      .sort((left, right) => right.tickets.length - left.tickets.length || left.label.localeCompare(right.label, 'pt')),
    redone: {
      total: details.reduce((count, detail) => count + ((detail.redone && detail.redone.total) || 0), 0),
      sum: redoneSum,
      labels: redoneLabels.map(row => ({
        label: row.label,
        count: row.tickets.length,
        percent: redonePercent(row.tickets.length, redoneSum),
        tickets: row.tickets
      }))
    }
  };
}

const SUBS_WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const NIGHT_FROM = '18:00';
const NIGHT_TO = '22:00';

function tiedLabels(items) {
  const ranked = (items || []).filter(item => item && item.value > 0 && item.label);
  if (!ranked.length) return { names: 'none', value: 0 };
  const max = Math.max(...ranked.map(item => item.value));
  return {
    names: ranked.filter(item => item.value === max).map(item => item.label).join(', '),
    value: max
  };
}

function subsCountWord(count, one, many) {
  return Number(count) === 1 ? one : many;
}

function subsRangeLabel(clean) {
  return `${clean.timeFrom}\u2013${clean.timeTo}`;
}

function coversNightWindow(filters) {
  const clean = assertSubsInput(filters);
  return toMinutes(clean.timeFrom) <= toMinutes(NIGHT_FROM) && toMinutes(clean.timeTo) >= toMinutes(NIGHT_TO);
}

function subsPhraseFacts(subs) {
  const list = Array.isArray(subs) ? subs : [];
  const hours = new Map();
  const days = SUBS_DAY_LABELS.map(() => 0);
  list.forEach(sub => {
    const detail = sub && sub.detail ? sub.detail : {};
    (detail.hours || []).forEach(band => {
      if (!band || !band.label) return;
      hours.set(band.label, (hours.get(band.label) || 0) + ((band.tickets || []).length));
    });
    (detail.weekdays || []).forEach((day, index) => {
      if (index < days.length) days[index] += ((day && day.tickets) || []).length;
    });
  });
  return {
    subsidiary: tiedLabels(list.map(sub => ({ label: sub.code, value: sub.tickets || 0 }))),
    band: tiedLabels([...hours.entries()].map(([label, value]) => ({ label, value }))),
    weekday: tiedLabels(SUBS_WEEKDAYS.map((label, index) => ({ label, value: days[index] || 0 }))),
    clarification: tiedLabels(list.map(sub => ({
      label: sub.code,
      value: sub.requestClarification && Number.isFinite(sub.requestClarification.count) ? sub.requestClarification.count : 0
    }))),
    redone: tiedLabels(list.map(sub => ({
      label: sub.code,
      value: sub.detail && sub.detail.redone && Number.isFinite(sub.detail.redone.sum) ? sub.detail.redone.sum : 0
    })))
  };
}

function subsLeadLines(facts, night) {
  const ticketWord = subsCountWord(facts.subsidiary.value, 'ticket', 'tickets');
  const bandWord = subsCountWord(facts.band.value, 'ticket', 'tickets');
  const periodLine = night
    ? `The night period with the most tickets is ${facts.band.names} with ${facts.band.value} ${bandWord}.`
    : `The period with the most tickets is ${facts.band.names} with ${facts.band.value} ${bandWord}.`;
  const weekdayLine = night
    ? `The weekday with the most tickets in the night period was ${facts.weekday.names}.`
    : `The weekday with the most tickets was ${facts.weekday.names}.`;
  const clarificationLine = night
    ? `The subsidiary with the most clarifications in the night period was ${facts.clarification.names} with ${facts.clarification.value}.`
    : `The subsidiary with the most clarifications was ${facts.clarification.names} with ${facts.clarification.value}.`;
  const redoneLine = night
    ? `The subsidiary with the most redones in the night period was ${facts.redone.names} with ${facts.redone.value}.`
    : `The subsidiary with the most redones was ${facts.redone.names} with ${facts.redone.value}.`;
  return [
    `The subsidiary with the most tickets in the period ${facts.range} was ${facts.subsidiary.names} with ${facts.subsidiary.value} ${ticketWord}.`,
    periodLine,
    weekdayLine,
    clarificationLine,
    redoneLine
  ];
}

function nightSubsSnapshot(issues, filters, options) {
  const clean = assertSubsInput({ ...filters, allDay: false, timeFrom: NIGHT_FROM, timeTo: NIGHT_TO });
  const windows = buildWindows(clean);
  const fieldId = options.subsidiaryField || '';
  const bands = hourBands(NIGHT_FROM, NIGHT_TO);
  const buckets = SUBS_BLOCKS.map(block => ({
    code: block.code,
    name: block.name,
    tickets: new Set(),
    hours: bands.map(() => []),
    weekdays: SUBS_DAY_LABELS.map(() => []),
    clarifications: [],
    redoneSeen: new Set(),
    redoneTickets: []
  }));
  const byCode = new Map(buckets.map(bucket => [bucket.code, bucket]));
  const seen = new Set();
  (Array.isArray(issues) ? issues : []).forEach(issue => {
    if (!allowedIssueType(issue)) return;
    const issueKey = issue && issue.key ? String(issue.key) : '';
    if (issueKey && seen.has(issueKey)) return;
    if (issueKey) seen.add(issueKey);
    const fields = issue && issue.fields ? issue.fields : {};
    const blocks = subsForText(readSubsidiary(fields, fieldId));
    if (!blocks.length) return;
    const createdParts = clockParts(fields.created);
    const clarifications = requestClarificationStays(issue, windows);
    const ticket = subsTicket(issue && issue.key, options);
    const createdHit = !!(createdParts && windowHit(createdParts, windows));
    blocks.forEach(block => {
      const bucket = byCode.get(block.code);
      if (!bucket) return;
      clarifications.forEach(() => bucket.clarifications.push(ticket));
      if (!createdHit) return;
      if (issueKey) bucket.tickets.add(issueKey);
      const band = bands.findIndex(entry => createdParts.minutes >= entry.from && createdParts.minutes < entry.to);
      if (band >= 0) bucket.hours[band].push(ticket);
      const day = weekdayIndex(createdParts.date);
      if (day >= 0 && day < bucket.weekdays.length) bucket.weekdays[day].push(ticket);
      if (!issueKey || !bucket.redoneSeen.has(issueKey)) {
        if (issueKey) bucket.redoneSeen.add(issueKey);
        bucket.redoneTickets.push({ ticket, values: redoneValues(fields[REDONE_FIELD_ID]) });
      }
    });
  });
  return buckets.map(bucket => ({
    code: bucket.code,
    tickets: bucket.tickets.size,
    requestClarification: { count: bucket.clarifications.length },
    detail: {
      hours: bands.map((band, index) => ({ label: band.label, tickets: bucket.hours[index] })),
      weekdays: bucket.weekdays.map(tickets => ({ tickets })),
      redone: subsRedone(bucket.redoneTickets)
    }
  }));
}

function subsReport(issues, filters, options = {}) {
  const clean = assertSubsInput(filters);
  const windows = buildWindows(clean);
  const fieldId = options.subsidiaryField || '';
  const asOfMs = Date.parse(options.asOf || new Date().toISOString());
  const buckets = SUBS_BLOCKS.map(block => ({
    code: block.code,
    name: block.name,
    created: [],
    newStay: [],
    newRequest: [],
    requestTodo: [],
    requestClarification: [],
    previousTodo: 0,
    moves: [],
    creations: [],
    redoneSeen: new Set(),
    redoneTickets: [],
    tickets: new Set()
  }));
  const byCode = new Map(buckets.map(bucket => [bucket.code, bucket]));
  const bands = hourBands(clean.timeFrom, clean.timeTo);
  const seenIssues = new Set();
  (Array.isArray(issues) ? issues : []).forEach(issue => {
    if (!allowedIssueType(issue)) return;
    const issueKey = issue && issue.key ? String(issue.key) : '';
    if (issueKey && seenIssues.has(issueKey)) return;
    if (issueKey) seenIssues.add(issueKey);
    const fields = issue && issue.fields ? issue.fields : {};
    const blocks = subsForText(readSubsidiary(fields, fieldId));
    if (!blocks.length) return;
    const createdParts = clockParts(fields.created);
    if (!createdParts) return;
    const todos = requestTodoStays(issue, windows);
    const clarifications = requestClarificationStays(issue, windows);
    const ticket = subsTicket(issue && issue.key, options);
    const promotion = subsPromotionLabel(fields);
    const selectedDay = clean.days.includes(createdParts.date);
    const createdHit = windowHit(createdParts, windows);
    blocks.forEach(block => {
      const bucket = byCode.get(block.code);
      if (!bucket) return;
      recordSubsMoves(bucket, clarifications, 'clarification', promotion, ticket);
      if (selectedDay) {
        recordSubsMoves(bucket, todos, 'todo', promotion, ticket);
        const redoneKey = ticket.key;
        if (!redoneKey || !bucket.redoneSeen.has(redoneKey)) {
          if (redoneKey) bucket.redoneSeen.add(redoneKey);
          bucket.redoneTickets.push({
            ticket,
            values: redoneValues(fields[REDONE_FIELD_ID])
          });
        }
        if (createdHit) {
          bucket.creations.push({
            minutes: createdParts.minutes,
            date: createdParts.date,
            ticket
          });
        }
        return;
      }
      todos.forEach(todo => {
        if (todo.date) bucket.previousTodo += 1;
      });
    });
    if (!selectedDay) {
      blocks.forEach(block => {
        const bucket = byCode.get(block.code);
        if (!bucket) return;
        bucket.requestClarification.push(...clarifications);
      });
      return;
    }
    const history = sortedStatusHistory(issue);
    const requestChanges = history.filter(move => (
      isNewName(move.from) && isRequestName(move.to) && windowHit(clockParts(move.at), windows)
    )).map(move => ({ minutes: clockParts(move.at).minutes }));
    const news = newStaysFor(issue, windows, asOfMs);
    blocks.forEach(block => {
      const bucket = byCode.get(block.code);
      if (!bucket) return;
      const key = issue && issue.key ? String(issue.key) : '';
      if (key && createdHit) bucket.tickets.add(key);
      if (createdHit) bucket.created.push({ minutes: createdParts.minutes });
      bucket.newStay.push(...news);
      bucket.newRequest.push(...requestChanges);
      bucket.requestTodo.push(...todos);
      bucket.requestClarification.push(...clarifications);
    });
  });
  const subs = buckets.map(bucket => {
    const detail = Object.assign(subsDetail(bucket.moves, bands, bucket.creations), {
      redone: subsRedone(bucket.redoneTickets)
    });
    const listed = label => {
      const row = detail.moves.find(item => item.label === label);
      return row && Array.isArray(row.tickets) ? row.tickets.length : 0;
    };
    const requestTodo = durationSummary(bucket.requestTodo);
    const requestClarification = durationSummary(bucket.requestClarification);
    requestTodo.count = listed('Request → To do');
    requestClarification.count = listed('Request → Clarification');
    const opened = detail.weekdays.reduce((sum, day) => sum + day.tickets.length, 0);
    return {
      code: bucket.code,
      name: bucket.name,
      tickets: opened,
      createdBand: creationBand(bucket.created),
      previousTodo: bucket.previousTodo,
      created: clockSummary(bucket.created),
      newStay: durationSummary(bucket.newStay),
      newRequest: clockSummary(bucket.newRequest, 'label'),
      requestTodo,
      requestClarification,
      detail
    };
  });
  const periodFacts = subsPhraseFacts(subs);
  periodFacts.range = subsRangeLabel(clean);
  const nightFacts = subsPhraseFacts(nightSubsSnapshot(options.nightIssues || issues, filters, options));
  nightFacts.range = `${NIGHT_FROM}\u2013${NIGHT_TO}`;
  return {
    subs,
    share: subsShare(subs),
    all: allSubsDetail(subs),
    lead: {
      period: subsLeadLines(periodFacts, false),
      night: subsLeadLines(nightFacts, true)
    }
  };
}

function subsShare(subs) {
  const rows = (Array.isArray(subs) ? subs : []).map(sub => ({
    code: sub.code,
    name: sub.name,
    clarification: sub.requestClarification && Number.isFinite(sub.requestClarification.count) ? sub.requestClarification.count : 0,
    redone: sub.detail && sub.detail.redone && Number.isFinite(sub.detail.redone.sum) ? sub.detail.redone.sum : 0
  }));
  const clarificationTotal = rows.reduce((sum, row) => sum + row.clarification, 0);
  const redoneTotal = rows.reduce((sum, row) => sum + row.redone, 0);
  return {
    clarificationTotal,
    redoneTotal,
    subs: rows.map(row => ({
      code: row.code,
      name: row.name,
      clarification: row.clarification,
      clarificationPercent: redonePercent(row.clarification, clarificationTotal),
      redone: row.redone,
      redonePercent: redonePercent(row.redone, redoneTotal)
    }))
  };
}

function browseField(fieldId) {
  const id = validFieldId(fieldId);
  const match = id.match(/^customfield_(\d+)$/);
  if (match) return `cf[${match[1]}]`;
  if (id) return id;
  return '"COE_subsidiaries"';
}

function browseDate(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (!isIsoDate(text)) fail(400, 'Data inválida.');
  return text;
}

function assertBrowseInput(input) {
  if (!input || typeof input !== 'object') fail(400, 'Filtros inválidos.');
  const sub = String(input.sub || '').trim();
  const label = String(input.label || '').trim();
  if (!sub && !label) fail(400, 'Informe a sub ou o label.');
  if (sub.length > 80 || label.length > 255 || /[\u0000-\u001f]/.test(sub) || /[\u0000-\u001f]/.test(label)) {
    fail(400, 'Filtro inválido.');
  }
  const blocks = sub ? subsForText(sub) : [];
  if (sub && !blocks.length) fail(400, 'Informe uma sub conhecida: Chile, Peru, Colombia ou Mexico.');
  const dateFrom = browseDate(input.dateFrom);
  const dateTo = browseDate(input.dateTo);
  if (dateFrom && dateTo && dateFrom > dateTo) fail(400, 'A data final precisa ser igual ou depois da inicial.');
  return { sub, label, blocks, dateFrom, dateTo };
}

function buildBrowseJql(filters, fieldId) {
  const clean = assertBrowseInput(filters);
  const parts = [`project = ${SUBS_PROJECT_KEY}`];
  if (clean.blocks.length) {
    const field = browseField(fieldId);
    const values = [];
    clean.blocks.forEach(block => {
      const options = field === 'cf[19176]' && block.code === 'SAMCOL'
        ? [block.name]
        : [block.name, block.code];
      options.forEach(value => {
        if (!values.includes(value)) values.push(value);
      });
    });
    parts.push(`(${values.map(value => `${field} = ${jqlQuote(value)}`).join(' OR ')})`);
  }
  if (clean.label) parts.push(`labels = ${jqlQuote(clean.label)}`);
  if (clean.dateFrom) parts.push(`created >= ${jqlQuote(jiraStamp(clean.dateFrom, '00:00'))}`);
  if (clean.dateTo) parts.push(`created < ${jqlQuote(jiraStamp(nextIsoDate(clean.dateTo), '00:00'))}`);
  return `${parts.join(' AND ')} ORDER BY updated DESC`;
}

function statusPath(issue) {
  const fields = issue && issue.fields ? issue.fields : {};
  const names = [];
  const push = name => {
    const text = String(name || '').trim();
    if (!text || foldStatus(names[names.length - 1]) === foldStatus(text)) return;
    names.push(text);
  };
  sortedStatusHistory(issue).forEach((move, index) => {
    if (index === 0) push(move.from);
    push(move.to);
  });
  push(statusName(fields.status));
  return names;
}

const REDONE_LABELS = ['rwiotd', 'raw', 'rwiott', 'rmt', 'rar', 'rsde'];
const REDONE_FIELD_ID = 'customfield_20916';

function redoneValues(field) {
  const found = [];
  const visit = item => {
    if (item == null || item === '') return;
    if (Array.isArray(item)) {
      item.forEach(visit);
      return;
    }
    if (typeof item === 'object') {
      if (Object.prototype.hasOwnProperty.call(item, 'value')) visit(item.value);
      return;
    }
    const label = String(item).trim().toLowerCase();
    if (label) found.push(label);
  };
  visit(field);
  return found;
}

function browseMatches(issue, clean, fieldId) {
  const fields = issue && issue.fields ? issue.fields : {};
  const subText = readSubsidiary(fields, fieldId);
  const shownSub = subText === '(vazio)' ? '' : subText;
  const wanted = new Set(clean.blocks.map(block => block.code));
  if (wanted.size && !subsForText(shownSub).some(block => wanted.has(block.code))) return false;
  if (clean.label) {
    const labels = Array.isArray(fields.labels) ? fields.labels.map(item => String(item)) : [];
    if (!labels.includes(clean.label)) return false;
  }
  if (clean.dateFrom || clean.dateTo) {
    const created = zonedParts(fields.created);
    if (!created) return false;
    if (clean.dateFrom && created.date < clean.dateFrom) return false;
    if (clean.dateTo && created.date >= nextIsoDate(clean.dateTo)) return false;
  }
  return true;
}

function redonePercent(count, total) {
  if (!total || !count) return '0%';
  const value = Math.round((count / total) * 1000) / 10;
  return `${Number.isInteger(value) ? value : value.toFixed(1)}%`;
}

function countRedone(issues, skip) {
  const counts = {};
  REDONE_LABELS.forEach(label => { counts[label] = 0; });
  let total = 0;
  (Array.isArray(issues) ? issues : []).forEach(issue => {
    total += 1;
    const fields = issue && issue.fields ? issue.fields : {};
    const seen = new Set();
    redoneValues(fields[REDONE_FIELD_ID]).forEach(label => {
      if (label === skip || seen.has(label) || !Object.prototype.hasOwnProperty.call(counts, label)) return;
      counts[label] += 1;
      seen.add(label);
    });
  });
  return {
    total,
    labels: REDONE_LABELS.filter(label => label !== skip).map(label => ({
      label,
      count: counts[label],
      percent: redonePercent(counts[label], total)
    }))
  };
}

function browseRedone(issues, filters, options = {}) {
  const clean = assertBrowseInput(filters);
  const fieldId = options.fieldId || '';
  const skip = String(clean.label || '').trim().toLowerCase();
  const matched = (Array.isArray(issues) ? issues : []).filter(issue => browseMatches(issue, clean, fieldId));
  return countRedone(matched, skip);
}

function browseRows(issues, filters, options = {}) {
  const clean = assertBrowseInput(filters);
  const fieldId = options.fieldId || '';
  return (Array.isArray(issues) ? issues : []).map(issue => {
    if (!browseMatches(issue, clean, fieldId)) return null;
    const fields = issue && issue.fields ? issue.fields : {};
    const subText = readSubsidiary(fields, fieldId);
    const shownSub = subText === '(vazio)' ? '' : subText;
    const row = {
      key: issue && issue.key ? String(issue.key) : '',
      summary: typeof fields.summary === 'string' ? fields.summary : '',
      sub: shownSub,
      status: statusName(fields.status)
    };
    if (options.advanced) row.path = statusPath(issue);
    return row;
  }).filter(Boolean);
}

function browseCellValues(row, column) {
  if (column === 'path') {
    const path = row && Array.isArray(row.path) ? row.path : String(row && row.path || '').split(',');
    return path.map(part => String(part || '').trim()).filter(Boolean);
  }
  const value = row && column === 'key' ? row.key
    : row && column === 'summary' ? row.summary
      : row && column === 'sub' ? row.sub
        : row && column === 'status' ? row.status
          : '';
  const text = String(value || '').trim();
  return text ? [text] : [];
}

function browseColumnValues(issues, column) {
  const seen = [];
  (Array.isArray(issues) ? issues : []).forEach(row => {
    browseCellValues(row, column).forEach(value => {
      if (!seen.includes(value)) seen.push(value);
    });
  });
  return seen;
}

function browseFilterRows(issues, filters) {
  const selected = filters && typeof filters === 'object' ? filters : {};
  return (Array.isArray(issues) ? issues : []).filter(row => (
    Object.keys(selected).every(column => {
      const wanted = String(selected[column] || '').trim();
      if (!wanted) return true;
      return browseCellValues(row, column).includes(wanted);
    })
  ));
}

function overtimeWhen(iso) {
  const parts = zonedParts(iso);
  if (!parts) return '';
  const [year, month, day] = parts.date.split('-');
  const hour = String(Math.floor(parts.minutes / 60)).padStart(2, '0');
  const minute = String(parts.minutes % 60).padStart(2, '0');
  return `${day}/${month}/${year}, ${hour}:${minute}`;
}

function overtimeCells(line) {
  if (line.includes('\t')) return line.split('\t').map(cell => cell.trim());
  if (line.includes('|')) {
    return line.split('|').map(cell => cell.trim()).filter((cell, index, list) => {
      if (!cell && (index === 0 || index === list.length - 1)) return false;
      return true;
    });
  }
  return line.split(/\s{2,}/).map(cell => cell.trim());
}

function parseOvertimeTsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === '\t') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      cell = '';
      if (row.some(value => value)) rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (cell.length || row.length) {
    row.push(cell.trim());
    if (row.some(value => value)) rows.push(row);
  }
  return rows;
}

function parseOvertimeTable(text) {
  const raw = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!raw.trim()) return [];
  if (raw.includes('\t')) return parseOvertimeTsv(raw);
  return raw.split('\n').filter(line => line.trim()).map(line => overtimeCells(line));
}

function overtimeTicketOnly(cells) {
  const filled = cells.map(value => String(value || '').trim()).filter(Boolean);
  if (filled.length !== 1) return false;
  if (!overtimeKeys(filled[0]).length) return false;
  const rest = filled[0]
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[A-Z][A-Z0-9]+-\d+/gi, ' ')
    .replace(/[^a-z0-9]+/gi, '');
  return rest === '';
}

function overtimeHeaderName(cell) {
  const name = foldStatus(cell);
  if (name === 'day requested') return 'day';
  if (name === 'sub') return 'sub';
  if (name === 'campaing' || name === 'campaign') return 'campaign';
  if (name === 'start time brt') return 'start';
  if (name === 'end time brt') return 'end';
  if (name === 'tickets trabalhados') return 'tickets';
  return '';
}

function overtimeKeys(cell) {
  const found = String(cell || '').match(/[A-Z][A-Z0-9]+-\d+/gi) || [];
  const seen = [];
  found.forEach(key => {
    const clean = key.toUpperCase();
    if (!seen.includes(clean)) seen.push(clean);
  });
  return seen;
}

function parseOvertimeSheet(text) {
  const raw = String(text || '');
  if (raw.length > 100000) fail(400, 'A planilha está grande demais.');
  const table = parseOvertimeTable(raw);
  if (!table.length) fail(400, 'Cole a planilha.');
  const header = table[0].map(overtimeHeaderName);
  const hasHeader = header.includes('tickets') || header.filter(Boolean).length >= 3;
  const index = { day: 0, sub: 1, campaign: 2, start: 3, end: 4, tickets: 5 };
  if (hasHeader) header.forEach((name, at) => { if (name) index[name] = at; });
  const rows = [];
  let lastDay = '';
  table.slice(hasHeader ? 1 : 0).forEach(cells => {
    if (overtimeTicketOnly(cells) && rows.length) {
      overtimeKeys(cells.filter(Boolean).join('\n')).forEach(key => {
        if (!rows[rows.length - 1].keys.includes(key)) rows[rows.length - 1].keys.push(key);
      });
      return;
    }
    const pick = name => String(cells[index[name]] || '').trim();
    let day = pick('day');
    if (!day) day = lastDay;
    if (day) lastDay = day;
    const row = {
      day,
      sub: pick('sub'),
      campaign: pick('campaign'),
      start: pick('start'),
      end: pick('end'),
      keys: overtimeKeys(pick('tickets'))
    };
    if (!row.day && !row.sub && !row.campaign && !row.start && !row.end && !row.keys.length) return;
    rows.push(row);
  });
  if (!overtimeTickets(rows).length) fail(400, 'Nenhum ticket na planilha.');
  return { rows };
}

function overtimeTickets(rows) {
  const items = [];
  (Array.isArray(rows) ? rows : []).forEach(row => {
    (row && row.keys || []).forEach(key => {
      items.push({
        key,
        day: row.day || '',
        sub: row.sub || 'Sem sub',
        campaign: row.campaign || '',
        start: row.start || '',
        end: row.end || ''
      });
    });
  });
  return items;
}

function acceptOvertimeRows(rows) {
  if (!Array.isArray(rows)) fail(400, 'Cole a planilha.');
  let lastDay = '';
  const clean = [];
  rows.forEach(row => {
    if (!row || typeof row !== 'object') return;
    const keys = overtimeKeys(Array.isArray(row.keys) ? row.keys.join('\n') : String(row.keys || ''));
    let day = String(row.day || '').trim();
    if (!day) day = lastDay;
    if (day) lastDay = day;
    if (!keys.length) return;
    clean.push({
      day,
      sub: String(row.sub || '').trim(),
      campaign: String(row.campaign || '').trim(),
      start: String(row.start || '').trim(),
      end: String(row.end || '').trim(),
      keys
    });
  });
  if (!overtimeTickets(clean).length) fail(400, 'Nenhum ticket na planilha.');
  return clean;
}

function overtimeStatusAt(issue, expected) {
  const history = sortedStatusHistory(issue);
  const wanted = foldStatus(expected);
  const hit = history.find(move => foldStatus(move.to) === wanted && move.at);
  if (hit) return hit.at;
  const created = issue && issue.fields && issue.fields.created || '';
  if (history.length && foldStatus(history[0].from) === wanted && created) return created;
  return '';
}

function overtimeMoment(at, label, missingText) {
  if (!at) return { label, at: '', text: missingText, missing: true };
  return { label, at, text: overtimeWhen(at), missing: false };
}

function overtimeStatusMoves(issue) {
  const times = [];
  sortedStatusHistory(issue).forEach(move => {
    if (move.at && !times.includes(move.at)) times.push(move.at);
  });
  return times;
}

function overtimeFacts(issue) {
  const created = issue && issue.fields && issue.fields.created || '';
  return {
    created: overtimeMoment(created, 'New', 'Não houve'),
    inProgress: overtimeMoment(overtimeStatusAt(issue, 'IN PROGRESS'), 'IN PROGRESS', 'Não passou'),
    productionOk: overtimeMoment(overtimeStatusAt(issue, 'PRODUCTION OK'), 'PRODUCTION OK', 'Não passou'),
    moves: overtimeStatusMoves(issue)
  };
}

function overtimeDay(value) {
  const text = String(value || '').trim();
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return '';
    return `${iso[1]}-${iso[2]}-${iso[3]}`;
  }
  const local = text.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})/);
  if (!local) return '';
  const day = Number(local[1]);
  const month = Number(local[2]);
  let year = Number(local[3]);
  if (year < 100) year += 2000;
  if (month < 1 || month > 12 || day < 1 || day > 31) return '';
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function overtimeClock(value) {
  const match = String(value || '').trim().match(/^(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

function overtimeNextDate(date) {
  const [year, month, day] = date.split('-').map(Number);
  const stamp = new Date(Date.UTC(year, month - 1, day));
  stamp.setUTCDate(stamp.getUTCDate() + 1);
  return stamp.toISOString().slice(0, 10);
}

function overtimeLocalInstant(date, minutes) {
  const hour = String(Math.floor(minutes / 60)).padStart(2, '0');
  const minute = String(minutes % 60).padStart(2, '0');
  let utc = Date.parse(`${date}T${hour}:${minute}:00Z`);
  if (Number.isNaN(utc)) return NaN;
  for (let step = 0; step < 4; step += 1) {
    const parts = zonedParts(utc);
    if (!parts) return NaN;
    const shownHour = String(Math.floor(parts.minutes / 60)).padStart(2, '0');
    const shownMinute = String(parts.minutes % 60).padStart(2, '0');
    const delta = Date.parse(`${date}T${hour}:${minute}:00Z`) - Date.parse(`${parts.date}T${shownHour}:${shownMinute}:00Z`);
    if (delta === 0) return utc;
    utc += delta;
  }
  return utc;
}

function overtimeWindow(day, start, end) {
  const date = overtimeDay(day);
  const startMinutes = overtimeClock(start);
  const endMinutes = overtimeClock(end);
  if (!date || startMinutes == null || endMinutes == null) return null;
  const startMs = overtimeLocalInstant(date, startMinutes);
  const endDate = endMinutes < startMinutes ? overtimeNextDate(date) : date;
  const endMs = overtimeLocalInstant(endDate, endMinutes);
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) return null;
  return { startMs, endMs };
}

function overtimePlace(at, window) {
  const ms = new Date(at).getTime();
  if (!window || Number.isNaN(ms)) return '';
  if (ms < window.startMs) return 'before';
  if (ms > window.endMs) return 'after';
  return 'inside';
}

function overtimeClockText(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function overtimeWindowParts(day, start, end) {
  const date = overtimeDay(day);
  const startMinutes = overtimeClock(start);
  const endMinutes = overtimeClock(end);
  const dayText = date
    ? `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`
    : (String(day || '').trim() || '—');
  const startText = startMinutes == null ? (String(start || '').trim() || '—') : overtimeClockText(startMinutes);
  const endText = endMinutes == null ? (String(end || '').trim() || '—') : overtimeClockText(endMinutes);
  return { day: dayText, hours: `${startText}–${endText}` };
}

function overtimeWindowId(day, start, end) {
  const date = overtimeDay(day);
  const startMinutes = overtimeClock(start);
  const endMinutes = overtimeClock(end);
  if (!date || startMinutes == null || endMinutes == null) {
    return `raw|${String(day || '').trim()}|${String(start || '').trim()}|${String(end || '').trim()}`;
  }
  return `${date}|${startMinutes}|${endMinutes}`;
}

function overtimeMoveTimes(ticket) {
  const times = [];
  const add = at => { if (at && !times.includes(at)) times.push(at); };
  (Array.isArray(ticket && ticket.moves) ? ticket.moves : []).forEach(add);
  const progress = ticket && ticket.inProgress || {};
  if (progress.at && !progress.missing) add(progress.at);
  const done = ticket && ticket.productionOk || {};
  if (done.at && !done.missing) add(done.at);
  return times;
}

function overtimeShiftCounts(tickets) {
  const days = [];
  const byDay = new Map();
  (Array.isArray(tickets) ? tickets : []).forEach(ticket => {
    const key = String(ticket && ticket.key || '').toUpperCase();
    if (!key) return;
    const parts = overtimeWindowParts(ticket.day, ticket.start, ticket.end);
    const dayId = overtimeDay(ticket.day) || parts.day;
    if (!byDay.has(dayId)) {
      const block = { day: parts.day, bands: [], bandIds: new Set(), seen: new Set(), tickets: [] };
      byDay.set(dayId, block);
      days.push(block);
    }
    const block = byDay.get(dayId);
    const bandId = overtimeWindowId(ticket.day, ticket.start, ticket.end);
    if (!block.bandIds.has(bandId)) {
      const window = overtimeWindow(ticket.day, ticket.start, ticket.end);
      block.bandIds.add(bandId);
      block.bands.push({
        hours: parts.hours,
        startMs: window ? window.startMs : Number.POSITIVE_INFINITY,
        endMs: window ? window.endMs : Number.NEGATIVE_INFINITY,
        valid: !!window
      });
    }
    if (block.seen.has(key)) return;
    block.seen.add(key);
    block.tickets.push(ticket);
  });
  return days.map(block => {
    const bands = block.bands.slice().sort((left, right) => {
      if (left.valid !== right.valid) return left.valid ? -1 : 1;
      return left.startMs - right.startMs || left.endMs - right.endMs;
    });
    const valid = bands.filter(band => band.valid);
    const span = valid.length ? {
      startMs: Math.min(...valid.map(band => band.startMs)),
      endMs: Math.max(...valid.map(band => band.endMs))
    } : null;
    const opened = { inside: 0, before: 0 };
    const closed = { inside: 0, after: 0 };
    let worked = 0;
    block.tickets.forEach(ticket => {
      const createdAt = ticket.created && ticket.created.at;
      const createdPlace = createdAt ? overtimePlace(createdAt, span) : '';
      const moveInside = overtimeMoveTimes(ticket).some(at => overtimePlace(at, span) === 'inside');
      if (createdPlace === 'inside') {
        opened.inside += 1;
        worked += 1;
      } else if (createdPlace === 'before' && moveInside) {
        opened.before += 1;
        worked += 1;
      }
      const done = ticket.productionOk || {};
      if (!done.at || done.missing) return;
      const donePlace = overtimePlace(done.at, span);
      if (donePlace === 'inside') closed.inside += 1;
      if (donePlace === 'after') closed.after += 1;
    });
    return {
      day: block.day,
      hours: bands.map(band => band.hours).join(', '),
      opened,
      closed,
      worked
    };
  });
}

function overtimeReport(items, lookups) {
  const found = lookups && typeof lookups === 'object' ? lookups : {};
  const groups = [];
  const bySub = new Map();
  (Array.isArray(items) ? items : []).forEach(item => {
    const sub = item && item.sub ? item.sub : 'Sem sub';
    if (!bySub.has(sub)) {
      const group = { sub, tickets: [] };
      bySub.set(sub, group);
      groups.push(group);
    }
    const looked = found[item.key] || {};
    const facts = looked.error ? null : overtimeFacts(looked.issue || {});
    bySub.get(sub).tickets.push({
      key: item.key,
      day: item.day || '',
      sub,
      campaign: item.campaign || '',
      start: item.start || '',
      end: item.end || '',
      error: looked.error || '',
      created: facts ? facts.created : { label: 'New', at: '', text: 'Não houve', missing: true },
      inProgress: facts ? facts.inProgress : { label: 'IN PROGRESS', at: '', text: 'Não passou', missing: true },
      productionOk: facts ? facts.productionOk : { label: 'PRODUCTION OK', at: '', text: 'Não passou', missing: true },
      moves: facts && Array.isArray(facts.moves) ? facts.moves : []
    });
  });
  groups.forEach(group => {
    group.windows = overtimeShiftCounts(group.tickets);
  });
  return { groups };
}

const jiraSearchApi = {
  JIRA_PAGE_SIZE,
  JIRA_MAX_ISSUES,
  JIRA_FIELDS,
  CLARIFICATION_FIELDS,
  SUBS_PROJECT_KEY,
  SUBS_FIELDS,
  SUBS_BLOCKS,
  JIRA_TZ,
  COE_SUBSIDIARIES_NAME,
  PROMOTION_FIELD_ID,
  fieldIdByName,
  subsidiaryFieldId,
  promotionValue,
  issueTypeName,
  searchUsers,
  authorMatches,
  stripSecrets,
  promotionCounts,
  hourBands,
  metricLeaders,
  assertSearchInput,
  buildSearchJql,
  buildClarificationJql,
  clarificationGroups,
  assertSubsInput,
  buildSubsJql,
  subsReport,
  coversNightWindow,
  allSubsDetail,
  assertBrowseInput,
  buildBrowseJql,
  browseRows,
  browseRedone,
  REDONE_FIELD_ID,
  browseColumnValues,
  browseFilterRows,
  parseOvertimeSheet,
  overtimeTickets,
  acceptOvertimeRows,
  overtimeFacts,
  overtimeShiftCounts,
  overtimeReport,
  statusMoveKind,
  zonedParts,
  instantInWindows,
  buildRows,
  filterByTransition,
  metricsForRows,
  countMoves,
  collectIssues
};

if (typeof module !== 'undefined' && module.exports) module.exports = jiraSearchApi;
if (typeof window !== 'undefined') window.jiraSearch = jiraSearchApi;
