const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const jira = require('./jira-search');
const server = require('./server');
const EMPTY_METRICS = path.join(os.tmpdir(), `sds-metrics-empty-${process.pid}.json`);

const FILTERS = { user: 'Ada', timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] };
const RANGE_18_22 = { timeFrom: '18:00', timeTo: '22:00' };
const RANGE_18_19 = { timeFrom: '18:00', timeTo: '19:00' };

function issue(key, extra) {
  const author = !Object.prototype.hasOwnProperty.call(extra, 'author')
    ? { displayName: 'Ada' }
    : (extra.author && typeof extra.author === 'object'
      ? extra.author
      : (extra.author ? { displayName: extra.author } : null));
  return {
    key,
    fields: {
      summary: extra.summary || key,
      status: { name: extra.status || 'To Do' },
      assignee: { displayName: extra.assignee || 'Ada' },
      updated: extra.updated,
      issuetype: extra.issuetype || { name: 'Knox Approval' },
      ...(extra.fieldsExtra || {})
    },
    changelog: {
      histories: extra.history === null ? [] : (extra.histories || [{
        created: extra.at,
        author,
        items: extra.items || [{ field: extra.field || 'status', fromString: extra.from, toString: extra.to }]
      }])
    }
  };
}

async function testJql() {
  const jql = jira.buildSearchJql({
    user: 'Ada "Silva"',
    timeFrom: '18:00',
    timeTo: '19:00',
    days: ['2026-11-11', '2026-11-10']
  });
  assert.equal(jql.includes('assignee ='), false);
  assert.ok(jql.includes('status changed BY "Ada \\"Silva\\"" DURING ('));
  assert.ok(jql.includes('2026/11/10 18:00'));
  assert.ok(jql.includes('2026/11/10 18:59'));
  assert.ok(jql.includes('2026/11/11 18:00'));
  assert.ok(jql.indexOf('2026/11/10') < jql.indexOf('2026/11/11'));
  assert.equal(jira.JIRA_FIELDS.join(','), 'summary,status,assignee,updated,issuetype');
  const many = jira.buildSearchJql({
    user: ' Ada , Bruno Costa ',
    timeFrom: '18:00',
    timeTo: '19:00',
    days: ['2026-11-10', '2026-11-11']
  });
  assert.ok(many.includes('status changed BY "Ada" DURING ('));
  assert.ok(many.includes('status changed BY "Bruno Costa" DURING ('));
  assert.equal(many.includes('BY "Ada, Bruno Costa"'), false);
  assert.equal((many.match(/status changed BY/g) || []).length, 4);
  const alone = jira.buildSearchJql({ user: 'Ada', timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] });
  assert.equal((alone.match(/status changed BY/g) || []).length, 1);
  const clarification = jira.buildClarificationJql({
    user: ' Ada , Bruno Costa ',
    timeFrom: '18:00',
    timeTo: '19:00',
    days: ['2026-11-10', '2026-11-11']
  });
  assert.ok(clarification.includes('status WAS "Clarification" DURING ("2026/11/10 18:00", "2026/11/10 18:59")'));
  assert.ok(clarification.includes('status WAS "Clarification" DURING ("2026/11/11 18:00", "2026/11/11 18:59")'));
  assert.ok(clarification.includes('status changed BY "Ada" TO "Clarification"'));
  assert.ok(clarification.includes('status changed BY "Bruno Costa" TO "Clarification"'));
  assert.equal(clarification.includes('status changed BY "Ada" DURING'), false);
  assert.equal(clarification.includes('status changed BY "Bruno Costa" DURING'), false);
  assert.equal((clarification.match(/status changed BY/g) || []).length, 2);
  assert.deepEqual(jira.CLARIFICATION_FIELDS, ['summary', 'status', 'issuetype']);
  assert.equal(jira.assertSearchInput({ user: ' , ', timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] }).user, '');
  assert.throws(() => jira.assertSearchInput({ user: 'Ada', timeFrom: '19:00', timeTo: '18:00', days: ['2026-11-10'] }), /depois do inicial/);
  const whole = jira.assertSearchInput({ allDay: true, user: 'Ada', timeFrom: '19:00', timeTo: '18:00', days: ['2026-11-30'] });
  assert.equal(whole.timeFrom, '00:00');
  assert.equal(whole.timeTo, '24:00');
  const wholeJql = jira.buildSearchJql({ allDay: true, user: 'Ada', timeFrom: '19:00', timeTo: '18:00', days: ['2026-11-30', '2026-12-31'] });
  assert.ok(wholeJql.includes('status changed BY "Ada" DURING ("2026/11/30 00:00", "2026/11/30 23:59")'));
  assert.ok(wholeJql.includes('status changed BY "Ada" DURING ("2026/12/31 00:00", "2026/12/31 23:59")'));
  assert.equal(wholeJql.includes('19:00'), false);
  assert.equal(wholeJql.includes('2026/12/01'), false);
  const wholeClarification = jira.buildClarificationJql({ allDay: true, user: 'Ada', days: ['2026-11-30'] });
  assert.ok(wholeClarification.includes('status WAS "Clarification" DURING ("2026/11/30 00:00", "2026/11/30 23:59")'));
  assert.equal(wholeClarification.includes('2026/12/01'), false);
  const dayBands = jira.hourBands('00:00', '24:00');
  assert.equal(dayBands.length, 24);
  assert.equal(dayBands[0].label, '0h–1h');
  assert.equal(dayBands[23].from, 23 * 60);
  assert.equal(dayBands[23].to, 24 * 60);
  assert.equal(jira.instantInWindows('2026-11-30T23:59:00.000-0300', [{ date: '2026-11-30', start: 0, end: 24 * 60 }]), true);
  assert.equal(jira.instantInWindows('2026-12-01T00:00:00.000-0300', [{ date: '2026-11-30', start: 0, end: 24 * 60 }]), false);
  assert.throws(() => jira.assertSearchInput({ user: 'Ada\nSilva', timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] }), /inválido/);
}

async function testEmptyUserSearch() {
  const jql = jira.buildSearchJql({
    user: '',
    timeFrom: '18:00',
    timeTo: '19:00',
    days: ['2026-11-10'],
    subsidiaryField: 'customfield_19176'
  });
  assert.equal(jql.includes('status changed BY'), false);
  assert.ok(jql.includes('project = LC'));
  ['Colombia', 'Chile', 'Mexico', 'Peru'].forEach(name => {
    assert.ok(jql.includes(`cf[19176] = "${name}"`));
  });
  ['SAMCOL', 'SECH', 'SEM', 'SEPR'].forEach(code => {
    assert.equal(jql.includes(`"${code}"`), false);
  });
  assert.ok(jql.includes('status changed DURING ("2026/11/10 18:00", "2026/11/10 18:59")'));
  const otherField = jira.buildSearchJql({
    user: ' ',
    timeFrom: '18:00',
    timeTo: '19:00',
    days: ['2026-11-10'],
    subsidiaryField: 'customfield_10234'
  });
  assert.ok(otherField.includes('cf[10234] = "Colombia"'));
  assert.ok(otherField.includes('cf[10234] = "SAMCOL"'));
  assert.ok(otherField.includes('cf[10234] = "Chile"'));
  assert.ok(otherField.includes('cf[10234] = "SECH"'));
  assert.ok(otherField.includes('cf[10234] = "Mexico"'));
  assert.ok(otherField.includes('cf[10234] = "SEM"'));
  assert.ok(otherField.includes('cf[10234] = "Peru"'));
  assert.ok(otherField.includes('cf[10234] = "SEPR"'));
  const filled = jira.buildSearchJql({
    user: 'Ada',
    timeFrom: '18:00',
    timeTo: '19:00',
    days: ['2026-11-10'],
    subsidiaryField: 'customfield_19176'
  });
  assert.ok(filled.includes('status changed BY "Ada" DURING ("2026/11/10 18:00", "2026/11/10 18:59")'));
  assert.equal(filled.includes('project = LC'), false);
  assert.equal(filled.includes('cf[19176]'), false);
  const subs = jira.buildSubsJql({ timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] });
  assert.equal(subs.includes('DURING'), false);
  const built = jira.buildRows([
    issue('LC-1', { from: 'Request', to: 'To do', at: '2026-11-10T18:10:00.000-0300', author: 'Bruno Costa' }),
    issue('LC-2', { from: 'Request', to: 'Clarification', at: '2026-11-10T18:20:00.000-0300', author: 'Carla Mendes' }),
    issue('LC-3', { from: 'Request', to: 'Done', at: '2026-11-10T18:30:00.000-0300', author: 'Bruno Costa' }),
    issue('LC-4', { from: 'Request', to: 'To do', at: '2026-11-10T17:40:00.000-0300', author: 'Bruno Costa' })
  ], { user: '', timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] });
  assert.deepEqual(built.rows.map(row => row.key), ['LC-1', 'LC-2']);
  const counts = jira.countMoves(built.rows);
  assert.equal(counts.todo, 1);
  assert.equal(counts.clarification, 1);
  const named = jira.buildRows([
    issue('LC-1', { from: 'Request', to: 'To do', at: '2026-11-10T18:10:00.000-0300', author: 'Bruno Costa' })
  ], FILTERS);
  assert.equal(named.rows.length, 0);
}

function testIssueTypeFilter() {
  const clause = 'issuetype in ("Knox Approval", "Customer Success", "3PD Project", "Operations")';
  const search = jira.buildSearchJql(FILTERS);
  const open = jira.buildSearchJql({
    user: '',
    timeFrom: '18:00',
    timeTo: '19:00',
    days: ['2026-11-10'],
    subsidiaryField: 'customfield_19176'
  });
  const clarification = jira.buildClarificationJql(FILTERS);
  const subs = jira.buildSubsJql({ timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] });
  [search, open, clarification, subs].forEach(jql => {
    assert.ok(jql.includes(clause));
    assert.equal(jql.includes('issuelinks'), false);
  });
  assert.equal(subs.includes('DURING'), false);
  const types = ['Knox Approval', 'Customer Success', '3PD Project', 'Operations'];
  const kept = types.map((name, index) => issue(`LC-${index + 1}`, {
    from: 'Request',
    to: 'To do',
    at: '2026-11-10T18:10:00.000-0300',
    issuetype: { name }
  }));
  const other = issue('LC-9', {
    from: 'Request',
    to: 'To do',
    at: '2026-11-10T18:15:00.000-0300',
    issuetype: { name: 'Bug' }
  });
  other.fields.issuelinks = [{ outwardIssue: { fields: { issuetype: { name: 'Knox Approval' } } } }];
  const built = jira.buildRows(kept.concat(other), FILTERS);
  assert.deepEqual(built.rows.map(row => row.key), ['LC-1', 'LC-2', 'LC-3', 'LC-4']);
  const subsKept = types.map((name, index) => subsIssue(`LC-${index + 1}`, {
    subsidiary: 'Chile',
    created: '2026-11-10T18:10:00.000-0300',
    issuetype: { name },
    histories: [{ at: '2026-11-10T18:20:00.000-0300', from: 'New', to: 'Request' }]
  }));
  const foreign = subsIssue('LC-9', {
    subsidiary: 'Chile',
    created: '2026-11-10T18:12:00.000-0300',
    issuetype: { name: 'Task' },
    histories: [{ at: '2026-11-10T18:20:00.000-0300', from: 'New', to: 'Request' }]
  });
  foreign.fields.issuelinks = [{ inwardIssue: { fields: { issuetype: { name: 'Operations' } } } }];
  const report = jira.subsReport(subsKept.concat(foreign), { timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] });
  assert.equal(report.subs.find(sub => sub.code === 'SECH').tickets, 4);
}

function testWindowsAndMoves() {
  const inside = jira.zonedParts('2026-11-10T21:30:00.000Z');
  assert.equal(inside.date, '2026-11-10');
  assert.equal(inside.minutes, 18 * 60 + 30);
  assert.equal(jira.instantInWindows('2026-11-10T22:00:00.000Z', [{ date: '2026-11-10', start: 18 * 60, end: 19 * 60 }]), false);
  assert.equal(jira.statusMoveKind('Request', 'To Do'), 'todo');
  assert.equal(jira.statusMoveKind('Request', 'To-Do'), 'todo');
  assert.equal(jira.statusMoveKind('Request', 'Clarificação'), 'clarification');
  assert.equal(jira.statusMoveKind('To Do', 'Request'), '');
  assert.equal(jira.statusMoveKind('Request [ 16705 ]', 'To do [ 10000 ]'), 'todo');
  assert.equal(jira.statusMoveKind('Original: Request [ 16705 ]\tNew: To do [ 10000 ]', ''), 'todo');
  assert.equal(jira.statusMoveKind('Original: Request [ 16705 ] New: Clarification [ 10001 ]', ''), 'clarification');

  const rows = jira.buildRows([
    issue('LC-1', { from: 'Request', to: 'To Do', at: '2026-11-10T18:15:00.000-0300', updated: '2026-11-10T18:15:00.000-0300', summary: 'Um' }),
    issue('LC-2', { from: 'Request', to: 'Clarification', at: '2026-11-10T18:40:00.000-0300', updated: '2026-11-10T18:40:00.000-0300', summary: 'Dois' }),
    issue('LC-3', { from: 'Request', to: 'Done', at: '2026-11-10T18:20:00.000-0300', updated: '2026-11-10T18:20:00.000-0300', summary: 'Três' }),
    issue('LC-4', { from: 'Request', to: 'To Do', at: '2026-11-10T22:10:00.000-0300', updated: '2026-11-10T22:10:00.000-0300', summary: 'Fora' }),
    issue('LC-5', { from: 'Request [ 16705 ]', to: 'To do [ 10000 ]', at: '2026-11-10T18:12:00.000-0300', updated: '2026-11-10T18:12:00.000-0300', author: 'Bruno', summary: 'De outro' }),
    issue('LC-6', { from: 'Original: Request [ 16705 ]\tNew: Clarification [ 10001 ]', to: '', at: '2026-11-10T18:30:00.000-0300', updated: '2026-11-10T18:30:00.000-0300', author: 'Ada Silva', summary: 'Texto cru' })
  ], FILTERS);
  assert.equal(rows.dropped, 3);
  assert.deepEqual(rows.rows.map(row => row.key), ['LC-1', 'LC-2', 'LC-6']);
  assert.deepEqual(jira.filterByTransition(rows.rows, 'todo').map(row => row.key), ['LC-1']);
  assert.deepEqual(jira.filterByTransition(rows.rows, 'clarification').map(row => row.key), ['LC-2', 'LC-6']);
  assert.equal(jira.filterByTransition(rows.rows, 'all').length, 3);
  const listed = jira.countMoves(rows.rows);
  assert.equal(listed.all, listed.todo + listed.clarification);
  assert.equal(listed.todo, 1);
  assert.equal(listed.clarification, 2);
  assert.match(rows.rows[0].moveText, /Request → To Do/);
  assert.match(rows.rows[0].moveText, /18:15/);
  assert.equal(rows.rows[0].moveText.includes('Ada'), false);
  assert.equal(rows.rows[0].payload.statusChanges[0].from, 'Request');
  const bracket = jira.buildRows([
    issue('LC-7', { from: 'Request [ 16705 ]', to: 'To do [ 10000 ]', at: '2026-11-10T18:18:00.000-0300', updated: '2026-11-10T18:18:00.000-0300', summary: 'Colchete' })
  ], FILTERS);
  assert.deepEqual(jira.filterByTransition(bracket.rows, 'todo').map(row => row.key), ['LC-7']);
  assert.equal(jira.filterByTransition(bracket.rows, 'clarification').length, 0);
  assert.match(bracket.rows[0].moveText, /Request → To do/);
  assert.equal(bracket.rows[0].moveText.includes('16705'), false);
  assert.equal(bracket.rows[0].payload.statusChanges[0].to, 'To do');

  const named = jira.buildRows([
    issue('LC-8', { from: 'Request [ 16705 ]', to: 'To do [ 10000 ]', at: '2026-11-10T18:10:00.000+0000', updated: '2026-11-10T18:10:00.000+0000', author: 'Adelino Souza', summary: 'Fuso' }),
    issue('LC-9', { from: 'Request', to: 'To Do', at: '2026-11-10T18:12:00.000-0300', updated: '2026-11-10T18:12:00.000-0300', author: 'Ade', summary: 'Curto' }),
    issue('LC-10', { from: 'Request', to: 'To Do', at: '2026-11-10T18:14:00.000-0300', updated: '2026-11-10T18:14:00.000-0300', author: null, summary: 'Sem autor' }),
    issue('LC-11', { field: 'summary', from: 'A', to: 'B', at: '2026-11-10T18:16:00.000-0300', updated: '2026-11-10T18:16:00.000-0300', summary: 'Não é status' })
  ], { user: 'Ade', timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] });
  assert.deepEqual(named.rows.map(row => row.key), ['LC-8', 'LC-9']);
  assert.equal(named.rows[0].kinds.includes('todo'), true);
  assert.equal(named.rows[0].moveText.includes('16705'), false);
  assert.equal(named.rows[0].moveText.includes('Adelino'), false);
  assert.match(named.rows[0].moveText, /Request → To do/);

  const five = Array.from({ length: 5 }, (_, index) => issue(`LC-2${index}`, {
    from: 'Original: Request [ 16705 ]\tNew: To do [ 10000 ]',
    to: '',
    at: '2026-11-10T18:20:00.000Z',
    updated: '2026-11-10T18:20:00.000Z',
    author: 'Adelino Souza',
    summary: `Item ${index}`
  }));
  const kept = jira.buildRows(five, { user: 'Ade', timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] });
  assert.equal(kept.dropped, 0);
  assert.equal(kept.rows.length, 5);
  const other = jira.buildRows(five, { user: 'Bruno', timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] });
  assert.equal(other.rows.length, 0);
  assert.equal(other.dropped, 5);

  const mixed = jira.buildRows([
    issue('LC-12', {
      summary: 'Misto',
      updated: '2026-11-10T18:45:00.000-0300',
      histories: [
        {
          created: '2026-11-10T18:15:00.000-0300',
          author: { displayName: 'Adelino Souza' },
          items: [{ field: 'status', fromString: 'Request [ 16705 ]', toString: 'To do [ 10000 ]' }]
        },
        {
          created: '2026-11-10T18:45:00.000-0300',
          author: { displayName: 'Bruno Costa' },
          items: [{ field: 'status', fromString: 'To do', toString: 'Done' }]
        }
      ]
    })
  ], { user: 'Ade', timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] });
  assert.deepEqual(mixed.rows.map(row => row.key), ['LC-12']);
  assert.match(mixed.rows[0].moveText, /Request → To do/);
  assert.match(mixed.rows[0].moveText, /18:15/);
  assert.equal(mixed.rows[0].moveText.includes('18:45'), false);
  assert.equal(mixed.rows[0].moveText.includes('Done'), false);
  assert.equal(mixed.rows[0].moveText.includes('Bruno'), false);
  assert.equal(mixed.rows[0].moveText.includes('Adelino'), false);
  assert.equal(mixed.rows[0].corrected, false);

  const shared = [
    issue('LC-50', {
      summary: 'Dois autores',
      updated: '2026-11-10T18:40:00.000-0300',
      fieldsExtra: { COE_subsidiaries: 'Chile', customfield_25803: { value: 'BOGO' } },
      histories: [
        { created: '2026-11-10T18:10:00.000-0300', author: { displayName: 'Adelino Souza' }, items: [{ field: 'status', fromString: 'Request', toString: 'To do' }] },
        { created: '2026-11-10T18:25:00.000-0300', author: { displayName: 'Bruno Costa' }, items: [{ field: 'status', fromString: 'Request', toString: 'Clarification' }] },
        { created: '2026-11-10T18:40:00.000-0300', author: { displayName: 'Carla Mendes' }, items: [{ field: 'status', fromString: 'Request', toString: 'To do' }] }
      ]
    })
  ];
  const bothUsers = jira.buildRows(shared, { user: 'Ade, Bruno Costa', timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] });
  assert.deepEqual(bothUsers.rows.map(row => row.key), ['LC-50']);
  assert.equal(jira.countMoves(bothUsers.rows).all, 2);
  assert.equal(jira.countMoves(bothUsers.rows).todo, 1);
  assert.equal(jira.countMoves(bothUsers.rows).clarification, 1);
  assert.equal(bothUsers.rows[0].moveText.includes('Carla'), false);
  const once = jira.buildRows(shared, { user: 'Ade, Adelino Souza', timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] });
  assert.equal(jira.countMoves(once.rows).all, 1);
  const pairMetrics = jira.metricsForRows(bothUsers.rows, 'Ade, Bruno Costa', 'all', RANGE_18_19);
  assert.equal(pairMetrics.tickets, 2);
  assert.equal(jira.metricsForRows(bothUsers.rows, 'Bruno Costa', 'all', RANGE_18_19).tickets, 1);
  assert.deepEqual(jira.promotionCounts(bothUsers.rows, 'Chile', 'Ade, Bruno Costa'), [{ label: 'BOGO', value: 2 }]);
  assert.deepEqual(jira.promotionCounts(bothUsers.rows, 'Chile', 'Ade, Adelino Souza'), [{ label: 'BOGO', value: 1 }]);

  const day = '2026-11-10T';
  const corrected = jira.buildRows([
    issue('LC-40', {
      summary: 'Corrigido',
      updated: `${day}18:40:00.000-0300`,
      fieldsExtra: { COE_subsidiaries: 'Chile' },
      histories: [
        { created: `${day}18:40:00.000-0300`, author: { displayName: 'Ada' }, items: [{ field: 'status', fromString: 'Request', toString: 'To do' }] },
        { created: `${day}18:20:00.000-0300`, author: { displayName: 'Bruno Costa' }, items: [{ field: 'status', fromString: 'Clarification', toString: 'Request' }] },
        { created: `${day}18:05:00.000-0300`, author: { displayName: 'Ada' }, items: [{ field: 'status', fromString: 'Request', toString: 'Clarification' }] }
      ]
    }),
    issue('LC-41', {
      summary: 'Sem volta',
      updated: `${day}18:40:00.000-0300`,
      histories: [
        { created: `${day}18:05:00.000-0300`, author: { displayName: 'Ada' }, items: [{ field: 'status', fromString: 'Request', toString: 'Clarification' }] },
        { created: `${day}18:40:00.000-0300`, author: { displayName: 'Ada' }, items: [{ field: 'status', fromString: 'Request', toString: 'To do' }] }
      ]
    }),
    issue('LC-42', {
      summary: 'Volta fora da faixa',
      updated: `${day}18:40:00.000-0300`,
      histories: [
        { created: `${day}18:05:00.000-0300`, author: { displayName: 'Ada' }, items: [{ field: 'status', fromString: 'Request', toString: 'Clarification' }] },
        { created: `${day}17:20:00.000-0300`, author: { displayName: 'Bruno Costa' }, items: [{ field: 'status', fromString: 'Clarification', toString: 'Request' }] },
        { created: `${day}18:40:00.000-0300`, author: { displayName: 'Ada' }, items: [{ field: 'status', fromString: 'Request', toString: 'To do' }] }
      ]
    }),
    issue('LC-43', {
      summary: 'To do de outro',
      updated: `${day}18:40:00.000-0300`,
      histories: [
        { created: `${day}18:05:00.000-0300`, author: { displayName: 'Ada' }, items: [{ field: 'status', fromString: 'Request', toString: 'Clarification' }] },
        { created: `${day}18:20:00.000-0300`, author: { displayName: 'Bruno Costa' }, items: [{ field: 'status', fromString: 'Clarification', toString: 'Request' }] },
        { created: `${day}18:40:00.000-0300`, author: { displayName: 'Bruno Costa' }, items: [{ field: 'status', fromString: 'Request', toString: 'To do' }] }
      ]
    })
  ], { user: 'Ada', timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] });
  const fixed = corrected.rows.find(row => row.key === 'LC-40');
  assert.equal(fixed.corrected, true);
  assert.equal(fixed.subsidiary, 'Chile');
  assert.equal(fixed.moveText.includes('Clarification → Request'), false);
  assert.equal(corrected.rows.find(row => row.key === 'LC-41').corrected, false);
  assert.equal(corrected.rows.find(row => row.key === 'LC-42').corrected, false);
  assert.equal(corrected.rows.find(row => row.key === 'LC-43').corrected, false);
  assert.equal(jira.countMoves([fixed]).todo, 1);
  assert.equal(jira.countMoves([fixed]).clarification, 1);
  const mixedMetrics = jira.metricsForRows(mixed.rows, 'Ade', 'all', RANGE_18_19);
  assert.equal(mixedMetrics.tickets, 1);
  assert.deepEqual(mixedMetrics.hours, [1]);
  assert.deepEqual(mixedMetrics.bands.map(band => band.label), ['18h–19h']);
  const foreign = jira.metricsForRows([{
    key: 'LC-12',
    payload: {
      statusChanges: [
        { from: 'Request', to: 'To do', at: '2026-11-10T18:15:00.000-0300', author: 'Adelino Souza' },
        { from: 'To do', to: 'Done', at: '2026-11-10T18:45:00.000-0300', author: 'Bruno Costa' }
      ]
    }
  }], 'Ade', 'all', RANGE_18_22);
  assert.equal(foreign.tickets, 1);
  assert.equal(foreign.hours[0], 1);

  const twice = {
    key: 'LC-30',
    payload: {
      statusChanges: [
        { from: 'Request', to: 'To do', at: '2026-11-10T18:15:00.000-0300' },
        { from: 'Request', to: 'To do', at: '2026-11-10T18:40:00.000-0300' }
      ]
    }
  };
  const metrics = jira.metricsForRows([
    twice,
    { key: 'LC-31', payload: { statusChanges: [{ from: 'Request', to: 'To do', at: '2026-11-10T21:05:00.000-0300' }] } },
    { key: 'LC-32', payload: { statusChanges: [{ from: 'Request', to: 'To do', at: '2026-11-11T18:10:00.000-0300' }] } },
    { key: 'LC-33', payload: { statusChanges: [{ from: 'Request', to: 'To do', at: '2026-11-10T22:00:00.000-0300' }] } },
    { key: 'LC-34', payload: { statusChanges: [{ from: 'Request', to: 'To do', at: '2026-11-10T15:20:00.000-0300' }] } }
  ], '', 'all', RANGE_18_22);
  assert.deepEqual(metrics.weekdays, [0, 3, 1, 0, 0, 0, 0]);
  assert.deepEqual(metrics.hours, [3, 0, 0, 1]);
  assert.equal(metrics.tickets, 4);
  assert.equal(metrics.weekdays.reduce((sum, count) => sum + count, 0), metrics.hours.reduce((sum, count) => sum + count, 0));

  const both = jira.buildRows([
    issue('LC-40', {
      summary: 'Dois tipos',
      updated: '2026-11-10T18:40:00.000-0300',
      histories: [
        {
          created: '2026-11-10T18:10:00.000-0300',
          author: { displayName: 'Adelino Souza' },
          items: [{ field: 'status', fromString: 'Request', toString: 'To do' }]
        },
        {
          created: '2026-11-10T18:40:00.000-0300',
          author: { displayName: 'Adelino Souza' },
          items: [{ field: 'status', fromString: 'Request', toString: 'Clarification' }]
        },
        {
          created: '2026-11-10T18:50:00.000-0300',
          author: { displayName: 'Bruno Souza', emailAddress: 'ade.costa@example.com' },
          items: [{ field: 'status', fromString: 'Request', toString: 'Done' }]
        }
      ]
    }),
    issue('LC-41', { from: 'Request', to: 'Done', at: '2026-11-10T18:20:00.000-0300', author: 'Adelino Souza', summary: 'Outro destino' })
  ], { user: 'Adelino Souza', timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] });
  assert.deepEqual(both.rows.map(row => row.key), ['LC-40']);
  assert.equal(both.rows[0].moveText.includes('Done'), false);
  assert.equal(both.rows[0].moveText.includes('Bruno'), false);
  const moveCounts = jira.countMoves(both.rows);
  assert.equal(moveCounts.all, 2);
  assert.equal(moveCounts.todo, 1);
  assert.equal(moveCounts.clarification, 1);
  assert.equal(moveCounts.todo + moveCounts.clarification, moveCounts.all);
  const todoOnly = jira.metricsForRows(both.rows, 'Adelino Souza', 'todo', RANGE_18_19);
  const clarOnly = jira.metricsForRows(both.rows, 'Adelino Souza', 'clarification', RANGE_18_19);
  const bothMetrics = jira.metricsForRows(both.rows, 'Adelino Souza', 'all', RANGE_18_19);
  assert.equal(todoOnly.tickets, moveCounts.todo);
  assert.equal(clarOnly.tickets, moveCounts.clarification);
  assert.equal(bothMetrics.tickets, moveCounts.all);
  assert.equal(todoOnly.weekdays.reduce((sum, count) => sum + count, 0), todoOnly.hours.reduce((sum, count) => sum + count, 0));

  const utc = jira.buildRows([
    issue('LC-50', {
      from: 'Request',
      to: 'To do',
      at: '2026-11-10T18:10:00.000+0000',
      updated: '2026-11-10T18:10:00.000+0000',
      author: { displayName: 'A. Souza', name: 'adelino.souza', key: 'adelino.souza' },
      summary: 'UTC'
    })
  ], { user: 'Ade', timeFrom: '18:00', timeTo: '22:00', days: ['2026-11-10'] });
  assert.equal(utc.rows.length, 1);
  const utcMetrics = jira.metricsForRows(utc.rows, 'Ade', 'todo', RANGE_18_22);
  assert.equal(utcMetrics.tickets, 1);
  assert.equal(utcMetrics.hours[0], 1);
  assert.equal(utcMetrics.tickets, jira.countMoves(utc.rows).todo);
  assert.equal(utcMetrics.weekdays.reduce((sum, count) => sum + count, 0), utcMetrics.hours.reduce((sum, count) => sum + count, 0));

  const split = jira.metricsForRows([{
    key: 'LC-40',
    payload: {
      statusChanges: [
        { from: 'Request', to: 'To do', at: '2026-11-10T18:10:00.000-0300', author: 'Adelino Souza', kind: 'todo' },
        { from: 'Request', to: 'Clarification', at: '2026-11-10T21:10:00.000-0300', author: 'Adelino Souza', kind: 'clarification' },
        { from: 'Request', to: 'Done', at: '2026-11-10T22:00:00.000-0300', author: 'Adelino Souza', kind: '' }
      ]
    }
  }], 'Adelino Souza', 'all', RANGE_18_22);
  assert.deepEqual(split.hours, [1, 0, 0, 1]);
  assert.equal(split.weekdays.reduce((sum, count) => sum + count, 0), 2);
  assert.equal(split.hours.reduce((sum, count) => sum + count, 0), 2);

  const late = jira.metricsForRows([{
    payload: {
      statusChanges: [
        { from: 'Request', to: 'To do', at: '2026-11-10T22:10:00.000-0300', kind: 'todo', subsidiary: 'Brasil' },
        { from: 'Request', to: 'Clarification', at: '2026-11-10T21:10:00.000-0300', kind: 'clarification', subsidiary: 'Chile' }
      ]
    }
  }], '', 'all', { timeFrom: '21:00', timeTo: '23:00' });
  assert.deepEqual(late.bands.map(band => band.label), ['21h–22h', '22h–23h']);
  assert.deepEqual(late.hours, [1, 1]);
  assert.equal(late.tickets, 2);
  assert.equal(late.subsidiaries.find(rec => rec.name === 'Brasil').bands[1], 1);
  assert.equal(late.weekdays.reduce((sum, count) => sum + count, 0), late.hours.reduce((sum, count) => sum + count, 0));
  assert.deepEqual(jira.hourBands('18:30', '20:15').map(band => band.label), ['18h30–19h', '19h–20h', '20h–20h15']);
  assert.equal(jira.subsidiaryFieldId([
    { id: 'customfield_10001', name: 'Other' },
    { id: 'customfield_10234', name: 'COE_subsidiaries' }
  ]), 'customfield_10234');
  assert.equal(jira.PROMOTION_FIELD_ID, 'customfield_25803');
  assert.equal(jira.promotionValue({ value: 'BOGO', child: { value: 'Creation' } }), 'BOGO');
  assert.equal(jira.promotionValue({ value: '', child: { value: 'Creation' } }), '');
  assert.equal(jira.promotionValue({ value: 'Add On - Modify Dates (Start/End)', child: { value: 'ignored' } }), 'Add On - Modify Dates (Start/End)');
  assert.equal(jira.promotionValue({ value: null, label: 'Rewards Boost - Extra', child: { value: 'Publish' } }), '');
  assert.equal(jira.promotionValue('SC+ - Promotion'), 'SC+ - Promotion');
  assert.equal(jira.promotionValue(null), '');
  const secret = 'local-test-token';
  const hidden = jira.stripSecrets({ value: `BOGO ${secret}`, child: { value: 'Bearer abc.def.ghi' } }, secret);
  assert.equal(JSON.stringify(hidden).includes(secret), false);
  assert.equal(hidden.value, 'BOGO …');
  assert.equal(hidden.child.value, 'Bearer …');

  const owned = issue('LC-70', {
    from: 'Request',
    to: 'To do',
    at: '2026-11-10T18:20:00.000-0300',
    updated: '2026-11-10T18:20:00.000-0300',
    summary: 'Brasil'
  });
  owned.fields.customfield_10234 = { value: 'Brasil' };
  owned.fields.customfield_25803 = { value: 'Rewards Boost', child: { value: 'Publish' } };
  const withSub = jira.buildRows([owned], {
    ...FILTERS,
    subsidiaryField: 'customfield_10234'
  });
  assert.equal(withSub.rows[0].subsidiary, 'Brasil');
  assert.equal(withSub.rows[0].payload.statusChanges[0].subsidiary, 'Brasil');
  assert.equal(withSub.rows[0].promotion, 'Rewards Boost');
  assert.equal(withSub.rows[0].payload.statusChanges[0].promotion, 'Rewards Boost');
  owned.fields.issuetype = { name: 'Customer Success' };
  owned.fields.issuelinks = [{ outwardIssue: { fields: { issuetype: { name: 'Epic' } } } }];
  const keptParent = jira.buildRows([owned], { ...FILTERS, subsidiaryField: 'customfield_10234' });
  assert.equal(keptParent.rows[0].promotion, 'Rewards Boost');
  assert.equal(keptParent.rows[0].issueType, 'Customer Success');
  const emptyType = issue('LC-71', {
    from: 'Request',
    to: 'To do',
    at: '2026-11-10T18:20:00.000-0300',
    updated: '2026-11-10T18:20:00.000-0300',
    summary: 'Sem valor'
  });
  emptyType.fields.customfield_25803 = { value: '', child: { value: 'Creation' } };
  emptyType.fields.issuetype = { name: 'Operations' };
  emptyType.fields.issuelinks = [{ inwardIssue: { fields: { issuetype: { name: 'Epic' } } } }];
  const fellBack = jira.buildRows([emptyType], FILTERS);
  assert.equal(fellBack.rows[0].promotion, 'Operations');
  assert.equal(fellBack.rows[0].issueType, 'Operations');
  assert.equal(fellBack.rows[0].payload.statusChanges[0].issueType, 'Operations');
  assert.equal(JSON.stringify(fellBack).includes('Epic'), false);
  const missingType = issue('LC-72', {
    from: 'Request',
    to: 'Clarification',
    at: '2026-11-10T18:25:00.000-0300',
    updated: '2026-11-10T18:25:00.000-0300',
    summary: 'Sem campo'
  });
  delete missingType.fields.issuetype;
  missingType.fields.issuelinks = [{ type: { name: 'Blocks' }, outwardIssue: { fields: { issuetype: { name: 'Story' } } } }];
  const noType = jira.buildRows([missingType], FILTERS);
  assert.equal(noType.rows.length, 0);
  assert.equal(withSub.rows[0].configurationType.value, 'Rewards Boost');
  assert.equal(withSub.rows[0].configurationType.child.value, 'Publish');
  assert.equal(withSub.rows[0].payload.fields.configurationType.value, 'Rewards Boost');
  assert.equal(withSub.rows[0].payload.fields.configurationType.child.value, 'Publish');
  const subMetrics = jira.metricsForRows(withSub.rows, 'Ada', 'all', RANGE_18_19);
  assert.equal(subMetrics.subsidiaries[0].name, 'Brasil');
  assert.equal(subMetrics.subsidiaries[0].days[1], 1);
  assert.equal(subMetrics.subsidiaries[0].bands[0], 1);

  const typed = [{
    subsidiary: 'Chile',
    payload: {
      statusChanges: [
        { from: 'Request', to: 'To do', kind: 'todo', subsidiary: 'Chile', promotion: 'BOGO', author: 'Ada' },
        { from: 'Request', to: 'Clarification', kind: 'clarification', subsidiary: 'Chile', promotion: 'BOGO', author: 'Ada' },
        { from: 'Request', to: 'To do', kind: 'todo', subsidiary: 'Chile', promotion: '', author: 'Ada' },
        { from: 'Request', to: 'Done', kind: '', subsidiary: 'Chile', promotion: 'Gift', author: 'Ada' }
      ]
    }
  }, {
    subsidiary: 'Mexico',
    payload: {
      statusChanges: [
        { from: 'Request', to: 'To do', kind: 'todo', subsidiary: 'Mexico', promotion: 'Payment Method', author: 'Ada' },
        { from: 'Request', to: 'To do', kind: 'todo', subsidiary: 'Mexico', promotion: 'Payment Method', author: 'Bruno' }
      ]
    }
  }, {
    subsidiary: 'Chile, Peru',
    payload: {
      statusChanges: [
        { from: 'Request', to: 'To do', kind: 'todo', subsidiary: 'Chile, Peru', promotion: 'Add On - Creation', author: 'Ada' }
      ]
    }
  }];
  assert.deepEqual(jira.promotionCounts(typed, '', 'Ada'), [
    { label: 'BOGO', value: 2 },
    { label: '(vazio)', value: 1 },
    { label: 'Add On - Creation', value: 1 },
    { label: 'Payment Method', value: 1 }
  ]);
  assert.deepEqual(jira.promotionCounts(typed, 'Chile', 'Ada'), [
    { label: 'BOGO', value: 2 },
    { label: '(vazio)', value: 1 },
    { label: 'Add On - Creation', value: 1 }
  ]);
  assert.deepEqual(jira.promotionCounts(typed, 'Peru', 'Ada'), [{ label: 'Add On - Creation', value: 1 }]);
  assert.deepEqual(jira.promotionCounts(typed, 'Mexico', 'Ada'), [{ label: 'Payment Method', value: 1 }]);
  assert.deepEqual(jira.promotionCounts(typed, 'Colombia', 'Ada'), []);
  const fromField = [{
    subsidiary: 'Chile',
    configurationType: { value: 'Add On - Modify Dates (Start/End)', child: { value: 'Creation' } },
    payload: {
      statusChanges: [{
        kind: 'todo',
        subsidiary: 'Chile',
        author: 'Ada',
        promotion: 'Add On',
        configurationType: { value: 'Add On - Modify Dates (Start/End)', child: { value: 'Creation' } }
      }]
    }
  }, {
    subsidiary: 'Mexico',
    configurationType: null,
    payload: {
      statusChanges: [{ kind: 'todo', subsidiary: 'Mexico', author: 'Ada', promotion: 'ignored', configurationType: null }]
    }
  }, {
    subsidiary: 'Peru',
    configurationType: { value: '', child: { value: 'Creation' } },
    payload: {
      statusChanges: [{
        kind: 'todo',
        subsidiary: 'Peru',
        author: 'Ada',
        configurationType: { value: '', child: { value: 'Creation' } }
      }]
    }
  }];
  assert.deepEqual(jira.promotionCounts(fromField, '', 'Ada'), [
    { label: '(vazio)', value: 2 },
    { label: 'Add On - Modify Dates (Start/End)', value: 1 }
  ]);
  const withIssueType = [{
    subsidiary: 'Chile',
    issueType: 'Service Request',
    configurationType: { value: 'BOGO', child: { value: 'Creation' } },
    payload: {
      statusChanges: [{
        kind: 'todo',
        subsidiary: 'Chile',
        author: 'Ada',
        issueType: 'Service Request',
        configurationType: { value: 'BOGO', child: { value: 'Creation' } }
      }]
    }
  }, {
    subsidiary: 'Mexico',
    issueType: 'Task',
    configurationType: { value: '', child: { value: 'Creation' } },
    payload: {
      statusChanges: [{
        kind: 'clarification',
        subsidiary: 'Mexico',
        author: 'Ada',
        promotion: 'ignored',
        issueType: 'Task',
        configurationType: { value: '', child: { value: 'Creation' } }
      }]
    }
  }, {
    subsidiary: 'Peru',
    issueType: 'Story',
    configurationType: null,
    payload: {
      statusChanges: [{
        kind: 'todo',
        subsidiary: 'Peru',
        author: 'Ada',
        issueType: 'Story',
        configurationType: null
      }]
    }
  }];
  assert.deepEqual(jira.promotionCounts(withIssueType, '', 'Ada'), [
    { label: 'BOGO', value: 1 },
    { label: 'Story', value: 1 },
    { label: 'Task', value: 1 }
  ]);

  const later = jira.metricsForRows([{
    key: 'LC-80',
    payload: {
      statusChanges: [
        { from: 'Request', to: 'Clarification', at: '2026-11-10T18:10:00.000-0300', kind: 'clarification', subsidiary: 'Brasil' },
        { from: 'Request', to: 'To do', at: '2026-11-10T19:40:00.000-0300', kind: 'todo', subsidiary: 'Brasil' }
      ]
    }
  }], '', 'all', { timeFrom: '18:00', timeTo: '20:00' });
  assert.deepEqual(later.hours, [1, 1]);
  assert.equal(later.tickets, 2);
  assert.equal(later.subsidiaries[0].bands[0], 1);
  assert.equal(later.subsidiaries[0].bands[1], 1);
  assert.equal(later.weekdays.reduce((sum, count) => sum + count, 0), later.hours.reduce((sum, count) => sum + count, 0));
  const tied = jira.metricLeaders(later);
  assert.equal(tied.nightSubsidiary, 'Brasil');
  assert.equal(tied.busiestBand, '18h–19h, 19h–20h');

  const evening = jira.metricsForRows([{
    key: 'LC-81',
    payload: {
      statusChanges: [
        { from: 'Request', to: 'To do', at: '2026-11-10T17:10:00.000-0300', kind: 'todo', subsidiary: 'Chile' },
        { from: 'Request', to: 'Clarification', at: '2026-11-10T17:40:00.000-0300', kind: 'clarification', subsidiary: 'Chile' },
        { from: 'Request', to: 'To do', at: '2026-11-10T18:20:00.000-0300', kind: 'todo', subsidiary: 'Brasil' }
      ]
    }
  }], '', 'all', { timeFrom: '17:00', timeTo: '19:00' });
  const leaders = jira.metricLeaders(evening);
  assert.equal(evening.tickets, 3);
  assert.equal(leaders.nightSubsidiary, 'Brasil');
  assert.equal(leaders.busiestBand, '17h–18h');
  assert.equal(jira.metricLeaders({ bands: [], hours: [], subsidiaries: [] }).nightSubsidiary, 'Nenhum');
  assert.equal(jira.metricLeaders({ bands: [], hours: [], subsidiaries: [] }).busiestBand, 'Nenhum');
}

async function testPaging() {
  const pages = [
    { startAt: 0, issues: Array.from({ length: 50 }, (_, i) => ({ key: `LC-${i}`, fields: {} })) },
    { startAt: 50, issues: Array.from({ length: 50 }, (_, i) => ({ key: `LC-${i + 50}`, fields: {} })) },
    { startAt: 100, issues: Array.from({ length: 20 }, (_, i) => ({ key: `LC-${i + 100}`, fields: {} })) }
  ];
  const calls = [];
  const collected = await jira.collectIssues(body => {
    calls.push(body);
    const page = pages.find(item => item.startAt === body.startAt);
    return { total: 120, issues: page.issues };
  }, 'project = LC');
  assert.equal(collected.issues.length, 120);
  assert.equal(collected.total, 120);
  assert.equal(collected.truncated, false);
  assert.deepEqual(calls.map(call => call.startAt), [0, 50, 100]);
  assert.ok(calls.every(call => call.maxResults === 50 && call.expand === undefined));
  assert.deepEqual(calls[0].fields, jira.JIRA_FIELDS);

  const once = [];
  const stopped = await jira.collectIssues(body => {
    once.push(body.startAt);
    return { total: 50, issues: Array.from({ length: 50 }, (_, i) => ({ key: `A-${i}`, fields: {} })) };
  }, 'x');
  assert.deepEqual(once, [0]);
  assert.equal(stopped.issues.length, 50);

  let tries = 0;
  const plain = await jira.collectIssues(body => {
    tries += 1;
    assert.equal(body.expand, undefined);
    return { total: 1, issues: [{ key: 'LC-9', fields: {} }] };
  }, 'x');
  assert.equal(tries, 1);
  assert.equal(plain.changelog, false);
  assert.equal(plain.issues[0].key, 'LC-9');

  let loops = 0;
  const dupes = await jira.collectIssues(() => {
    loops += 1;
    if (loops > 5) throw new Error('paginação repetiu a mesma página');
    return { total: 200, issues: Array.from({ length: 50 }, () => ({ key: 'LC-1', fields: {} })) };
  }, 'x');
  assert.equal(dupes.issues.length, 1);
  assert.equal(loops, 2);
}

function requestOnce(port, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: urlPath, method, headers: body ? { 'Content-Type': 'application/json' } : {} }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8'), type: res.headers['content-type'] || '' }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function listen(handler) {
  return new Promise(resolve => {
    const app = http.createServer(handler);
    app.listen(0, '127.0.0.1', () => resolve({ app, port: app.address().port }));
  });
}

async function testHttp() {
  const saved = {
    JIRA_URL: process.env.JIRA_URL,
    BEARER_TOKEN: process.env.BEARER_TOKEN
  };
  const calls = [];
  const token = 'local-test-token';
  process.env.JIRA_URL = 'http://jira.example/jira';
  delete process.env.JIRA_USER;
  delete process.env.JIRA_API_TOKEN;
  process.env.BEARER_TOKEN = token;
  const sample = issue('LC-7', {
    from: 'Request',
    to: 'To Do',
    at: '2026-11-10T18:05:00.000-0300',
    updated: '2026-11-10T18:05:00.000-0300',
    summary: 'Portal'
  });
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), method: options.method, redirect: options.redirect, headers: options.headers, body: options.body });
    const href = String(url);
    if (href.endsWith('/rest/api/2/field')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([
          { id: 'customfield_10001', name: 'Other' },
          { id: 'customfield_10234', name: 'COE_subsidiaries' },
          { id: 'customfield_10999', name: 'Configuration types-ES2:' },
          { id: 'issuetype', name: 'Issue Type' }
        ])
      };
    }
    if (href.includes('/changelog')) {
      return { ok: false, status: 404, text: async () => 'HTTP 404 Not Found' };
    }
    if (options.method === 'GET' && /\/rest\/api\/2\/issue\/LC-7\?expand=changelog$/.test(href)) {
      assert.equal(options.headers.Authorization, `Bearer ${token}`);
      assert.equal(options.redirect, 'error');
      assert.equal(options.body, undefined);
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ key: 'LC-7', changelog: { histories: sample.changelog.histories } })
      };
    }
    if (!href.endsWith('/rest/api/2/search') || options.method !== 'POST') {
      throw new Error(`caminho inesperado ${options.method} ${url}`);
    }
    const payload = JSON.parse(options.body);
    assert.equal(payload.maxResults, 50);
    assert.equal(payload.expand, undefined);
    assert.equal(options.body.includes(token), false);
    const bare = { ...sample };
    delete bare.changelog;
    bare.fields = {
      ...bare.fields,
      customfield_10234: { value: 'Brasil' },
      customfield_25803: { value: 'Service Request', child: { value: 'Creation' } }
    };
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ total: 1, issues: [bare] })
    };
  };
  const { app, port } = await listen(server.createHandler({ fetchImpl, metricsPath: EMPTY_METRICS }));
  try {
    const missingDays = await requestOnce(port, 'POST', '/api/jira/search', JSON.stringify({ user: '', timeFrom: '18:00', timeTo: '19:00', days: [] }));
    assert.equal(missingDays.status, 400);
    assert.equal(missingDays.body.includes(token), false);
    const openUser = await requestOnce(port, 'POST', '/api/jira/search', JSON.stringify({ user: '', timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] }));
    assert.equal(openUser.status, 200);
    const openData = JSON.parse(openUser.body);
    assert.equal(openData.jql.includes('status changed BY'), false);
    assert.ok(openData.jql.includes('project = LC'));
    assert.ok(openData.jql.includes('cf[10234] = "Colombia"'));
    assert.ok(openData.jql.includes('cf[10234] = "SAMCOL"'));
    assert.ok(openData.jql.includes('status changed DURING ("2026/11/10 18:00", "2026/11/10 18:59")'));
    calls.length = 0;

    const ok = await requestOnce(port, 'POST', '/api/jira/search', JSON.stringify(FILTERS));
    assert.equal(ok.status, 200);
    const data = JSON.parse(ok.body);
    assert.equal(data.issues[0].key, 'LC-7');
    assert.equal(data.issues[0].summary, 'Portal');
    assert.equal(data.issues[0].status, 'To Do');
    assert.equal(data.issues[0].assignee, 'Ada');
    assert.match(data.issues[0].moveText, /Request → To Do/);
    assert.equal(data.issues[0].url, 'http://jira.example/jira/browse/LC-7');
    assert.equal(ok.body.includes(token), false);
    assert.equal(data.total, 1);
    assert.equal(data.fetched, 1);
    assert.equal(data.matched, 1);
    assert.equal(data.subsidiaryField, 'customfield_10234');
    assert.equal(data.issues[0].subsidiary, 'Brasil');
    assert.equal(calls.length, 3);
    assert.equal(calls[0].method, 'GET');
    assert.equal(String(calls[0].url), 'http://jira.example/jira/rest/api/2/field');
    assert.equal(calls[1].redirect, 'error');
    assert.equal(calls[1].headers.Authorization, `Bearer ${token}`);
    assert.equal(String(calls[1].url), 'http://jira.example/jira/rest/api/2/search');
    assert.ok(JSON.parse(calls[1].body).fields.includes('customfield_10234'));
    assert.ok(JSON.parse(calls[1].body).fields.includes('customfield_25803'));
    assert.ok(JSON.parse(calls[1].body).fields.includes('issuetype'));
    assert.equal(JSON.parse(calls[1].body).fields.includes('customfield_10999'), false);
    assert.equal(data.issues[0].payload.statusChanges[0].promotion, 'Service Request');
    assert.equal(data.issues[0].configurationType.value, 'Service Request');
    assert.equal(data.issues[0].configurationType.child.value, 'Creation');
    assert.equal(data.issues[0].payload.fields.configurationType.value, 'Service Request');
    assert.equal(JSON.stringify(data).includes(token), false);
    assert.equal(calls[2].method, 'GET');
    assert.match(String(calls[2].url), /\/rest\/api\/2\/issue\/LC-7\?expand=changelog$/);
    assert.equal(String(calls[1].url).includes('/changelog'), false);

    const deniedFetch = async () => ({
      ok: false,
      status: 401,
      text: async () => JSON.stringify({ errorMessages: [`bad ${token}`] })
    });
    const deniedApp = await listen(server.createHandler({ fetchImpl: deniedFetch, metricsPath: EMPTY_METRICS }));
    try {
      const denied = await requestOnce(deniedApp.port, 'POST', '/api/jira/search', JSON.stringify(FILTERS));
      assert.equal(denied.status, 401);
      assert.match(denied.body, /recusou o acesso/);
      assert.equal(denied.body.includes(token), false);
    } finally {
      await new Promise(resolve => deniedApp.app.close(resolve));
    }

    delete process.env.BEARER_TOKEN;
    const unconfigured = await requestOnce(port, 'POST', '/api/jira/search', JSON.stringify(FILTERS));
    assert.equal(unconfigured.status, 503);
    assert.match(unconfigured.body, /JIRA_URL/);
    assert.match(unconfigured.body, /BEARER_TOKEN/);
    assert.equal(/JIRA_USER|JIRA_API_TOKEN/.test(unconfigured.body), false);

    const hidden = await requestOnce(port, 'GET', '/.env');
    assert.equal(hidden.status, 404);
    const page = await requestOnce(port, 'GET', '/');
    assert.equal(page.status, 200);
    assert.match(page.type, /text\/html/);
    assert.match(page.body, /Relatório semanal/);
    assert.match(page.body, /id="rpDays"/);
    assert.match(page.body, /data-jr-tab="jira"/);
    assert.match(page.body, /data-jr-tab="subs"/);
    assert.match(page.body, /data-jr-tab="browse"/);
    assert.match(page.body, /data-jr-tab="notes"/);
    assert.match(page.body, />Jira triagem</);
    assert.match(page.body, />Jira Subs</);
    const tabBar = page.body.slice(page.body.indexOf('id="jrReportTabs"'), page.body.indexOf('id="jrTabJira"'));
    assert.ok(tabBar.indexOf('>Jira Subs<') < tabBar.indexOf('>Jira<'));
    assert.ok(tabBar.indexOf('>Jira<') < tabBar.indexOf('>Anotações<'));
    assert.ok(tabBar.indexOf('>Anotações<') < tabBar.indexOf('>Horas extras<'));
    const jiraTab = page.body.slice(page.body.indexOf('id="jrTabJira"'), page.body.indexOf('id="jrTabNotes"'));
    const notesTab = page.body.slice(page.body.indexOf('id="jrTabNotes"'), page.body.indexOf('</section>', page.body.indexOf('id="jrTabNotes"')));
    assert.match(jiraTab, /id="jrForm"/);
    assert.match(jiraTab, /id="jrAllDay"/);
    assert.match(jiraTab, /O dia todo/);
    assert.match(jiraTab, /id="jrMetrics"/);
    assert.equal(jiraTab.includes('id="rpDays"'), false);
    assert.equal(jiraTab.includes('id="jrNoteForm"'), false);
    assert.match(notesTab, /id="rpDays"/);
    assert.match(notesTab, /id="jrNoteForm"/);
    assert.equal(notesTab.includes('id="jrForm"'), false);
    const subsTab = page.body.slice(page.body.indexOf('id="jrTabSubs"'), page.body.indexOf('</section>', page.body.indexOf('id="jrTabSubs"')));
    assert.match(subsTab, /id="jsForm"/);
    assert.match(subsTab, /id="jsFrom"/);
    assert.match(subsTab, /id="jsAllDay"/);
    assert.match(subsTab, /O dia todo/);
    assert.match(subsTab, /id="jsDays"/);
    assert.equal(subsTab.includes('id="jsUser"'), false);
    assert.equal(subsTab.includes('Usuário'), false);
    assert.match(subsTab, /id="jsReport"/);
    assert.equal(subsTab.includes('id="jrForm"'), false);
    assert.equal(jiraTab.includes('id="jsForm"'), false);
  assert.match(page.body, /id="jrInspectForm"/);
  assert.match(page.body, /id="jrInspectKey"/);
  assert.match(page.body, /id="jrInspect"/);
  const weeklyForm = page.body.slice(page.body.indexOf('<form id="jrForm"'), page.body.indexOf('</form>', page.body.indexOf('<form id="jrForm"')) + 7);
  assert.equal(weeklyForm.includes('jrInspect'), false);
  assert.match(weeklyForm, /name="jrQuery"/);
  assert.match(weeklyForm, /value="weekly"/);
  assert.match(weeklyForm, /value="clarification"/);
  assert.equal(weeklyForm.includes('id="jrClarification"'), false);
  assert.match(jiraTab, /id="jrClarification"/);
  assert.ok(jiraTab.indexOf('id="jrForm"') < jiraTab.indexOf('id="jrClarification"'));
  assert.equal(jiraTab.includes('id="jrInspectForm"'), false);
  assert.equal(jiraTab.includes('Um ticket'), false);
  const browseTab = page.body.slice(page.body.indexOf('id="jrTabBrowse"'), page.body.indexOf('</section>', page.body.indexOf('id="jrTabBrowse"')));
  assert.match(browseTab, /id="jrInspectForm"/);
  assert.match(browseTab, /Um ticket/);
  assert.match(browseTab, /id="jlSub"/);
  assert.match(browseTab, /id="jlLabel"/);
  assert.match(browseTab, /id="jlDateFrom"/);
  assert.match(browseTab, /Data inicial/);
  assert.match(browseTab, /id="jlDateTo"/);
  assert.match(browseTab, /Data final/);
  assert.match(browseTab, /Pesquisa avançada/);
  assert.equal(browseTab.includes('id="jrUser"'), false);
  assert.equal(browseTab.includes('id="jrFrom"'), false);
  assert.equal(notesTab.includes('id="jrClarification"'), false);
    assert.match(page.body, /Anotações/);
    assert.equal(page.body.includes('id="rpPasteCard"'), false);
    assert.equal(page.body.includes('id="rpReport"'), false);
    assert.equal(page.body.includes('Tickets triados por faixa'), false);
    assert.equal(page.body.includes('COE_subsidiaries por dia'), false);
    assert.match(page.body, /value="Chile"/);
    assert.match(page.body, /value="Peru"/);
    assert.match(page.body, /value="Colombia"/);
    assert.match(page.body, /value="Mexico"/);
    assert.equal(/data-rp-guide|Report v2/.test(page.body), false);
    const wrong = await requestOnce(port, 'PUT', '/api/jira/search', '{}');
    assert.equal(wrong.status, 405);

    const mismatch = Array.from({ length: 5 }, (_, index) => {
      const row = issue(`LC-4${index}`, {
        from: 'Request',
        to: 'To Do',
        at: '2026-11-10T22:10:00.000-0300',
        updated: '2026-11-10T22:10:00.000-0300',
        author: 'Bruno',
        summary: `Fora ${index}`
      });
      const bare = { ...row };
      delete bare.changelog;
      bare.history = row.changelog.histories;
      return bare;
    });
    const mismatchFetch = async (url, options) => {
      const href = String(url);
      if (href.endsWith('/rest/api/2/field')) {
        return { ok: true, status: 200, text: async () => '[]' };
      }
      if (href.includes('/changelog')) {
        return { ok: false, status: 404, text: async () => 'HTTP 404 Not Found' };
      }
      if (options.method === 'GET') {
        const key = href.match(/\/issue\/(LC-4\d)\?expand=changelog$/);
        const found = mismatch.find(row => row.key === (key && key[1]));
        return { ok: true, status: 200, text: async () => JSON.stringify({ changelog: { histories: found.history } }) };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ total: 5, issues: mismatch }) };
    };
    process.env.BEARER_TOKEN = token;
    const mismatchApp = await listen(server.createHandler({ fetchImpl: mismatchFetch, metricsPath: EMPTY_METRICS }));
    try {
      const empty = await requestOnce(mismatchApp.port, 'POST', '/api/jira/search', JSON.stringify(FILTERS));
      assert.equal(empty.status, 200);
      const emptyData = JSON.parse(empty.body);
      assert.equal(emptyData.total, 0);
      assert.equal(emptyData.fetched, 0);
      assert.equal(emptyData.matched, 0);
      assert.equal(emptyData.issues.length, 0);
      assert.equal(/"fetched"\s*:\s*5|foram alterados|devolveu/.test(empty.body), false);
    } finally {
      await new Promise(resolve => mismatchApp.app.close(resolve));
    }

    const badFetch = async () => ({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ message: `The number of change history items requested exceeds the limit ${token}` })
    });
    const badApp = await listen(server.createHandler({ fetchImpl: badFetch, metricsPath: EMPTY_METRICS }));
    try {
      const bad = await requestOnce(badApp.port, 'POST', '/api/jira/search', JSON.stringify(FILTERS));
      assert.equal(bad.status, 400);
      assert.match(bad.body, /change history items/);
      assert.equal(/O Jira respondeu 400/.test(bad.body), false);
      assert.equal(bad.body.includes(token), false);
    } finally {
      await new Promise(resolve => badApp.app.close(resolve));
    }

    const rawFetch = async () => ({
      ok: false,
      status: 400,
      text: async () => 'not-json: error in the JQL query'
    });
    const rawApp = await listen(server.createHandler({ fetchImpl: rawFetch, metricsPath: EMPTY_METRICS }));
    try {
      const raw = await requestOnce(rawApp.port, 'POST', '/api/jira/search', JSON.stringify(FILTERS));
      assert.equal(raw.status, 400);
      assert.match(raw.body, /error in the JQL query/);
    } finally {
      await new Promise(resolve => rawApp.app.close(resolve));
    }
  } finally {
    await new Promise(resolve => app.close(resolve));
    ['JIRA_URL', 'BEARER_TOKEN'].forEach(key => {
      if (saved[key] == null) delete process.env[key];
      else process.env[key] = saved[key];
    });
  }
}

async function testSavedDays() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sds-metrics-'));
  const metricsPath = path.join(dir, 'report-v2-metrics.json');
  const savedEnv = { JIRA_URL: process.env.JIRA_URL, BEARER_TOKEN: process.env.BEARER_TOKEN };
  const token = 'local-test-token';
  process.env.JIRA_URL = 'http://jira.example/jira';
  process.env.BEARER_TOKEN = token;
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ method: options.method, body: options.body || '' });
    return { ok: true, status: 200, text: async () => JSON.stringify({ total: 0, issues: [] }) };
  };
  const counts = {
    all: { weekdays: [0, 5, 0, 0, 0, 0, 0], hours: [5, 0, 0, 0], tickets: 5 },
    todo: { weekdays: [0, 4, 0, 0, 0, 0, 0], hours: [4, 0, 0, 0], tickets: 4 },
    clarification: { weekdays: [0, 1, 0, 0, 0, 0, 0], hours: [1, 0, 0, 0], tickets: 1 }
  };
  const { app, port } = await listen(server.createHandler({ fetchImpl, metricsPath }));
  try {
    const save = await requestOnce(port, 'POST', '/api/jira/metrics', JSON.stringify({
      date: '2026-11-10', user: 'Ada', counts, bearer: token
    }));
    assert.equal(save.status, 200);
    const file = fs.readFileSync(metricsPath, 'utf8');
    assert.equal(file.includes(token), false);
    assert.equal(file.includes('bearer'), false);
    const listed = JSON.parse((await requestOnce(port, 'GET', '/api/jira/metrics')).body);
    assert.equal(listed.days.length, 1);
    assert.equal(listed.days[0].date, '2026-11-10');
    assert.equal(listed.days[0].counts.all.tickets, 5);
    assert.equal(listed.days[0].user, 'Ada');

    const mixed = JSON.parse((await requestOnce(port, 'POST', '/api/jira/search', JSON.stringify({
      user: 'Ada', timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10', '2026-11-11']
    }))).body);
    assert.deepEqual(mixed.queried, ['2026-11-11']);
    assert.equal(mixed.saved[0].date, '2026-11-10');
    const firstPosts = calls.filter(call => call.method === 'POST');
    assert.equal(firstPosts.length, 1);
    assert.equal(JSON.parse(firstPosts[0].body).jql.includes('2026/11/10'), false);
    assert.equal(JSON.parse(firstPosts[0].body).jql.includes('2026/11/11'), true);

    const again = JSON.parse((await requestOnce(port, 'POST', '/api/jira/search', JSON.stringify({
      user: 'ada', timeFrom: '18:00', timeTo: '22:00', days: ['2026-11-10']
    }))).body);
    assert.deepEqual(again.queried, []);
    assert.equal(again.issues.length, 0);
    assert.equal(calls.filter(call => call.method === 'POST').length, 1);

    const other = JSON.parse((await requestOnce(port, 'POST', '/api/jira/search', JSON.stringify({
      user: 'Bruno', timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10']
    }))).body);
    assert.deepEqual(other.queried, ['2026-11-10']);
    const posts = calls.filter(call => call.method === 'POST');
    assert.equal(posts.length, 2);
    assert.equal(JSON.parse(posts[1].body).jql.includes('2026/11/10'), true);

    const bad = await requestOnce(port, 'POST', '/api/jira/metrics', JSON.stringify({ date: 'ontem', user: 'Ada', counts }));
    assert.equal(bad.status, 400);

    const missingDay = await requestOnce(port, 'POST', '/api/jira/notes', JSON.stringify({
      title: 'Plantão', description: 'Fila da noite', subsidiaries: ['Chile']
    }));
    assert.equal(missingDay.status, 400);
    const note = await requestOnce(port, 'POST', '/api/jira/notes', JSON.stringify({
      date: '2026-11-10',
      title: 'Plantão',
      description: 'Fila da noite',
      subsidiaries: ['Mexico', 'Chile'],
      bearer: token
    }));
    assert.equal(note.status, 200);
    assert.equal(note.body.includes(token), false);
    assert.equal(JSON.parse(note.body).note.date, '2026-11-10');
    assert.equal(JSON.parse(note.body).note.priority, false);
    assert.deepEqual(JSON.parse(note.body).note.subsidiaries, ['Chile', 'Mexico']);
    const afterNote = JSON.parse((await requestOnce(port, 'GET', '/api/jira/metrics')).body);
    assert.equal(afterNote.notes.length, 1);
    assert.equal(afterNote.notes[0].title, 'Plantão');
    assert.equal(afterNote.notes[0].date, '2026-11-10');
    assert.equal(afterNote.days.length, 1);
    assert.equal(afterNote.days.some(day => day.date === '2026-11-10'), true);
    const dayAgain = await requestOnce(port, 'POST', '/api/jira/metrics', JSON.stringify({
      date: '2026-11-12', user: 'Ada', counts
    }));
    assert.equal(dayAgain.status, 200);
    const both = JSON.parse((await requestOnce(port, 'GET', '/api/jira/metrics')).body);
    assert.equal(both.days.length, 2);
    assert.equal(both.notes.length, 1);
    assert.equal(both.notes[0].description, 'Fila da noite');
    assert.equal(both.notes[0].date, '2026-11-10');
    assert.equal(both.days.some(day => day.date === '2026-11-10'), true);
    const disk = JSON.parse(fs.readFileSync(metricsPath, 'utf8'));
    assert.equal(disk.notes.length, 1);
    assert.equal(disk.days.length, 2);
    assert.equal(disk.notes[0].title, 'Plantão');
    assert.equal(disk.notes[0].date, '2026-11-10');
    const rejected = await requestOnce(port, 'POST', '/api/jira/notes', JSON.stringify({
      title: 'Segredo', description: token, subsidiaries: ['Peru']
    }));
    assert.equal(rejected.status, 400);
    const unknown = await requestOnce(port, 'POST', '/api/jira/notes', JSON.stringify({
      title: 'Outro', description: 'Brasil não entra', subsidiaries: ['Brasil']
    }));
    assert.equal(unknown.status, 400);
    const stored = fs.readFileSync(metricsPath, 'utf8');
    assert.equal(stored.includes(token), false);
    assert.equal(stored.includes('Brasil'), false);
    assert.equal(JSON.parse(stored).notes.length, 1);

    const priority = await requestOnce(port, 'POST', '/api/jira/notes', JSON.stringify({
      date: '2026-11-11',
      title: 'Prioridade',
      description: 'Colombia pediu prioridade',
      subsidiaries: ['Colombia'],
      priority: true
    }));
    assert.equal(priority.status, 200);
    assert.equal(JSON.parse(priority.body).note.priority, true);
    assert.equal(JSON.parse(priority.body).note.date, '2026-11-11');
    assert.deepEqual(JSON.parse(priority.body).note.subsidiaries, ['Colombia']);
    const withPriority = JSON.parse(fs.readFileSync(metricsPath, 'utf8'));
    assert.equal(withPriority.notes.some(item => item.priority === true && item.date === '2026-11-11'), true);
    assert.equal(withPriority.days.length, 2);
    const plantao = withPriority.notes.find(item => item.title === 'Plantão');
    const edited = await requestOnce(port, 'POST', '/api/jira/notes', JSON.stringify({
      id: plantao.id,
      date: '2026-11-13',
      title: 'Plantão editado',
      description: 'Fila atualizada',
      subsidiaries: ['Peru'],
      priority: true
    }));
    assert.equal(edited.status, 200);
    const editedBody = JSON.parse(edited.body);
    assert.equal(editedBody.note.id, plantao.id);
    assert.equal(editedBody.notes.length, withPriority.notes.length);
    assert.equal(editedBody.notes.filter(item => item.id === plantao.id).length, 1);
    assert.equal(editedBody.note.title, 'Plantão editado');
    assert.equal(editedBody.note.date, '2026-11-13');
    assert.equal(editedBody.note.priority, true);
    assert.deepEqual(editedBody.note.subsidiaries, ['Peru']);
    const missingNote = await requestOnce(port, 'POST', '/api/jira/notes', JSON.stringify({
      id: 'abc12345',
      date: '2026-11-13',
      title: 'Nova',
      description: 'Não cria',
      subsidiaries: ['Chile']
    }));
    assert.equal(missingNote.status, 404);
    const afterMissing = JSON.parse(fs.readFileSync(metricsPath, 'utf8'));
    assert.equal(afterMissing.notes.length, editedBody.notes.length);
    assert.equal(afterMissing.notes.some(item => item.title === 'Nova'), false);

    const hidden = await requestOnce(port, 'GET', '/data/report-v2-metrics.json');
    assert.equal(hidden.status, 404);
  } finally {
    await new Promise(resolve => app.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
    ['JIRA_URL', 'BEARER_TOKEN'].forEach(key => {
      if (savedEnv[key] == null) delete process.env[key];
      else process.env[key] = savedEnv[key];
    });
  }
}

function testSources() {
  const files = ['server.js', 'jira-search.js', 'jira-ui.js', 'index.html'];
  const src = files.map(file => fs.readFileSync(path.join(__dirname, file), 'utf8')).join('\n');
  assert.match(src, /\/rest\/api\/2\/issue\//);
  assert.match(src, /searchParams\.set\('expand', 'changelog'\)/);
  assert.equal(/\/rest\/api\/2\/issue\/[^'"`\s]*\/changelog/.test(src), false);
  const ui = fs.readFileSync(path.join(__dirname, 'jira-ui.js'), 'utf8');
  assert.equal(ui.includes('rpBars'), false);
  assert.equal(ui.includes('rpMatrixChart'), false);
  assert.match(ui, /Todas Subs/);
  const lead = ui.slice(ui.indexOf('function jrLeadSentences'), ui.indexOf('function jrFoldSub'));
  assert.equal(lead.indexOf('Night report') < lead.indexOf('most priority requests'), true);
  assert.equal(lead.slice(0, lead.indexOf('Night report')).includes('most priority requests'), false);
  assert.match(lead, /18:00–22:00/);
  assert.match(ui, /\['Chile', 'Peru', 'Colombia', 'Mexico'\]/);
  assert.equal(ui.includes('Salvar este dia'), false);
  assert.equal(ui.includes('Quantidade de tickets por dia no horário'), false);
  assert.equal(ui.includes('Quantidade de tickets por Subs em cada faixa de horário'), false);
  assert.equal(/<svg class="rp-chart"/.test(ui), false);
  assert.equal(src.includes('foram alterados'), false);
  assert.equal(src.includes('O Jira devolveu'), false);
  assert.equal(/\btransitions\b/.test(src), false);
  assert.equal(/\/rest\/api\/2\/comment/.test(src), false);
  assert.equal(/method:\s*'PUT'/.test(src), false);
  assert.equal(/method:\s*'DELETE'/.test(src), false);
  const example = fs.readFileSync(path.join(__dirname, '.env.example'), 'utf8');
  assert.match(example, /^JIRA_URL=$/m);
  assert.match(example, /^BEARER_TOKEN=$/m);
  assert.equal(/JIRA_USER|JIRA_API_TOKEN|Basic /.test(example + '\n' + src), false);
  const local = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
  assert.equal(local.includes('local-test-token'), false);
  assert.match(local, /^BEARER_TOKEN=$/m);
  assert.equal(/JIRA_USER|JIRA_API_TOKEN/.test(local), false);
}

async function testIssueLookup() {
  const saved = { JIRA_URL: process.env.JIRA_URL, BEARER_TOKEN: process.env.BEARER_TOKEN };
  const token = 'local-test-token';
  process.env.JIRA_URL = 'http://jira.example/jira';
  process.env.BEARER_TOKEN = token;
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), method: options.method, body: options.body || '' });
    const href = String(url);
    if (href.endsWith('/rest/api/2/field')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([
          { id: 'customfield_10888', name: 'Configuration Type:' },
          { id: 'issuetype', name: 'Issue Type' }
        ])
      };
    }
    if (options.method === 'GET' && /\/rest\/api\/2\/issue\/LC-9\?/.test(href)) {
      const parsed = new URL(href);
      assert.equal(parsed.searchParams.get('fields'), '*all');
      assert.equal(parsed.searchParams.get('expand'), 'names');
      assert.equal(options.body, undefined);
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          key: 'LC-9',
          fields: {
            summary: `Portal ${token}`,
            password: 'hidden-secret',
            customfield_10888: { value: 'BOGO', child: { value: 'Creation' } }
          }
        })
      };
    }
    throw new Error(`caminho inesperado ${options.method} ${url}`);
  };
  const { app, port } = await listen(server.createHandler({ fetchImpl, metricsPath: EMPTY_METRICS }));
  try {
    const bad = await requestOnce(port, 'POST', '/api/jira/issue', JSON.stringify({ key: 'not a key' }));
    assert.equal(bad.status, 400);
    assert.equal(calls.length, 0);
    const wrong = await requestOnce(port, 'GET', '/api/jira/issue');
    assert.equal(wrong.status, 405);
    const ok = await requestOnce(port, 'POST', '/api/jira/issue', JSON.stringify({ key: 'LC-9' }));
    assert.equal(ok.status, 200);
    assert.equal(ok.body.includes(token), false);
    assert.equal(ok.body.includes('hidden-secret'), false);
    const data = JSON.parse(ok.body);
    assert.equal(data.issue.key, 'LC-9');
    assert.equal(data.issue.fields.summary, 'Portal …');
    assert.equal(data.issue.fields.password, '…');
    assert.equal(data.issue.fields.customfield_10888.value, 'BOGO');
    assert.equal(data.issue.names.customfield_10888, 'Configuration Type:');
    assert.equal(data.issue.names.issuetype, 'Issue Type');
    assert.equal(calls.some(call => call.method === 'POST'), false);
    assert.equal(calls.some(call => String(call.url).includes('/rest/api/2/search')), false);
  } finally {
    await new Promise(resolve => app.close(resolve));
    ['JIRA_URL', 'BEARER_TOKEN'].forEach(key => {
      if (saved[key] == null) delete process.env[key];
      else process.env[key] = saved[key];
    });
  }
}

async function testDayByDay() {
  const saved = { JIRA_URL: process.env.JIRA_URL, BEARER_TOKEN: process.env.BEARER_TOKEN };
  process.env.JIRA_URL = 'http://jira.example/jira';
  process.env.BEARER_TOKEN = 'local-test-token';
  const calls = [];
  const histories = {
    'LC-1': [
      { created: '2026-11-10T18:15:00.000-0300', author: { displayName: 'Ada' }, items: [{ field: 'status', fromString: 'Request', toString: 'To do' }] },
      { created: '2026-11-11T18:25:00.000-0300', author: { displayName: 'Ada' }, items: [{ field: 'status', fromString: 'Request', toString: 'Clarification' }] }
    ],
    'LC-3': [
      { created: '2026-11-10T18:05:00.000-0300', author: { displayName: 'Ada' }, items: [{ field: 'status', fromString: 'Request', toString: 'Clarification' }] },
      { created: '2026-11-11T18:10:00.000-0300', author: { displayName: 'Bruno Costa' }, items: [{ field: 'status', fromString: 'Clarification', toString: 'Request' }] },
      { created: '2026-11-11T18:20:00.000-0300', author: { displayName: 'Ada' }, items: [{ field: 'status', fromString: 'Request', toString: 'To do' }] }
    ]
  };
  const fetchImpl = async (url, options) => {
    const href = String(url);
    calls.push({ url: href, method: options.method, body: options.body || '', at: Date.now() });
    if (href.endsWith('/rest/api/2/field')) {
      return { ok: true, status: 200, text: async () => JSON.stringify([{ id: 'customfield_10234', name: 'COE_subsidiaries' }]) };
    }
    const changelog = href.match(/\/issue\/(LC-\d+)\?expand=changelog$/);
    if (options.method === 'GET' && changelog) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ key: changelog[1], changelog: { histories: histories[changelog[1]] } }) };
    }
    if (href.endsWith('/rest/api/2/search') && options.method === 'POST') {
      const jql = JSON.parse(options.body).jql;
      const day = jql.includes('2026/11/10') ? '2026-11-10' : '2026-11-11';
      const issues = ['LC-1', 'LC-3'].map(key => ({
        key,
        fields: {
          summary: key,
          status: { name: 'To Do' },
          assignee: { displayName: 'Ada' },
          updated: `${day}T18:30:00.000-0300`,
          customfield_10234: { value: 'Chile' },
          customfield_25803: { value: 'BOGO' },
          issuetype: { name: 'Knox Approval' }
        }
      }));
      return { ok: true, status: 200, text: async () => JSON.stringify({ total: issues.length, issues }) };
    }
    throw new Error(`caminho inesperado ${options.method} ${url}`);
  };
  const { app, port } = await listen(server.createHandler({ fetchImpl, metricsPath: EMPTY_METRICS }));
  try {
    const one = await requestOnce(port, 'POST', '/api/jira/search', JSON.stringify(FILTERS));
    assert.equal(one.status, 200);
    const onePosts = calls.filter(call => call.method === 'POST');
    assert.equal(onePosts.length, 1);
    assert.equal(JSON.parse(onePosts[0].body).jql.includes('2026/11/10'), true);
    assert.equal(JSON.parse(onePosts[0].body).jql.includes('2026/11/11'), false);

    calls.length = 0;
    const started = Date.now();
    const both = await requestOnce(port, 'POST', '/api/jira/search', JSON.stringify({
      user: 'Ada', timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10', '2026-11-11']
    }));
    assert.equal(both.status, 200);
    const data = JSON.parse(both.body);
    const posts = calls.filter(call => call.method === 'POST');
    assert.equal(posts.length, 2);
    assert.equal(JSON.parse(posts[0].body).jql.includes('2026/11/10'), true);
    assert.equal(JSON.parse(posts[0].body).jql.includes('2026/11/11'), false);
    assert.equal(JSON.parse(posts[1].body).jql.includes('2026/11/11'), true);
    assert.equal(JSON.parse(posts[1].body).jql.includes('2026/11/10'), false);
    assert.ok(posts[1].at - posts[0].at >= server.DAY_PAUSE_MS - 50);
    assert.equal(calls.filter(call => call.url.includes('/issue/LC-1')).length, 1);
    assert.equal(calls.filter(call => call.url.includes('/issue/LC-3')).length, 1);
    assert.deepEqual(data.issues.map(row => row.key).sort(), ['LC-1', 'LC-3']);
    const first = data.issues.find(row => row.key === 'LC-1');
    assert.equal(first.payload.statusChanges.filter(change => change.date === '2026-11-10').length, 1);
    assert.equal(first.payload.statusChanges.filter(change => change.date === '2026-11-11').length, 1);
    const fixed = data.issues.find(row => row.key === 'LC-3');
    assert.equal(fixed.corrected, true);
    assert.equal(jira.countMoves(data.issues).all, 4);
    const metrics = jira.metricsForRows(data.issues, 'Ada', 'all', RANGE_18_19);
    assert.equal(metrics.tickets, 4);
    assert.equal(metrics.weekdays[1], 2);
    assert.equal(metrics.weekdays[2], 2);
    assert.deepEqual(jira.promotionCounts(data.issues, 'Chile', 'Ada'), [{ label: 'BOGO', value: 4 }]);
    assert.ok(Date.now() - started >= server.DAY_PAUSE_MS - 50);
  } finally {
    await new Promise(resolve => app.close(resolve));
    ['JIRA_URL', 'BEARER_TOKEN'].forEach(key => {
      if (saved[key] == null) delete process.env[key];
      else process.env[key] = saved[key];
    });
  }
}

function historyItem(at, author, from, to) {
  return {
    created: at,
    author: { displayName: author },
    items: [{ field: 'status', fromString: from, toString: to }]
  };
}

async function testClarificationGroups() {
  const filters = { user: 'Ada', timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] };
  const leftIssue = issue('LC-LEFT', {
    summary: 'Saiu',
    status: 'To Do',
    histories: [
      historyItem('2026-11-10T18:10:00.000-0300', 'Ada', 'Request', 'Clarification'),
      historyItem('2026-11-10T18:40:00.000-0300', 'Bruno', 'Clarification', 'To do')
    ]
  });
  const stillIssue = issue('LC-STILL', {
    summary: 'Parado',
    status: 'Clarification',
    histories: [
      historyItem('2026-11-10T17:30:00.000-0300', 'Ada', 'To do', 'Clarification')
    ]
  });
  const other = issue('LC-OTHER', {
    summary: 'Bruno',
    status: 'Clarification',
    histories: [
      historyItem('2026-11-10T18:20:00.000-0300', 'Bruno Costa', 'Request', 'Clarification')
    ]
  });
  const early = issue('LC-EARLY', {
    summary: 'Antes',
    status: 'Request',
    histories: [
      historyItem('2026-11-10T17:00:00.000-0300', 'Ada', 'Request', 'Clarification'),
      historyItem('2026-11-10T17:20:00.000-0300', 'Ada', 'Clarification', 'Request')
    ]
  });
  const both = issue('LC-BOTH', {
    summary: 'Duas',
    status: 'Clarificação',
    histories: [
      historyItem('2026-11-10T18:05:00.000-0300', 'Ada', 'Request', 'Clarification'),
      historyItem('2026-11-10T18:20:00.000-0300', 'Ada', 'Clarification', 'Request'),
      historyItem('2026-11-10T18:30:00.000-0300', 'Ada', 'Request', 'Clarificação')
    ]
  });
  const secret = issue('LC-SECRET', {
    summary: 'Portal local-test-token',
    status: 'Clarification',
    histories: [
      historyItem('2026-11-10T18:12:00.000-0300', 'Ada', 'Request', 'Clarification')
    ]
  });
  const groups = jira.clarificationGroups(
    [leftIssue, stillIssue, other, early, both, secret],
    { ...filters, token: 'local-test-token' }
  );
  assert.deepEqual(groups.left.map(row => row.key), ['LC-BOTH', 'LC-LEFT']);
  assert.deepEqual(groups.still.map(row => row.key), ['LC-STILL', 'LC-SECRET', 'LC-BOTH']);
  const leftRow = groups.left.find(row => row.key === 'LC-LEFT');
  assert.equal(leftRow.sentLabel, '10/11, 18:10');
  assert.equal(leftRow.leftTo, 'To do');
  assert.equal(leftRow.leftLabel, '10/11, 18:40');
  assert.equal(leftRow.passedLabel, 'Clarification → To do · 10/11, 18:40');
  const stillRow = groups.still.find(row => row.key === 'LC-STILL');
  assert.equal(stillRow.sentLabel, '10/11, 17:30');
  assert.equal(stillRow.leftTo, undefined);
  assert.equal(stillRow.leftLabel, undefined);
  assert.equal(stillRow.passedLabel, undefined);
  const bothLeft = groups.left.find(row => row.key === 'LC-BOTH');
  assert.equal(bothLeft.sentLabel, '10/11, 18:05');
  assert.equal(bothLeft.leftTo, 'Request');
  assert.equal(bothLeft.leftLabel, '10/11, 18:20');
  assert.equal(bothLeft.passedLabel, 'Clarification → Request → Clarificação · 10/11, 18:30');
  assert.equal(groups.still.find(row => row.key === 'LC-BOTH').sentLabel, '10/11, 18:30');
  assert.equal(groups.still.find(row => row.key === 'LC-SECRET').summary, 'Portal …');
  const pathIssue = issue('LC-PATH', {
    summary: 'Caminho',
    status: 'Done',
    histories: [
      historyItem('2026-11-10T17:40:00.000-0300', 'Ada', 'To do', 'Clarification'),
      historyItem('2026-11-10T18:15:00.000-0300', 'Ada', 'Clarification', 'Request'),
      historyItem('2026-11-10T18:35:00.000-0300', 'Ada', 'Request', 'In Progress'),
      historyItem('2026-11-10T19:05:00.000-0300', 'Ada', 'In Progress', 'Done')
    ]
  });
  const pathRow = jira.clarificationGroups([pathIssue], filters).left[0];
  assert.equal(pathRow.sentLabel, '10/11, 17:40');
  assert.equal(pathRow.leftTo, 'Request');
  assert.equal(pathRow.passedLabel, 'Clarification → Request → In Progress · 10/11, 18:35');
  assert.equal(pathRow.passedLabel.includes('Done'), false);
  assert.equal(pathRow.passedLabel.includes('17:40'), false);
  assert.equal(pathRow.passedLabel.includes('18:15'), false);
  const shared = jira.clarificationGroups([stillIssue], { ...filters, user: 'Ada, Ada' });
  assert.equal(shared.still.length, 1);
  const bruno = jira.clarificationGroups([other], { ...filters, user: 'Ada, Bruno Costa' });
  assert.deepEqual(bruno.still.map(row => row.key), ['LC-OTHER']);
}

async function testClarificationSearch() {
  const saved = { JIRA_URL: process.env.JIRA_URL, BEARER_TOKEN: process.env.BEARER_TOKEN };
  const token = 'local-test-token';
  process.env.JIRA_URL = 'http://jira.example/jira';
  process.env.BEARER_TOKEN = token;
  const calls = [];
  const histories = {
    'LC-21': [
      historyItem('2026-11-10T18:10:00.000-0300', 'Ada', 'Request', 'Clarification'),
      historyItem('2026-11-10T18:40:00.000-0300', 'Bruno', 'Clarification', 'Request')
    ],
    'LC-22': [
      historyItem('2026-11-10T17:30:00.000-0300', 'Ada', 'To do', 'Clarification')
    ],
    'LC-23': [
      historyItem('2026-11-10T18:15:00.000-0300', 'Bruno Costa', 'Request', 'Clarification')
    ]
  };
  const statusName = { 'LC-21': 'Request', 'LC-22': 'Clarification', 'LC-23': 'Clarification' };
  const fetchImpl = async (url, options) => {
    const href = String(url);
    calls.push({ url: href, method: options.method, body: options.body || '', at: Date.now() });
    if (href.endsWith('/rest/api/2/field')) throw new Error('catálogo não entra na busca de Clarification');
    const changelog = href.match(/\/issue\/(LC-\d+)(?:\?|$)/);
    if (options.method === 'GET' && changelog) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ changelog: { histories: histories[changelog[1]] || [] } })
      };
    }
    if (href.endsWith('/rest/api/2/search') && options.method === 'POST') {
      const body = JSON.parse(options.body);
      assert.deepEqual(body.fields, ['summary', 'status', 'issuetype']);
      assert.equal(body.jql.includes('status WAS "Clarification" DURING'), true);
      assert.equal(body.jql.includes('status changed BY "Ada" DURING'), false);
      assert.equal(/status changed BY ".+" DURING/.test(body.jql), false);
      const keys = ['LC-21', 'LC-22', 'LC-23'];
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          total: keys.length,
          issues: keys.map(key => ({
            key,
            fields: { summary: `Portal ${token}`, status: { name: statusName[key] }, issuetype: { name: 'Knox Approval' } }
          }))
        })
      };
    }
    throw new Error(`caminho inesperado ${options.method} ${url}`);
  };
  const { app, port } = await listen(server.createHandler({ fetchImpl, metricsPath: EMPTY_METRICS }));
  try {
    const missing = await requestOnce(port, 'GET', '/api/jira/clarification');
    assert.equal(missing.status, 405);
    const bad = await requestOnce(port, 'POST', '/api/jira/clarification', JSON.stringify({ user: 'Ada' }));
    assert.equal(bad.status, 400);
    assert.equal(calls.length, 0);
    const one = await requestOnce(port, 'POST', '/api/jira/clarification', JSON.stringify(FILTERS));
    assert.equal(one.status, 200);
    assert.equal(one.body.includes(token), false);
    const oneData = JSON.parse(one.body);
    assert.equal(oneData.issues, undefined);
    assert.equal(oneData.saved, undefined);
    const onePosts = calls.filter(call => call.method === 'POST');
    assert.equal(onePosts.length, 1);
    assert.equal(JSON.parse(onePosts[0].body).jql.includes('2026/11/10'), true);
    assert.equal(JSON.parse(onePosts[0].body).jql.includes('2026/11/11'), false);
    assert.deepEqual(oneData.left.map(row => row.key), ['LC-21']);
    assert.equal(oneData.left[0].sentLabel, '10/11, 18:10');
    assert.equal(oneData.left[0].leftTo, 'Request');
    assert.equal(oneData.left[0].leftLabel, '10/11, 18:40');
    assert.equal(oneData.left[0].passedLabel, 'Clarification → Request · 10/11, 18:40');
    assert.equal(oneData.left[0].summary, 'Portal …');
    assert.match(oneData.left[0].url, /\/browse\/LC-21$/);
    assert.deepEqual(oneData.still.map(row => row.key), ['LC-22']);
    assert.equal(oneData.still[0].sentLabel, '10/11, 17:30');
    assert.equal(oneData.still[0].leftTo, undefined);
    assert.equal(oneData.still[0].leftLabel, undefined);
    assert.equal(calls.filter(call => call.url.includes('/issue/LC-21')).length, 1);
    assert.equal(calls.some(call => call.url.includes('/rest/api/2/field')), false);

    calls.length = 0;
    const both = await requestOnce(port, 'POST', '/api/jira/clarification', JSON.stringify({
      user: 'Ada', timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10', '2026-11-11']
    }));
    assert.equal(both.status, 200);
    const posts = calls.filter(call => call.method === 'POST');
    assert.equal(posts.length, 2);
    assert.equal(JSON.parse(posts[0].body).jql.includes('2026/11/11'), false);
    assert.equal(JSON.parse(posts[1].body).jql.includes('2026/11/10'), false);
    assert.equal(JSON.parse(posts[1].body).jql.includes('2026/11/11'), true);
    assert.ok(posts[1].at - posts[0].at >= server.DAY_PAUSE_MS - 50);
    assert.equal(calls.filter(call => call.url.includes('/issue/LC-22')).length, 1);
    const data = JSON.parse(both.body);
    assert.deepEqual(data.left.map(row => row.key), ['LC-21']);
    assert.deepEqual(data.still.map(row => row.key), ['LC-22']);
  } finally {
    await new Promise(resolve => app.close(resolve));
    ['JIRA_URL', 'BEARER_TOKEN'].forEach(key => {
      if (saved[key] == null) delete process.env[key];
      else process.env[key] = saved[key];
    });
  }
}

function assertSubsPeriodMatch(sub) {
  const moves = sub.detail.moves;
  const todo = moves.find(row => row.label === 'Request → To do').tickets.length;
  const clarification = moves.find(row => row.label === 'Request → Clarification').tickets.length;
  const days = sub.detail.weekdays;
  const hours = sub.detail.hours;
  assert.equal(sub.requestTodo.count, todo);
  assert.equal(sub.requestClarification.count, clarification);
  assert.equal(days.reduce((sum, day) => sum + day.todo.length, 0), todo);
  assert.equal(days.reduce((sum, day) => sum + day.clarification.length, 0), clarification);
  assert.equal(sub.tickets, days.reduce((sum, day) => sum + day.tickets.length, 0));
  assert.equal(sub.tickets, hours.reduce((sum, band) => sum + band.tickets.length, 0));
}

function subsIssue(key, extra) {
  const fields = {
    summary: key,
    status: { name: extra.status || 'To Do' },
    created: extra.created,
    COE_subsidiaries: extra.subsidiary,
    issuetype: extra.issuetype || { name: 'Knox Approval' }
  };
  if (extra.promotion) fields[jira.PROMOTION_FIELD_ID] = { value: extra.promotion };
  if (extra.redone) fields[jira.REDONE_FIELD_ID] = extra.redone;
  if (extra.labels) fields.labels = extra.labels;
  return {
    key,
    fields,
    changelog: {
      histories: (extra.histories || []).map(item => ({
        created: item.at,
        author: { displayName: 'Ada' },
        items: [{ field: 'status', fromString: item.from, toString: item.to }]
      }))
    }
  };
}

async function testSubsReport() {
  const filters = { user: 'Ada', timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] };
  const jql = jira.buildSubsJql({ ...filters, days: ['2026-11-10', '2026-11-11'] });
  assert.equal(jql.includes('Ada'), false);
  assert.equal(jql.includes('status changed BY'), false);
  assert.equal(jql.includes('DURING'), false);
  assert.ok(jql.includes('(project = LC AND created >= "2026/11/10 18:00" AND created < "2026/11/10 19:00")'));
  assert.ok(jql.includes('(project = LC AND status changed AFTER "2026/11/10 18:00" BEFORE "2026/11/10 19:00")'));
  assert.ok(jql.includes('(project = LC AND created >= "2026/11/11 18:00" AND created < "2026/11/11 19:00")'));
  assert.ok(jql.includes('(project = LC AND status changed AFTER "2026/11/11 18:00" BEFORE "2026/11/11 19:00")'));
  const whole = jira.buildSubsJql({ allDay: true, timeFrom: '19:00', timeTo: '18:00', days: ['2026-11-30', '2026-12-31'] });
  assert.equal(whole.includes('DURING'), false);
  assert.ok(whole.includes('(project = LC AND created >= "2026/11/30 00:00" AND created < "2026/12/01 00:00")'));
  assert.ok(whole.includes('(project = LC AND status changed AFTER "2026/11/30 00:00" BEFORE "2026/12/01 00:00")'));
  assert.ok(whole.includes('(project = LC AND created >= "2026/12/31 00:00" AND created < "2027/01/01 00:00")'));
  assert.equal(whole.includes('19:00'), false);
  jira.assertSubsInput({ allDay: true, days: ['2026-11-10'] });
  assert.deepEqual(jira.SUBS_FIELDS, ['summary', 'status', 'created', 'issuetype']);
  jira.assertSubsInput({ timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] });
  assert.throws(() => jira.assertSubsInput({ timeFrom: '19:00', timeTo: '18:00', days: ['2026-11-10'] }), /depois do inicial/);

  const report = jira.subsReport([
    subsIssue('LC-1', {
      subsidiary: 'Chile',
      created: '2026-11-10T18:10:00.000-0300',
      status: 'To Do',
      histories: [
        { at: '2026-11-10T18:20:00.000-0300', from: 'New', to: 'Request' },
        { at: '2026-11-10T18:40:00.000-0300', from: 'Request', to: 'To do' }
      ]
    }),
    subsIssue('LC-2', {
      subsidiary: 'Chile',
      created: '2026-11-10T17:10:00.000-0300',
      status: 'To Do',
      histories: [
        { at: '2026-11-10T17:50:00.000-0300', from: 'New', to: 'Request' },
        { at: '2026-11-10T18:20:00.000-0300', from: 'Request', to: 'To do' }
      ]
    }),
    subsIssue('LC-8', {
      subsidiary: 'Chile',
      created: '2026-11-10T18:50:00.000-0300',
      status: 'Done'
    }),
    subsIssue('LC-3', {
      subsidiary: 'SEPR',
      created: '2026-11-10T18:00:00.000-0300',
      status: 'New'
    }),
    subsIssue('LC-5', {
      subsidiary: 'SAMCOL',
      created: '2026-11-10T18:05:00.000-0300',
      status: 'To Do'
    }),
    subsIssue('LC-4', {
      subsidiary: 'Mexico',
      created: '2026-11-10T18:50:00.000-0300',
      status: 'Request',
      histories: [
        { at: '2026-11-10T19:10:00.000-0300', from: 'New', to: 'Request' }
      ]
    }),
    subsIssue('LC-6', {
      subsidiary: 'Brasil',
      created: '2026-11-10T18:20:00.000-0300',
      status: 'New'
    }),
    subsIssue('LC-9', {
      subsidiary: 'Chile',
      created: '2026-11-09T12:00:00.000-0300',
      status: 'To Do',
      histories: [
        { at: '2026-11-10T18:30:00.000-0300', from: 'New', to: 'Request' },
        { at: '2026-11-10T18:45:00.000-0300', from: 'Request', to: 'To do' }
      ]
    }),
    subsIssue('LC-10', {
      subsidiary: 'Chile',
      created: '2026-11-11T01:30:00.000Z',
      status: 'To Do',
      histories: [
        { at: '2026-11-10T18:15:00.000-0300', from: 'New', to: 'Request' }
      ]
    }),
    subsIssue('LC-11', {
      subsidiary: 'Chile',
      created: '2026-11-08T18:00:00.000-0300',
      status: 'To Do',
      histories: [
        { at: '2026-11-10T18:35:00.000-0300', from: 'Request', to: 'To do' }
      ]
    }),
    subsIssue('LC-12', {
      subsidiary: 'Peru',
      created: '2026-11-09T18:00:00.000-0300',
      status: 'To Do',
      histories: [
        { at: '2026-11-10T17:40:00.000-0300', from: 'Request', to: 'To do' }
      ]
    })
  ], filters, { asOf: '2026-11-10T19:00:00.000-0300' });
  const byCode = Object.fromEntries(report.subs.map(sub => [sub.code, sub]));
  assert.deepEqual(report.subs.map(sub => sub.code), ['SAMCOL', 'SECH', 'SEM', 'SEPR']);
  assert.equal(byCode.SECH.tickets, 2);
  assert.equal(byCode.SEPR.tickets, 1);
  assert.equal(byCode.SAMCOL.tickets, 1);
  assert.equal(byCode.SEM.tickets, 1);
  assert.equal(byCode.SECH.createdBand, 'das 18 às 19 hrs');
  assert.equal(byCode.SECH.previousTodo, 2);
  assert.equal(byCode.SEPR.previousTodo, 0);
  assert.equal(byCode.SAMCOL.previousTodo, 0);
  assert.equal(byCode.SECH.created.average, '18:30');
  assert.equal(byCode.SECH.created.count, 2);
  assert.equal(byCode.SECH.created.after18, 2);
  assert.equal(byCode.SECH.newStay.average, '10min');
  assert.equal(byCode.SECH.newStay.count, 1);
  assert.equal(byCode.SECH.newStay.after18, 1);
  assert.equal(byCode.SECH.newRequest.average, '18h 18min');
  assert.equal(byCode.SECH.newRequest.count, 2);
  assert.equal(byCode.SECH.newRequest.after18, 2);
  assert.equal(byCode.SECH.requestTodo.average, '25min');
  assert.equal(byCode.SECH.requestTodo.count, 2);
  assert.equal(byCode.SECH.requestTodo.after18, 2);
  assert.equal(byCode.SEPR.created.average, '18:00');
  assert.equal(byCode.SEPR.created.after18, 0);
  assert.equal(byCode.SEPR.created.count, 1);
  assert.equal(byCode.SEPR.newStay.average, '1h');
  assert.equal(byCode.SEPR.newStay.count, 1);
  assert.equal(byCode.SEPR.newStay.after18, 1);
  assert.equal(byCode.SEPR.newRequest.count, 0);
  assert.equal(byCode.SAMCOL.name, 'Colombia');
  assert.equal(byCode.SAMCOL.created.average, '18:05');
  assert.equal(byCode.SAMCOL.created.after18, 1);
  assert.equal(byCode.SEM.created.average, '18:50');
  assert.equal(byCode.SEM.newRequest.count, 0);
  assert.equal(byCode.SEM.newStay.average, '20min');
  assert.equal(byCode.SEM.newStay.after18, 1);
  assert.equal(byCode.SAMCOL.requestTodo.count, 0);

  const tied = jira.subsReport([
    subsIssue('LC-21', { subsidiary: 'Chile', created: '2026-11-10T11:10:00.000-0300', status: 'New' }),
    subsIssue('LC-22', { subsidiary: 'Chile', created: '2026-11-10T11:50:00.000-0300', status: 'New' }),
    subsIssue('LC-23', { subsidiary: 'Chile', created: '2026-11-10T15:05:00.000-0300', status: 'New' }),
    subsIssue('LC-24', { subsidiary: 'Chile', created: '2026-11-10T15:40:00.000-0300', status: 'New' }),
    subsIssue('LC-25', { subsidiary: 'Chile', created: '2026-11-10T12:00:00.000-0300', status: 'New' }),
    subsIssue('LC-26', {
      subsidiary: 'SEPR',
      created: '2026-11-30T22:00:00.000-0300',
      status: 'To Do',
      histories: [
        { at: '2026-12-01T09:10:00.000-0300', from: 'Request', to: 'To do' }
      ]
    })
  ], { allDay: true, days: ['2026-11-10', '2026-12-01'] });
  const tiedChile = tied.subs.find(sub => sub.code === 'SECH');
  const tiedPeru = tied.subs.find(sub => sub.code === 'SEPR');
  assert.equal(tiedChile.createdBand, 'das 11 às 12 hrs, das 15 às 16 hrs');
  assert.equal(tiedChile.tickets, 5);
  assert.equal(tiedPeru.tickets, 0);
  assert.equal(tiedPeru.previousTodo, 1);
  assert.equal(tiedPeru.requestTodo.count, 0);

  const older = jira.subsReport([
    subsIssue('LC-40', {
      subsidiary: 'Chile',
      created: '2026-11-01T09:00:00.000-0300',
      status: 'To Do',
      histories: [
        { at: '2026-11-02T11:00:00.000-0300', from: 'New', to: 'Request' },
        { at: '2026-11-10T18:20:00.000-0300', from: 'Request', to: 'To do' }
      ]
    }),
    subsIssue('LC-41', {
      subsidiary: 'Chile',
      created: '2026-11-10T18:05:00.000-0300',
      status: 'To Do',
      histories: [
        { at: '2026-11-10T18:15:00.000-0300', from: 'New', to: 'Request' },
        { at: '2026-11-10T18:40:00.000-0300', from: 'Request', to: 'To do' }
      ]
    })
  ], filters);
  const olderChile = older.subs.find(sub => sub.code === 'SECH');
  assert.equal(olderChile.previousTodo, 1);
  assert.equal(olderChile.requestTodo.count, 1);
  assert.equal(olderChile.requestClarification.count, 0);
  assert.equal(olderChile.tickets, 1);
  assert.equal(olderChile.detail.weekdays.length, 7);
  assert.equal(olderChile.detail.moves.length, 2);
  report.subs.forEach(assertSubsPeriodMatch);
  tied.subs.forEach(assertSubsPeriodMatch);
  older.subs.forEach(assertSubsPeriodMatch);
}

function testSubsClarificationColumn() {
  const filters = { timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] };
  const report = jira.subsReport([
    subsIssue('LC-1', {
      subsidiary: 'Chile',
      created: '2026-11-10T18:05:00.000-0300',
      status: 'Clarification',
      promotion: 'BOGO',
      histories: [
        { at: '2026-11-10T18:10:00.000-0300', from: 'New', to: 'Request' },
        { at: '2026-11-10T18:30:00.000-0300', from: 'Request', to: 'Clarification' }
      ]
    }),
    subsIssue('LC-2', {
      subsidiary: 'Chile',
      created: '2026-11-10T18:00:00.000-0300',
      histories: [
        { at: '2026-11-10T18:20:00.000-0300', from: 'Request', to: 'To do' }
      ]
    }),
    subsIssue('LC-3', {
      subsidiary: 'Chile',
      created: '2026-11-08T10:00:00.000-0300',
      histories: [
        { at: '2026-11-10T18:40:00.000-0300', from: 'Request', to: 'Clarification' }
      ]
    }),
    subsIssue('LC-4', {
      subsidiary: 'SAMCOL',
      created: '2026-11-10T18:12:00.000-0300',
      promotion: 'BOGO',
      histories: [
        { at: '2026-11-10T18:25:00.000-0300', from: 'Request', to: 'Clarification' }
      ]
    }),
    subsIssue('LC-5', {
      subsidiary: 'Chile',
      created: '2026-11-10T18:12:00.000-0300',
      issuetype: { name: 'Bug' },
      histories: [
        { at: '2026-11-10T18:25:00.000-0300', from: 'Request', to: 'Clarification' }
      ]
    })
  ], filters, { browse: key => `http://jira.example/browse/${key}` });
  const chile = report.subs.find(sub => sub.code === 'SECH');
  const colombia = report.subs.find(sub => sub.code === 'SAMCOL');
  assert.equal(chile.requestClarification.count, 2);
  assert.equal(chile.requestTodo.count, 1);
  assert.equal(chile.previousTodo, 0);
  assert.equal(chile.tickets, 2);
  const clar = chile.detail.moves.find(row => row.label === 'Request → Clarification');
  const todo = chile.detail.moves.find(row => row.label === 'Request → To do');
  assert.deepEqual(clar.tickets.map(item => item.key), ['LC-1', 'LC-3']);
  assert.equal(clar.tickets[0].url, 'http://jira.example/browse/LC-1');
  assert.deepEqual(todo.tickets.map(item => item.key), ['LC-2']);
  const ter = chile.detail.weekdays.find(day => day.label === 'Ter');
  assert.equal(ter.todo.length, 1);
  assert.equal(ter.clarification.length, 2);
  assert.deepEqual(ter.clarification.map(item => item.key), ['LC-1', 'LC-3']);
  assert.deepEqual(ter.tickets.map(item => item.key), ['LC-1', 'LC-2']);
  assert.equal(chile.detail.hours.length, 1);
  assert.equal(chile.detail.hours[0].label, '18h\u201319h');
  assert.deepEqual(chile.detail.hours[0].tickets.map(item => item.key), ['LC-1', 'LC-2']);
  assert.deepEqual(chile.detail.promotions.find(row => row.label === 'BOGO').tickets.map(item => item.key), ['LC-1']);
  assert.deepEqual(chile.detail.promotions.find(row => row.label === 'Knox Approval').tickets.map(item => item.key), ['LC-2', 'LC-3']);
  assert.equal(colombia.requestClarification.count, 1);
  assert.equal(colombia.detail.moves.find(row => row.label === 'Request → Clarification').tickets[0].key, 'LC-4');
  assert.equal(report.subs.length, 4);
  assert.equal(report.subs.every(sub => sub.detail.weekdays.length === 7 && sub.detail.moves.length === 2), true);
  const ui = fs.readFileSync(path.join(__dirname, 'jira-ui.js'), 'utf8');
  assert.match(ui, /<th>Request → Clarification<\/th>/);
  assert.match(ui, /<th>Request → To do vindo de dias anteriores<\/th>/);
  assert.equal(ui.includes('Request > To do anterior'), false);
  assert.match(ui, /<details class="js-sub">/);
  assert.match(ui, /Tipo de movimentação/);
  assert.match(ui, /Type of promotion/);
  report.subs.forEach(assertSubsPeriodMatch);
}

function testSubsSamePeriodCounts() {
  const filters = { timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] };
  const report = jira.subsReport([
    subsIssue('LC-1', {
      subsidiary: 'Colombia',
      created: '2026-11-10T10:00:00.000-0300',
      histories: [
        { at: '2026-11-10T18:10:00.000-0300', from: 'Request', to: 'Clarification' }
      ]
    }),
    subsIssue('LC-2', {
      subsidiary: 'SAMCOL',
      created: '2026-11-08T18:00:00.000-0300',
      histories: [
        { at: '2026-11-10T18:20:00.000-0300', from: 'Request', to: 'Clarification' }
      ]
    }),
    subsIssue('LC-3', {
      subsidiary: 'Colombia',
      created: '2026-11-10T18:05:00.000-0300',
      histories: [
        { at: '2026-11-10T18:15:00.000-0300', from: 'Request', to: 'Clarification' },
        { at: '2026-11-10T18:25:00.000-0300', from: 'Clarification', to: 'Request' },
        { at: '2026-11-10T18:40:00.000-0300', from: 'Request', to: 'Clarification' }
      ]
    }),
    subsIssue('LC-4', {
      subsidiary: 'Colombia',
      created: '2026-11-10T18:06:00.000-0300',
      histories: [
        { at: '2026-11-10T17:40:00.000-0300', from: 'Request', to: 'Clarification' }
      ]
    }),
    subsIssue('LC-5', {
      subsidiary: 'Colombia',
      created: '2026-11-10T18:30:00.000-0300',
      histories: [
        { at: '2026-11-10T18:50:00.000-0300', from: 'Request', to: 'To do' }
      ]
    }),
    subsIssue('LC-6', {
      subsidiary: 'Colombia',
      created: '2026-11-01T18:00:00.000-0300',
      histories: [
        { at: '2026-11-10T18:35:00.000-0300', from: 'Request', to: 'To do' }
      ]
    })
  ], filters);
  const colombia = report.subs.find(sub => sub.code === 'SAMCOL');
  assert.equal(colombia.requestClarification.count, 4);
  assert.deepEqual(
    colombia.detail.moves.find(row => row.label === 'Request → Clarification').tickets.map(item => item.key),
    ['LC-1', 'LC-2', 'LC-3', 'LC-3']
  );
  assert.equal(colombia.requestTodo.count, 1);
  assert.equal(colombia.previousTodo, 1);
  assert.equal(colombia.tickets, 3);
  assert.equal(colombia.detail.weekdays.find(day => day.label === 'Ter').clarification.length, 4);
  report.subs.forEach(assertSubsPeriodMatch);
  assert.equal(jira.buildSubsJql(filters).includes('DURING'), false);
}

function testSubsCreationHourBand() {
  const filters = { timeFrom: '13:00', timeTo: '15:00', days: ['2026-11-10'] };
  const report = jira.subsReport([
    subsIssue('LC-70', {
      subsidiary: 'Chile',
      created: '2026-11-10T16:39:00.000Z',
      histories: [
        { at: '2026-11-10T17:10:00.000Z', from: 'Request', to: 'To do' }
      ]
    }),
    subsIssue('LC-71', {
      subsidiary: 'Chile',
      created: '2026-11-09T16:39:00.000Z',
      histories: [
        { at: '2026-11-10T16:50:00.000Z', from: 'Request', to: 'To do' }
      ]
    })
  ], filters);
  const chile = report.subs.find(sub => sub.code === 'SECH');
  const band13 = chile.detail.hours.find(band => band.label === '13h\u201314h');
  const band14 = chile.detail.hours.find(band => band.label === '14h\u201315h');
  assert.deepEqual(band13.tickets.map(item => item.key), ['LC-70']);
  assert.deepEqual(band14.tickets.map(item => item.key), []);
  assert.equal(chile.detail.hours.some(band => band.tickets.some(item => item.key === 'LC-71')), false);
  assert.equal(jira.buildSubsJql(filters).includes('DURING'), false);
}

function testSubsDetailSkipsOtherDay() {
  const filters = { timeFrom: '13:00', timeTo: '15:00', days: ['2026-11-10'] };
  const report = jira.subsReport([
    subsIssue('LC-80', {
      subsidiary: 'Chile',
      created: '2026-11-10T16:39:00.000Z',
      promotion: 'BOGO',
      histories: [
        { at: '2026-11-10T17:10:00.000Z', from: 'Request', to: 'To do' }
      ]
    }),
    subsIssue('LC-81', {
      subsidiary: 'Chile',
      created: '2026-11-09T16:39:00.000Z',
      promotion: 'BOGO',
      histories: [
        { at: '2026-11-10T16:50:00.000Z', from: 'Request', to: 'Clarification' }
      ]
    })
  ], filters);
  const chile = report.subs.find(sub => sub.code === 'SECH');
  const weekdayKeys = chile.detail.weekdays.flatMap(day => (day.tickets || []).map(item => item.key));
  const hourKeys = chile.detail.hours.flatMap(band => band.tickets.map(item => item.key));
  const moveKeys = chile.detail.moves.flatMap(row => row.tickets.map(item => item.key));
  const promotionKeys = chile.detail.promotions.flatMap(row => row.tickets.map(item => item.key));
  assert.equal(weekdayKeys.includes('LC-81'), false);
  assert.equal(hourKeys.includes('LC-81'), false);
  assert.equal(moveKeys.includes('LC-81'), true);
  assert.equal(promotionKeys.includes('LC-81'), true);
  assert.deepEqual(chile.detail.moves.find(row => row.label === 'Request → Clarification').tickets.map(item => item.key), ['LC-81']);
  assert.equal(chile.requestClarification.count, 1);
  assert.equal(weekdayKeys.includes('LC-80'), true);
  assert.equal(hourKeys.includes('LC-80'), true);
  assert.equal(moveKeys.includes('LC-80'), true);
  assert.equal(promotionKeys.includes('LC-80'), true);
  assert.equal(chile.previousTodo, 0);
  assert.equal(jira.buildSubsJql(filters).includes('DURING'), false);
}

function testSubsWeekdayHourMatch() {
  const filters = { timeFrom: '13:00', timeTo: '15:00', days: ['2026-11-10'] };
  const repeated = subsIssue('LC-90', {
    subsidiary: 'Chile',
    created: '2026-11-10T16:39:00.000Z',
    histories: [
      { at: '2026-11-10T16:50:00.000Z', from: 'Request', to: 'To do' },
      { at: '2026-11-10T16:55:00.000Z', from: 'To do', to: 'Request' },
      { at: '2026-11-10T17:05:00.000Z', from: 'Request', to: 'To do' }
    ]
  });
  const report = jira.subsReport([
    repeated,
    repeated,
    subsIssue('LC-91', {
      subsidiary: 'Chile',
      created: '2026-11-10T17:10:00.000Z',
      histories: [
        { at: '2026-11-10T17:20:00.000Z', from: 'Request', to: 'Clarification' }
      ]
    }),
    subsIssue('LC-92', {
      subsidiary: 'Chile',
      created: '2026-11-10T15:00:00.000Z',
      histories: [
        { at: '2026-11-10T16:20:00.000Z', from: 'Request', to: 'To do' }
      ]
    })
  ], filters);
  const chile = report.subs.find(sub => sub.code === 'SECH');
  const weekdayTickets = chile.detail.weekdays.flatMap(day => day.tickets);
  const hourTickets = chile.detail.hours.flatMap(band => band.tickets);
  assert.equal(weekdayTickets.length, hourTickets.length);
  assert.deepEqual(weekdayTickets.map(item => item.key), ['LC-90', 'LC-91']);
  assert.deepEqual(hourTickets.map(item => item.key), ['LC-90', 'LC-91']);
  const ter = chile.detail.weekdays.find(day => day.label === 'Ter');
  assert.deepEqual(ter.todo.map(item => item.key), ['LC-90', 'LC-90', 'LC-92']);
  assert.equal(chile.requestTodo.count, 3);
  assert.deepEqual(ter.clarification.map(item => item.key), ['LC-91']);
  assert.equal(chile.detail.hours.some(band => band.tickets.some(item => item.key === 'LC-92')), false);
  assert.equal(jira.buildSubsJql(filters).includes('DURING'), false);
}

function testSubsLead() {
  const filters = { timeFrom: '13:00', timeTo: '15:00', days: ['2026-11-10'] };
  const report = jira.subsReport([
    subsIssue('LC-1', {
      subsidiary: 'Chile',
      created: '2026-11-10T13:10:00.000-0300',
      redone: { value: 'rwiotd' },
      histories: [
        { at: '2026-11-10T13:30:00.000-0300', from: 'Request', to: 'Clarification' }
      ]
    }),
    subsIssue('LC-5', {
      subsidiary: 'Chile',
      created: '2026-11-10T13:40:00.000-0300'
    })
  ], filters, {
    nightIssues: [
      subsIssue('LC-2', {
        subsidiary: 'Chile',
        created: '2026-11-10T18:30:00.000-0300',
        redone: { value: 'rmt' },
        histories: [
          { at: '2026-11-10T19:10:00.000-0300', from: 'Request', to: 'Clarification' }
        ]
      }),
      subsIssue('LC-3', {
        subsidiary: 'Peru',
        created: '2026-11-10T18:00:00.000-0300',
        redone: [{ value: 'raw' }, { value: 'rmt' }],
        histories: [
          { at: '2026-11-10T18:20:00.000-0300', from: 'Request', to: 'Clarification' },
          { at: '2026-11-10T18:30:00.000-0300', from: 'Clarification', to: 'Request' },
          { at: '2026-11-10T21:10:00.000-0300', from: 'Request', to: 'Clarification' }
        ]
      }),
      subsIssue('LC-4', {
        subsidiary: 'Colombia',
        created: '2026-11-10T10:00:00.000-0300',
        redone: { value: 'rwiotd' },
        histories: [
          { at: '2026-11-10T20:00:00.000-0300', from: 'Request', to: 'Clarification' }
        ]
      })
    ]
  });
  assert.deepEqual(report.lead.period, [
    'The subsidiary with the most tickets in the period 13:00\u201315:00 was SECH with 2 tickets.',
    'The period with the most tickets is 13h\u201314h with 2 tickets.',
    'The weekday with the most tickets was Tuesday.',
    'The subsidiary with the most clarifications was SECH with 1.',
    'The subsidiary with the most redones was SECH with 1.'
  ]);
  assert.deepEqual(report.lead.night, [
    'The subsidiary with the most tickets in the period 18:00\u201322:00 was SECH, SEPR with 1 ticket.',
    'The night period with the most tickets is 18h\u201319h with 2 tickets.',
    'The weekday with the most tickets in the night period was Tuesday.',
    'The subsidiary with the most clarifications in the night period was SEPR with 2.',
    'The subsidiary with the most redones in the night period was SEPR with 2.'
  ]);
  assert.equal(report.subs.find(sub => sub.code === 'SECH').tickets, 2);
  assert.equal(report.subs.find(sub => sub.code === 'SEPR').tickets, 0);
  assert.equal(report.lead.period.join('\n').includes('DURING'), false);
  assert.equal(report.lead.night.join('\n').includes('DURING'), false);
  assert.equal(jira.coversNightWindow(filters), false);
  assert.equal(jira.coversNightWindow({ allDay: true, days: ['2026-11-10'] }), true);
  assert.equal(jira.coversNightWindow({ timeFrom: '17:00', timeTo: '22:00', days: ['2026-11-10'] }), true);
  const ui = fs.readFileSync(path.join(__dirname, 'jira-ui.js'), 'utf8');
  const draw = ui.slice(ui.indexOf('function jsRenderReport'), ui.indexOf('function jsShareTable'));
  assert.match(draw, /jsSubsLead\(report\)/);
  assert.match(ui, /<strong>Night report<\/strong>/);
  assert.equal(jira.REDONE_FIELD_ID, 'customfield_20916');
}

async function testSubsSearch() {
  const saved = { JIRA_URL: process.env.JIRA_URL, BEARER_TOKEN: process.env.BEARER_TOKEN };
  const token = 'local-test-token';
  process.env.JIRA_URL = 'http://jira.example/jira';
  process.env.BEARER_TOKEN = token;
  const calls = [];
  const fetchImpl = async (url, options) => {
    const href = String(url);
    calls.push({ url: href, method: options.method, body: options.body || '', at: Date.now() });
    if (href.endsWith('/rest/api/2/field')) {
      return { ok: true, status: 200, text: async () => JSON.stringify([{ id: 'customfield_10234', name: 'COE_subsidiaries' }]) };
    }
    const changelog = href.match(/\/issue\/(LC-\d+)(?:\?|$)/);
    if (options.method === 'GET' && changelog) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          changelog: {
            histories: [{
              created: '2026-11-10T18:20:00.000-0300',
              author: { displayName: 'Ada' },
              items: [{ field: 'status', fromString: 'New', toString: 'Request' }]
            }, {
              created: '2026-11-10T18:40:00.000-0300',
              author: { displayName: 'Bruno' },
              items: [{ field: 'status', fromString: 'Request', toString: 'To do' }]
            }]
          }
        })
      };
    }
    if (href.endsWith('/rest/api/2/search') && options.method === 'POST') {
      const body = JSON.parse(options.body);
      assert.ok(body.fields.includes('created'));
      assert.ok(body.fields.includes('customfield_10234'));
      assert.equal(body.jql.includes('DURING'), false);
      assert.equal(body.jql.includes('project = LC AND created >='), true);
      assert.equal(body.jql.includes('AND created <'), true);
      assert.equal(body.jql.includes('status changed AFTER'), true);
      assert.equal(body.jql.includes(' BEFORE '), true);
      assert.equal(body.jql.includes('Ada'), false);
      assert.equal(body.jql.includes('status changed BY'), false);
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          total: 1,
          issues: [{
            key: 'LC-31',
            fields: {
              summary: `Portal ${token}`,
              status: { name: 'To Do' },
              created: '2026-11-10T18:10:00.000-0300',
              customfield_10234: { value: 'Chile' },
              issuetype: { name: 'Knox Approval' }
            }
          }]
        })
      };
    }
    throw new Error(`caminho inesperado ${options.method} ${url}`);
  };
  const { app, port } = await listen(server.createHandler({ fetchImpl, metricsPath: EMPTY_METRICS }));
  try {
    const missing = await requestOnce(port, 'GET', '/api/jira/subs');
    assert.equal(missing.status, 405);
    const bad = await requestOnce(port, 'POST', '/api/jira/subs', JSON.stringify({ user: 'Ada' }));
    assert.equal(bad.status, 400);
    assert.equal(calls.length, 0);
    const one = await requestOnce(port, 'POST', '/api/jira/subs', JSON.stringify({
      user: 'Ada', timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10']
    }));
    assert.equal(one.status, 200);
    assert.equal(one.body.includes(token), false);
    const oneData = JSON.parse(one.body);
    assert.equal(oneData.issues, undefined);
    assert.equal(oneData.project, 'LAO CoE (LC)');
    const posts = calls.filter(call => call.method === 'POST');
    assert.equal(posts.length, 2);
    const oneJql = JSON.parse(posts[0].body).jql;
    assert.equal(oneJql.includes('2026/11/11'), false);
    assert.equal(oneJql.includes('DURING'), false);
    assert.ok(oneJql.includes('(project = LC AND created >= "2026/11/10 18:00" AND created < "2026/11/10 19:00")'));
    assert.ok(oneJql.includes('(project = LC AND status changed AFTER "2026/11/10 18:00" BEFORE "2026/11/10 19:00")'));
    assert.equal(calls.filter(call => call.url.includes('/issue/LC-31')).length, 1);
    const chile = oneData.subs.find(sub => sub.code === 'SECH');
    assert.equal(chile.createdBand, 'das 18 às 19 hrs');
    assert.equal(chile.previousTodo, 0);
    assert.equal(chile.created.average, '18:10');
    assert.equal(chile.created.after18, 1);
    assert.equal(chile.newRequest.average, '18h 20min');
    assert.equal(chile.requestTodo.average, '20min');
    assert.equal(chile.requestClarification.count, 0);
    const todoMove = chile.detail.moves.find(row => row.label === 'Request → To do');
    assert.deepEqual(todoMove.tickets.map(item => item.key), ['LC-31']);
    assert.equal(todoMove.tickets[0].url, 'http://jira.example/jira/browse/LC-31');
    assert.equal(chile.detail.weekdays.find(day => day.label === 'Ter').todo.length, 1);
    assert.equal(chile.detail.hours.find(band => band.label === '18h\u201319h').tickets.length, 1);
    assert.equal(oneData.subs.length, 4);
    assert.equal(oneData.subs.every(sub => sub.detail.weekdays.length === 7), true);
    assert.ok(JSON.parse(posts[0].body).fields.includes('customfield_25803'));
    assert.ok(JSON.parse(posts[0].body).fields.includes('customfield_20916'));
    assert.equal(chile.detail.redone.total, 1);
    assert.equal(chile.detail.redone.sum, 0);
    assert.equal(chile.detail.redone.labels.find(item => item.label === 'rwiotd').count, 0);
    assert.equal(chile.detail.redone.labels.find(item => item.label === 'rwiotd').percent, '0%');
    assert.equal(oneData.subs.find(sub => sub.code === 'SEPR').created.count, 0);
    assert.deepEqual(oneData.lead.period, [
      'The subsidiary with the most tickets in the period 18:00\u201319:00 was SECH with 1 ticket.',
      'The period with the most tickets is 18h\u201319h with 1 ticket.',
      'The weekday with the most tickets was Tuesday.',
      'The subsidiary with the most clarifications was none with 0.',
      'The subsidiary with the most redones was none with 0.'
    ]);
    assert.deepEqual(oneData.lead.night, [
      'The subsidiary with the most tickets in the period 18:00\u201322:00 was SECH with 1 ticket.',
      'The night period with the most tickets is 18h\u201319h with 1 ticket.',
      'The weekday with the most tickets in the night period was Tuesday.',
      'The subsidiary with the most clarifications in the night period was none with 0.',
      'The subsidiary with the most redones in the night period was none with 0.'
    ]);
    assert.equal(oneData.lead.period.join('\n').includes('DURING'), false);
    assert.equal(oneData.lead.night.join('\n').includes('DURING'), false);
    const nightJql = JSON.parse(posts[1].body).jql;
    assert.equal(nightJql.includes('DURING'), false);
    assert.ok(nightJql.includes('created >= "2026/11/10 18:00" AND created < "2026/11/10 22:00"'));

    calls.length = 0;
    const both = await requestOnce(port, 'POST', '/api/jira/subs', JSON.stringify({
      timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10', '2026-11-11']
    }));
    assert.equal(both.status, 200);
    const bothPosts = calls.filter(call => call.method === 'POST');
    assert.equal(bothPosts.length, 4);
    assert.equal(JSON.parse(bothPosts[0].body).jql.includes('2026/11/11'), false);
    assert.equal(JSON.parse(bothPosts[1].body).jql.includes('2026/11/10'), false);
    assert.ok(bothPosts[1].at - bothPosts[0].at >= server.DAY_PAUSE_MS - 50);
    assert.equal(calls.filter(call => call.url.includes('/issue/LC-31')).length, 1);
  } finally {
    await new Promise(resolve => app.close(resolve));
    ['JIRA_URL', 'BEARER_TOKEN'].forEach(key => {
      if (saved[key] == null) delete process.env[key];
      else process.env[key] = saved[key];
    });
  }
}

function testBrowseRows() {
  const jql = jira.buildBrowseJql({ sub: 'SECH', label: 'night' }, 'customfield_10234');
  assert.equal(jql.includes('DURING'), false);
  assert.equal(jql.includes('status changed'), false);
  assert.ok(jql.startsWith('project = LC AND ('));
  assert.ok(jql.includes('cf[10234] = "Chile"'));
  assert.ok(jql.includes('cf[10234] = "SECH"'));
  assert.ok(jql.includes(' AND labels = "night"'));
  const labelOnly = jira.buildBrowseJql({ label: 'a"b' }, '');
  assert.equal(labelOnly.includes('cf['), false);
  assert.ok(labelOnly.includes('project = LC AND labels = "a\\"b"'));
  assert.throws(() => jira.buildBrowseJql({}), /sub ou o label/);
  assert.throws(() => jira.buildBrowseJql({ sub: 'Brasil' }), /sub conhecida/);
  const colombia = jira.buildBrowseJql({ sub: 'Colombia' }, 'customfield_19176');
  assert.equal(colombia.includes('DURING'), false);
  assert.ok(colombia.includes('cf[19176] = "Colombia"'));
  assert.equal(colombia.includes('SAMCOL'), false);
  const colombiaCode = jira.buildBrowseJql({ sub: 'SAMCOL' }, 'customfield_19176');
  assert.ok(colombiaCode.includes('cf[19176] = "Colombia"'));
  assert.equal(colombiaCode.includes('SAMCOL'), false);
  const chileOnSameField = jira.buildBrowseJql({ sub: 'Chile' }, 'customfield_19176');
  assert.ok(chileOnSameField.includes('cf[19176] = "Chile"'));
  assert.ok(chileOnSameField.includes('cf[19176] = "SECH"'));
  const peru = jira.buildBrowseJql({ sub: 'Peru' }, 'customfield_19176');
  assert.ok(peru.includes('cf[19176] = "Peru"'));
  assert.ok(peru.includes('cf[19176] = "SEPR"'));
  const mexico = jira.buildBrowseJql({ sub: 'Mexico' }, 'customfield_19176');
  assert.ok(mexico.includes('cf[19176] = "Mexico"'));
  assert.ok(mexico.includes('cf[19176] = "SEM"'));
  const colombiaOtherField = jira.buildBrowseJql({ sub: 'Colombia' }, 'customfield_10234');
  assert.ok(colombiaOtherField.includes('cf[10234] = "Colombia"'));
  assert.ok(colombiaOtherField.includes('cf[10234] = "SAMCOL"'));
  const rows = jira.browseRows([
    {
      key: 'LC-40',
      fields: {
        summary: 'Portal curto',
        description: 'Texto longo que não entra na tabela',
        status: { name: 'To Do' },
        labels: ['night'],
        COE_subsidiaries: 'SECH'
      },
      changelog: {
        histories: [
          { created: '2026-11-10T10:00:00.000-0300', items: [{ field: 'status', fromString: 'New', toString: 'Request' }] },
          { created: '2026-11-10T12:00:00.000-0300', items: [{ field: 'status', fromString: 'Request', toString: 'To do' }] }
        ]
      }
    },
    {
      key: 'LC-41',
      fields: { summary: 'Fora', status: { name: 'New' }, labels: ['night'], COE_subsidiaries: 'Brasil' }
    }
  ], { sub: 'Chile', label: 'night' }, { advanced: true });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].key, 'LC-40');
  assert.equal(rows[0].summary, 'Portal curto');
  assert.equal(rows[0].description, undefined);
  assert.equal(rows[0].sub, 'SECH');
  assert.equal(rows[0].status, 'To Do');
  assert.deepEqual(rows[0].path, ['New', 'Request', 'To do']);
  const plain = jira.browseRows([
    { key: 'LC-42', fields: { summary: 'Só label', status: { name: 'New' }, labels: ['fila'], COE_subsidiaries: 'Peru' } }
  ], { label: 'fila' });
  assert.equal(plain.length, 1);
  assert.equal(plain[0].path, undefined);
  const table = [
    { key: 'LC-1', summary: 'Portal', sub: 'Chile', status: 'To Do', path: ['New', 'Request', 'To do'] },
    { key: 'LC-2', summary: 'Fila', sub: 'Peru', status: 'Request', path: ['New', 'Clarification'] }
  ];
  assert.deepEqual(jira.browseColumnValues(table, 'path'), ['New', 'Request', 'To do', 'Clarification']);
  assert.equal(jira.browseColumnValues(table, 'path').includes('New, Request, To do'), false);
  assert.deepEqual(jira.browseFilterRows(table, { path: 'Request' }).map(row => row.key), ['LC-1']);
  assert.deepEqual(jira.browseFilterRows(
    [{ key: 'LC-3', path: 'New, Request, To do' }],
    { path: 'Request' }
  ).map(row => row.key), ['LC-3']);
  assert.equal(jira.browseFilterRows(table, { path: 'New, Request, To do' }).length, 0);
  assert.deepEqual(jira.browseFilterRows(table, { key: 'LC-2', status: 'Request' }).map(row => row.key), ['LC-2']);
  assert.equal(jira.browseFilterRows(table, { summary: 'Portal', sub: 'Chile' }).length, 1);
}

function testBrowseRedone() {
  const issues = [
    { key: 'LC-1', fields: { summary: 'Com raw', status: { name: 'To Do' }, labels: ['night', 'rar', 'rsde'], customfield_20916: [{ value: 'RAW' }, { value: 'rmt' }], COE_subsidiaries: 'Chile' } },
    { key: 'LC-2', fields: { summary: 'Só o label buscado', status: { name: 'New' }, labels: ['night', 'raw'], COE_subsidiaries: 'Chile' } },
    { key: 'LC-3', fields: { summary: 'Vários', status: { name: 'Request' }, labels: ['night', 'rwiott'], customfield_20916: [{ value: 'rwiotd' }, { value: 'raw' }, { value: 'raw' }, { value: 'rar' }], COE_subsidiaries: 'SECH' } },
    { key: 'LC-4', fields: { summary: 'Fora do label', status: { name: 'New' }, labels: ['day', 'rsde'], customfield_20916: { value: 'rsde' }, COE_subsidiaries: 'Chile' } },
    { key: 'LC-5', fields: { summary: 'Outra sub', status: { name: 'New' }, labels: ['night', 'rwiott'], customfield_20916: { value: 'rwiott' }, COE_subsidiaries: 'Peru' } }
  ];
  const redone = jira.browseRedone(issues, { sub: 'Chile', label: 'night' });
  assert.equal(redone.total, 3);
  assert.deepEqual(redone.labels.map(item => item.label), ['rwiotd', 'raw', 'rwiott', 'rmt', 'rar', 'rsde']);
  const byLabel = Object.fromEntries(redone.labels.map(item => [item.label, item]));
  assert.equal(byLabel.rwiotd.count, 1);
  assert.equal(byLabel.rwiotd.percent, '33.3%');
  assert.equal(byLabel.raw.count, 2);
  assert.equal(byLabel.raw.percent, '66.7%');
  assert.equal(byLabel.rmt.count, 1);
  assert.equal(byLabel.rmt.percent, '33.3%');
  assert.equal(byLabel.rar.count, 1);
  assert.equal(byLabel.rar.percent, '33.3%');
  assert.equal(byLabel.rwiott.count, 0);
  assert.equal(byLabel.rwiott.percent, '0%');
  assert.equal(byLabel.rsde.count, 0);
  assert.equal(byLabel.rsde.percent, '0%');
  const searched = jira.browseRedone([
    { key: 'LC-6', fields: { labels: ['raw', 'night'], customfield_20916: [{ value: 'raw' }, { value: 'rmt' }], status: { name: 'To Do' }, COE_subsidiaries: 'Chile' } },
    { key: 'LC-7', fields: { labels: ['raw', 'rmt'], customfield_20916: { value: 'raw' }, status: { name: 'New' }, COE_subsidiaries: 'Chile' } }
  ], { label: 'raw' });
  assert.equal(searched.total, 2);
  assert.equal(searched.labels.some(item => item.label === 'raw'), false);
  const searchedRmt = searched.labels.find(item => item.label === 'rmt');
  assert.equal(searchedRmt.count, 1);
  assert.equal(searchedRmt.percent, '50%');
  assert.ok(searched.labels.every(item => item.label !== 'night'));
}

function testBrowseRedoneField() {
  const redone = jira.browseRedone([
    {
      key: 'LC-80',
      fields: {
        summary: 'Valor no campo',
        status: { name: 'To Do' },
        labels: ['night', 'raw', 'rwiott', 'rmt', 'rar', 'rsde'],
        customfield_20916: { value: 'rwiotd' }
      }
    },
    {
      key: 'LC-81',
      fields: {
        summary: 'Só Labels',
        status: { name: 'New' },
        labels: ['night', 'raw', 'rmt', 'rar']
      }
    }
  ], { label: 'night' });
  assert.equal(redone.total, 2);
  const byLabel = Object.fromEntries(redone.labels.map(item => [item.label, item]));
  assert.equal(byLabel.rwiotd.count, 1);
  assert.equal(byLabel.rwiotd.percent, '50%');
  assert.equal(byLabel.raw.count, 0);
  assert.equal(byLabel.rwiott.count, 0);
  assert.equal(byLabel.rmt.count, 0);
  assert.equal(byLabel.rar.count, 0);
  assert.equal(byLabel.rsde.count, 0);
}

function testSubsRedone() {
  const filters = { timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] };
  const report = jira.subsReport([
    subsIssue('LC-1', {
      subsidiary: 'Chile',
      created: '2026-11-10T18:05:00.000-0300',
      redone: { value: 'rwiotd' },
      labels: ['raw', 'rmt', 'rar', 'rsde']
    }),
    subsIssue('LC-1', {
      subsidiary: 'Chile',
      created: '2026-11-10T18:06:00.000-0300',
      redone: { value: 'raw' }
    }),
    subsIssue('LC-2', {
      subsidiary: 'SECH',
      created: '2026-11-10T10:00:00.000-0300'
    }),
    subsIssue('LC-3', {
      subsidiary: 'Chile',
      created: '2026-11-09T18:20:00.000-0300',
      redone: { value: 'rar' }
    }),
    subsIssue('LC-4', {
      subsidiary: 'Peru',
      created: '2026-11-10T18:10:00.000-0300',
      redone: [{ value: 'RAW' }, { value: 'raw' }, { value: 'rwiott' }]
    }),
    subsIssue('LC-5', {
      subsidiary: 'Mexico',
      created: '2026-11-10T18:15:00.000-0300',
      redone: { value: 'rmt' }
    }),
    subsIssue('LC-6', {
      subsidiary: 'SEM',
      created: '2026-11-10T18:40:00.000-0300',
      redone: { value: 'rmt' }
    })
  ], filters);
  const chile = report.subs.find(sub => sub.code === 'SECH').detail.redone;
  const peru = report.subs.find(sub => sub.code === 'SEPR').detail.redone;
  const colombia = report.subs.find(sub => sub.code === 'SAMCOL').detail.redone;
  const mexico = report.subs.find(sub => sub.code === 'SEM').detail.redone;
  assert.deepEqual(chile.labels.map(item => item.label), ['rwiotd', 'raw', 'rwiott', 'rmt', 'rar', 'rsde']);
  assert.equal(chile.total, 2);
  assert.equal(chile.sum, 1);
  assert.equal(chile.labels.find(item => item.label === 'rwiotd').count, 1);
  assert.equal(chile.labels.find(item => item.label === 'rwiotd').percent, '100%');
  assert.equal(chile.labels.find(item => item.label === 'raw').count, 0);
  assert.equal(chile.labels.find(item => item.label === 'raw').percent, '0%');
  assert.equal(chile.labels.find(item => item.label === 'rmt').count, 0);
  assert.deepEqual(chile.labels.find(item => item.label === 'rwiotd').tickets.map(item => item.key), ['LC-1']);
  assert.equal(peru.total, 1);
  assert.equal(peru.sum, 2);
  assert.equal(peru.labels.find(item => item.label === 'raw').count, 1);
  assert.equal(peru.labels.find(item => item.label === 'raw').percent, '50%');
  assert.equal(peru.labels.find(item => item.label === 'rwiott').count, 1);
  assert.equal(peru.labels.find(item => item.label === 'rwiott').percent, '50%');
  assert.equal(colombia.total, 0);
  assert.equal(colombia.sum, 0);
  assert.equal(mexico.sum, 2);
  assert.equal(mexico.labels.find(item => item.label === 'rmt').count, 2);
  assert.equal(mexico.labels.find(item => item.label === 'rmt').percent, '100%');
  assert.equal(mexico.labels.find(item => item.label === 'raw').percent, '0%');
  assert.equal(colombia.labels.find(item => item.label === 'rar').percent, '0%');
  assert.equal(jira.buildSubsJql(filters).includes('DURING'), false);
}

function testSubsShare() {
  const filters = { timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] };
  const move = subsidiary => ({
    subsidiary,
    created: '2026-11-10T18:05:00.000-0300',
    redone: { value: subsidiary === 'Chile' ? 'rwiotd' : 'rmt' },
    histories: [
      { at: '2026-11-10T18:10:00.000-0300', from: 'New', to: 'Request' },
      { at: '2026-11-10T18:30:00.000-0300', from: 'Request', to: 'Clarification' }
    ]
  });
  const report = jira.subsReport([
    subsIssue('LC-1', move('Colombia')),
    subsIssue('LC-2', move('Colombia')),
    subsIssue('LC-3', move('SAMCOL')),
    subsIssue('LC-4', move('Chile'))
  ], filters);
  const share = report.share;
  assert.deepEqual(share.subs.map(sub => sub.code), ['SAMCOL', 'SECH', 'SEM', 'SEPR']);
  assert.equal(share.clarificationTotal, 4);
  assert.equal(share.redoneTotal, 4);
  const colombia = share.subs.find(sub => sub.code === 'SAMCOL');
  const chile = share.subs.find(sub => sub.code === 'SECH');
  assert.equal(colombia.name, 'Colombia');
  assert.equal(colombia.clarification, 3);
  assert.equal(colombia.clarificationPercent, '75%');
  assert.equal(colombia.redone, 3);
  assert.equal(colombia.redonePercent, '75%');
  assert.equal(chile.clarification, 1);
  assert.equal(chile.clarificationPercent, '25%');
  assert.equal(chile.redonePercent, '25%');
  assert.equal(share.subs.find(sub => sub.code === 'SEM').clarificationPercent, '0%');
  assert.equal(share.subs.find(sub => sub.code === 'SEPR').redonePercent, '0%');
  const doubled = jira.subsReport([
    subsIssue('LC-20', {
      subsidiary: 'Colombia',
      created: '2026-11-10T18:05:00.000-0300',
      redone: [{ value: 'raw' }, { value: 'rmt' }]
    }),
    subsIssue('LC-21', {
      subsidiary: 'Chile',
      created: '2026-11-10T18:05:00.000-0300',
      redone: { value: 'rwiotd' }
    })
  ], filters);
  assert.equal(doubled.share.subs.find(sub => sub.code === 'SAMCOL').redone, 2);
  assert.equal(doubled.share.subs.find(sub => sub.code === 'SAMCOL').redonePercent, '66.7%');
  assert.equal(doubled.share.redoneTotal, 3);
  assert.equal(jira.buildSubsJql(filters).includes('DURING'), false);
}

function testAllSubsDetail() {
  const filters = { timeFrom: '18:00', timeTo: '19:00', days: ['2026-11-10'] };
  const report = jira.subsReport([
    subsIssue('LC-1', {
      subsidiary: 'Chile',
      created: '2026-11-10T18:05:00.000-0300',
      promotion: 'BOGO',
      redone: { value: 'rwiotd' },
      histories: [
        { at: '2026-11-10T18:10:00.000-0300', from: 'New', to: 'Request' },
        { at: '2026-11-10T18:30:00.000-0300', from: 'Request', to: 'To do' }
      ]
    }),
    subsIssue('LC-2', {
      subsidiary: 'Peru',
      created: '2026-11-10T18:20:00.000-0300',
      redone: { value: 'rmt' },
      histories: [
        { at: '2026-11-10T18:40:00.000-0300', from: 'Request', to: 'Clarification' }
      ]
    })
  ], filters);
  const all = report.all;
  const chile = report.subs.find(sub => sub.code === 'SECH').detail;
  const peru = report.subs.find(sub => sub.code === 'SEPR').detail;
  const ter = all.weekdays.find(day => day.label === 'Ter');
  assert.deepEqual(ter.tickets.map(item => item.key), ['LC-1', 'LC-2']);
  assert.deepEqual(ter.todo.map(item => item.key), ['LC-1']);
  assert.deepEqual(ter.clarification.map(item => item.key), ['LC-2']);
  assert.equal(
    all.weekdays.reduce((sum, day) => sum + day.tickets.length, 0),
    chile.weekdays.reduce((sum, day) => sum + day.tickets.length, 0) + peru.weekdays.reduce((sum, day) => sum + day.tickets.length, 0)
  );
  assert.equal(all.hours.find(band => band.label === '18h\u201319h').tickets.length, 2);
  assert.equal(all.moves.find(row => row.label === 'Request → To do').tickets.length, 1);
  assert.equal(all.moves.find(row => row.label === 'Request → Clarification').tickets.length, 1);
  assert.equal(all.promotions.find(row => row.label === 'BOGO').tickets.map(item => item.key).join(','), 'LC-1');
  assert.equal(all.redone.sum, 2);
  assert.equal(all.redone.labels.find(item => item.label === 'rwiotd').count, 1);
  assert.equal(all.redone.labels.find(item => item.label === 'rwiotd').percent, '50%');
  assert.equal(all.redone.labels.find(item => item.label === 'rmt').percent, '50%');
  assert.equal(jira.buildSubsJql(filters).includes('DURING'), false);
  const ui = fs.readFileSync(path.join(__dirname, 'jira-ui.js'), 'utf8');
  const draw = ui.slice(ui.indexOf('function jsRenderReport'), ui.indexOf('function jsShareTable'));
  assert.match(draw, /jsSubPanels\(subs, report\.all \|\| jsAllSubs\(subs\)\)/);
  assert.match(ui, /name: 'All subs'/);
  assert.match(ui.slice(ui.indexOf('async function jsConsult'), ui.indexOf('function jsInit')), /all: data && data\.all/);
}

function testBrowseDates() {
  const dated = jira.buildBrowseJql({
    label: 'night',
    dateFrom: '2026-11-10',
    dateTo: '2026-11-12'
  }, '');
  assert.equal(dated.includes('DURING'), false);
  assert.ok(dated.includes('created >= "2026/11/10 00:00"'));
  assert.ok(dated.includes('created < "2026/11/13 00:00"'));
  const startOnly = jira.buildBrowseJql({ label: 'night', dateFrom: '2026-11-10' }, '');
  assert.ok(startOnly.includes('created >= "2026/11/10 00:00"'));
  assert.equal(startOnly.includes('created <'), false);
  const endOnly = jira.buildBrowseJql({ label: 'night', dateTo: '2026-11-10' }, '');
  assert.equal(endOnly.includes('created >='), false);
  assert.ok(endOnly.includes('created < "2026/11/11 00:00"'));
  const open = jira.buildBrowseJql({ label: 'night', dateFrom: '', dateTo: '  ' }, '');
  assert.equal(open.includes('created'), false);
  assert.equal(open.includes('DURING'), false);
  assert.throws(() => jira.buildBrowseJql({ label: 'night', dateFrom: '2026-02-31' }, ''), /Data inválida/);
  assert.throws(() => jira.buildBrowseJql({ label: 'night', dateFrom: '2026-11-12', dateTo: '2026-11-10' }, ''), /data final/);
  const issues = [
    { key: 'LC-1', fields: { summary: 'Início', status: { name: 'To Do' }, labels: ['night', 'rmt'], customfield_20916: { value: 'raw' }, created: '2026-11-10T00:00:00.000-0300', COE_subsidiaries: 'Chile' } },
    { key: 'LC-2', fields: { summary: 'Antes', status: { name: 'New' }, labels: ['night', 'rmt'], created: '2026-11-09T23:30:00.000-0300', COE_subsidiaries: 'Chile' } },
    { key: 'LC-3', fields: { summary: 'Ainda no dia', status: { name: 'Request' }, labels: ['night'], created: '2026-11-11T02:30:00.000Z', COE_subsidiaries: 'Chile' } },
    { key: 'LC-4', fields: { summary: 'Dia seguinte', status: { name: 'New' }, labels: ['night', 'rar'], created: '2026-11-11T03:00:00.000Z', COE_subsidiaries: 'Chile' } }
  ];
  const filters = { label: 'night', dateFrom: '2026-11-10', dateTo: '2026-11-10' };
  const rows = jira.browseRows(issues, filters);
  assert.deepEqual(rows.map(row => row.key), ['LC-1', 'LC-3']);
  const redone = jira.browseRedone(issues, filters);
  assert.equal(redone.total, 2);
  assert.equal(redone.labels.find(item => item.label === 'raw').count, 1);
  assert.equal(redone.labels.find(item => item.label === 'raw').percent, '50%');
  assert.equal(redone.labels.find(item => item.label === 'rmt').count, 0);
  assert.equal(redone.labels.find(item => item.label === 'rar').count, 0);
  const kept = jira.browseRows(issues, { label: 'night' });
  assert.deepEqual(kept.map(row => row.key), ['LC-1', 'LC-2', 'LC-3', 'LC-4']);
}

async function testBrowseSearch() {
  const saved = { JIRA_URL: process.env.JIRA_URL, BEARER_TOKEN: process.env.BEARER_TOKEN };
  const token = 'local-test-token';
  process.env.JIRA_URL = 'http://jira.example/jira';
  process.env.BEARER_TOKEN = token;
  const calls = [];
  const fetchImpl = async (url, options) => {
    const href = String(url);
    calls.push({ url: href, method: options.method, body: options.body || '' });
    if (href.endsWith('/rest/api/2/field')) {
      return { ok: true, status: 200, text: async () => JSON.stringify([{ id: 'customfield_10234', name: 'COE_subsidiaries' }]) };
    }
    const changelog = href.match(/\/issue\/(LC-\d+)(?:\?|$)/);
    if (options.method === 'GET' && changelog) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          changelog: {
            histories: [
              { created: '2026-11-10T10:00:00.000-0300', items: [{ field: 'status', fromString: 'New', toString: 'Request' }] },
              { created: '2026-11-10T12:00:00.000-0300', items: [{ field: 'status', fromString: 'Request', toString: 'To do' }] }
            ]
          }
        })
      };
    }
    if (href.endsWith('/rest/api/2/search') && options.method === 'POST') {
      const body = JSON.parse(options.body);
      assert.equal(body.jql.includes('DURING'), false);
      assert.equal(body.jql.includes('project = LC'), true);
      assert.ok(body.fields.includes('summary'));
      assert.ok(body.fields.includes('labels'));
      assert.ok(body.fields.includes('customfield_20916'));
      assert.ok(body.fields.includes('created'));
      assert.ok(body.fields.includes('customfield_10234'));
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          total: 2,
          issues: [
            {
              key: 'LC-40',
              fields: {
                summary: `Portal ${token}`,
                description: `Longo ${token}`,
                status: { name: 'To Do' },
                labels: ['night'],
                customfield_10234: { value: 'Chile' }
              }
            },
            {
              key: 'LC-41',
              fields: {
                summary: 'Outro',
                status: { name: 'New' },
                labels: ['day'],
                customfield_10234: { value: 'Brasil' }
              }
            }
          ]
        })
      };
    }
    throw new Error(`caminho inesperado ${options.method} ${url}`);
  };
  const { app, port } = await listen(server.createHandler({ fetchImpl, metricsPath: EMPTY_METRICS }));
  try {
    const missing = await requestOnce(port, 'GET', '/api/jira/browse');
    assert.equal(missing.status, 405);
    const empty = await requestOnce(port, 'POST', '/api/jira/browse', JSON.stringify({}));
    assert.equal(empty.status, 400);
    assert.equal(calls.length, 0);
    const basic = await requestOnce(port, 'POST', '/api/jira/browse', JSON.stringify({ sub: 'SECH', label: 'night' }));
    assert.equal(basic.status, 200);
    assert.equal(basic.body.includes(token), false);
    const basicData = JSON.parse(basic.body);
    const basicJql = basicData.jql;
    assert.equal(basicJql.includes('DURING'), false);
    assert.ok(basicJql.includes('project = LC AND ('));
    assert.ok(basicJql.includes('cf[10234] = "Chile"'));
    assert.ok(basicJql.includes('cf[10234] = "SECH"'));
    assert.ok(basicJql.includes(' AND labels = "night"'));
    assert.equal(basicJql.includes('created'), false);
    assert.equal(calls.some(call => call.method === 'GET' && call.url.includes('/issue/LC-40')), false);
    assert.equal(basicData.issues.length, 1);
    assert.equal(basicData.issues[0].key, 'LC-40');
    assert.equal(basicData.issues[0].summary, 'Portal …');
    assert.equal(basicData.issues[0].status, 'To Do');
    assert.equal(basicData.issues[0].sub, 'Chile');
    assert.equal(basicData.issues[0].path, undefined);
    assert.equal(basicData.issues[0].labels, undefined);
    assert.equal(basicData.redone.total, 1);
    assert.deepEqual(basicData.redone.labels.map(item => item.label), ['rwiotd', 'raw', 'rwiott', 'rmt', 'rar', 'rsde']);
    assert.equal(basicData.redoneSubs, undefined);
    assert.ok(basicData.redone.labels.every(item => item.count === 0 && item.percent === '0%'));
    assert.equal(basicData.project, 'LAO CoE (LC)');
    calls.length = 0;
    const advanced = await requestOnce(port, 'POST', '/api/jira/browse', JSON.stringify({ label: 'night', advanced: true }));
    assert.equal(advanced.status, 200);
    const advancedData = JSON.parse(advanced.body);
    assert.equal(advancedData.jql.includes('labels = "night"'), true);
    assert.equal(advancedData.jql.includes('cf['), false);
    assert.equal(calls.filter(call => call.url.includes('/issue/LC-40')).length, 1);
    assert.equal(calls.filter(call => call.url.includes('/issue/LC-41')).length, 1);
    const row = advancedData.issues.find(item => item.key === 'LC-40');
    assert.deepEqual(row.path, ['New', 'Request', 'To do']);
    assert.equal(advancedData.issues.some(item => item.key === 'LC-41'), false);
    const dated = await requestOnce(port, 'POST', '/api/jira/browse', JSON.stringify({
      label: 'night',
      dateFrom: '2026-11-10',
      dateTo: '2026-11-11'
    }));
    assert.equal(dated.status, 200);
    const datedData = JSON.parse(dated.body);
    assert.equal(datedData.jql.includes('DURING'), false);
    assert.ok(datedData.jql.includes('created >= "2026/11/10 00:00"'));
    assert.ok(datedData.jql.includes('created < "2026/11/12 00:00"'));
    assert.equal(datedData.issues.length, 0);
    assert.equal(datedData.redone.total, 0);
    const badDate = await requestOnce(port, 'POST', '/api/jira/browse', JSON.stringify({ label: 'night', dateTo: '10/11/2026' }));
    assert.equal(badDate.status, 400);
  } finally {
    await new Promise(resolve => app.close(resolve));
    ['JIRA_URL', 'BEARER_TOKEN'].forEach(key => {
      if (saved[key] == null) delete process.env[key];
      else process.env[key] = saved[key];
    });
  }
}

function testOvertimeSheet() {
  const parsed = jira.parseOvertimeSheet([
    'Day requested\tSub\tCampaing\tStart Time BRT\tend time BRT\ttickets trabalhados',
    '02/12/2026\tChile\tBlack\t18:00\t22:00\tLC-1, lc-2',
    '03/12/2026\tPeru\tNatal\t19:00\t21:00\tLC-3 e texto'
  ].join('\n'));
  const typed = jira.overtimeTickets(parsed.rows);
  assert.equal(parsed.rows.length, 2);
  assert.deepEqual(parsed.rows[0].keys, ['LC-1', 'LC-2']);
  assert.equal(typed.length, 3);
  assert.equal(typed[0].campaign, 'Black');
  assert.equal(typed[0].sub, 'Chile');
  assert.deepEqual(typed.slice(0, 2).map(row => row.key), ['LC-1', 'LC-2']);
  assert.equal(typed[1].day, '02/12/2026');
  assert.equal(typed[1].start, '18:00');
  assert.equal(typed[1].end, '22:00');
  assert.equal(typed[2].key, 'LC-3');
  const named = jira.overtimeTickets(jira.parseOvertimeSheet('Sub\tCampaign\ttickets trabalhados\tDay requested\nMexico\tVerao\tLC-9\t04/12/2026').rows);
  assert.equal(named[0].sub, 'Mexico');
  assert.equal(named[0].campaign, 'Verao');
  assert.equal(named[0].day, '04/12/2026');
  const positional = jira.overtimeTickets(jira.parseOvertimeSheet('05/12/2026  Colombia  Fim de ano  18:00  20:00  LC-8').rows);
  assert.equal(positional[0].key, 'LC-8');
  assert.equal(positional[0].sub, 'Colombia');
  assert.equal(positional[0].campaign, 'Fim de ano');
  assert.throws(() => jira.parseOvertimeSheet('Day requested\tSub\n01/01\tChile'), /Nenhum ticket/);
  const urls = [
    'https://jira.sec.samsung.net/browse/LC-54158',
    'https://jira.sec.samsung.net/browse/MXME-7089',
    'CBME-5208'
  ].join('\n');
  const sheet = [
    'Day requested\tSub\tCampaing\tStart Time (BRT)\tEnd Time (BRT)\tTickets trabalhados',
    `02/12/2026\tChile\tBlack Friday\t18:00\t22:00\t"${urls}"`,
    '\tPeru\tNatal\t19:00\t21:00\thttps://jira.sec.samsung.net/browse/LC-3'
  ].join('\n');
  const preview = jira.parseOvertimeSheet(sheet);
  assert.equal(preview.rows.length, 2);
  assert.equal(preview.rows[0].day, '02/12/2026');
  assert.equal(preview.rows[0].sub, 'Chile');
  assert.equal(preview.rows[0].campaign, 'Black Friday');
  assert.equal(preview.rows[0].start, '18:00');
  assert.equal(preview.rows[0].end, '22:00');
  assert.deepEqual(preview.rows[0].keys, ['LC-54158', 'MXME-7089', 'CBME-5208']);
  assert.equal(preview.rows[1].day, '02/12/2026');
  assert.equal(preview.rows[1].sub, 'Peru');
  assert.equal(preview.rows[1].campaign, 'Natal');
  assert.deepEqual(preview.rows[1].keys, ['LC-3']);

  const issue = {
    fields: { created: '2026-12-02T09:15:00.000-0300' },
    changelog: {
      histories: [
        { created: '2026-12-02T11:00:00.000-0300', items: [{ field: 'status', fromString: 'New', toString: 'in   progress' }] },
        { created: '2026-12-02T16:40:00.000-0300', items: [{ field: 'status', fromString: 'In Progress', toString: 'Production  OK' }] }
      ]
    }
  };
  const facts = jira.overtimeFacts(issue);
  assert.equal(facts.created.missing, false);
  assert.equal(facts.created.label, 'New');
  assert.equal(facts.created.text, '02/12/2026, 09:15');
  assert.equal(facts.inProgress.missing, false);
  assert.equal(facts.inProgress.text, '02/12/2026, 11:00');
  assert.equal(facts.productionOk.text, '02/12/2026, 16:40');
  const missing = jira.overtimeFacts({
    fields: { created: '2026-12-02T09:15:00.000-0300' },
    changelog: { histories: [] }
  });
  assert.equal(missing.inProgress.text, 'Não passou');
  assert.equal(missing.productionOk.missing, true);
  const started = jira.overtimeFacts({
    fields: { created: '2026-12-02T08:00:00.000-0300' },
    changelog: {
      histories: [{ created: '2026-12-02T12:00:00.000-0300', items: [{ field: 'status', fromString: 'IN PROGRESS', toString: 'Done' }] }]
    }
  });
  assert.equal(started.inProgress.text, '02/12/2026, 08:00');
  const report = jira.overtimeReport(typed, {
    'LC-1': { issue },
    'LC-2': { error: 'falhou' },
    'LC-3': { issue: missing && { fields: { created: '2026-12-03T10:00:00.000-0300' }, changelog: { histories: [] } } }
  });
  assert.deepEqual(report.groups.map(group => group.sub), ['Chile', 'Peru']);
  assert.equal(report.groups[0].tickets.length, 2);
  assert.equal(report.groups[0].tickets[0].campaign, 'Black');
  assert.equal(report.groups[0].tickets[0].start, '18:00');
  assert.equal(report.groups[0].tickets[0].inProgress.text, '02/12/2026, 11:00');
  assert.equal(report.groups[0].tickets[1].error, 'falhou');
  assert.equal(report.groups[0].tickets[1].inProgress.text, 'Não passou');
}

async function testOvertimeSearch() {
  const saved = { JIRA_URL: process.env.JIRA_URL, BEARER_TOKEN: process.env.BEARER_TOKEN };
  const token = 'local-test-token';
  process.env.JIRA_URL = 'http://jira.example/jira';
  process.env.BEARER_TOKEN = token;
  const calls = [];
  const fetchImpl = async (url, options) => {
    const href = String(url);
    calls.push({ url: href, method: options.method, body: options.body || '' });
    if (options.method === 'POST') throw new Error('busca JQL inesperada');
    const key = decodeURIComponent(href.split('/issue/')[1].split('?')[0]);
    if (href.includes('expand=names')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          key,
          fields: { summary: `Portal ${token}`, created: '2026-12-02T09:15:00.000-0300', status: { name: 'Done' } }
        })
      };
    }
    if (href.includes('expand=changelog')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          key,
          fields: { created: '2026-12-02T09:15:00.000-0300' },
          changelog: {
            histories: key === 'LC-1' ? [{
              created: '2026-12-02T11:00:00.000-0300',
              items: [{ field: 'status', fromString: 'New', toString: 'IN PROGRESS' }]
            }] : []
          }
        })
      };
    }
    throw new Error(`caminho inesperado ${options.method} ${url}`);
  };
  const { app, port } = await listen(server.createHandler({ fetchImpl, metricsPath: EMPTY_METRICS }));
  try {
    const missing = await requestOnce(port, 'GET', '/api/jira/overtime');
    assert.equal(missing.status, 405);
    const empty = await requestOnce(port, 'POST', '/api/jira/overtime', JSON.stringify({ text: '' }));
    assert.equal(empty.status, 400);
    assert.equal(calls.length, 0);
    const sheet = [
      'Day requested\tSub\tCampaign\tStart Time BRT\tend time BRT\ttickets trabalhados',
      '02/12/2026\tChile\tBlack\t18:00\t22:00\tLC-1'
    ].join('\n');
    const done = await requestOnce(port, 'POST', '/api/jira/overtime', JSON.stringify({ text: sheet }));
    assert.equal(done.status, 200);
    assert.equal(done.body.includes(token), false);
    assert.equal(done.body.includes('DURING'), false);
    const data = JSON.parse(done.body);
    assert.equal(data.groups[0].sub, 'Chile');
    assert.equal(data.groups[0].tickets[0].key, 'LC-1');
    assert.equal(data.groups[0].tickets[0].campaign, 'Black');
    assert.equal(data.groups[0].tickets[0].start, '18:00');
    assert.equal(data.groups[0].tickets[0].end, '22:00');
    assert.equal(data.groups[0].tickets[0].created.text, '02/12/2026, 09:15');
    assert.equal(data.groups[0].tickets[0].inProgress.text, '02/12/2026, 11:00');
    assert.equal(data.groups[0].tickets[0].productionOk.text, 'Não passou');
    assert.equal(calls.filter(call => call.method === 'POST').length, 0);
    assert.equal(calls.filter(call => call.url.includes('expand=changelog')).length, 1);
    assert.equal(calls.filter(call => call.url.includes('fields=*all')).length, 1);
    const urls = [
      'https://jira.sec.samsung.net/browse/LC-54158',
      'https://jira.sec.samsung.net/browse/MXME-7089',
      'CBME-5208'
    ].join('\n');
    const multiline = jira.parseOvertimeSheet([
      'Day requested\tSub\tCampaing\tStart Time (BRT)\tEnd Time (BRT)\tTickets trabalhados',
      `02/12/2026\tChile\tBlack\t18:00\t22:00\t"${urls}"`,
      '\tMexico\tVerao\t19:00\t21:00\tLC-9'
    ].join('\n'));
    const before = calls.length;
    const fromRows = await requestOnce(port, 'POST', '/api/jira/overtime', JSON.stringify({ rows: multiline.rows }));
    assert.equal(fromRows.status, 200);
    const added = calls.slice(before);
    assert.equal(added.filter(call => call.method === 'POST').length, 0);
    assert.equal(added.filter(call => call.body && call.body.includes('DURING')).length, 0);
    const looked = added.map(call => decodeURIComponent(String(call.url).split('/issue/')[1].split('?')[0]));
    assert.deepEqual([...new Set(looked)], ['LC-54158', 'MXME-7089', 'CBME-5208', 'LC-9']);
    const grouped = JSON.parse(fromRows.body);
    assert.equal(grouped.groups[0].sub, 'Chile');
    assert.deepEqual(grouped.groups[0].tickets.map(ticket => ticket.key), ['LC-54158', 'MXME-7089', 'CBME-5208']);
    assert.equal(grouped.groups[0].tickets[0].day, '02/12/2026');
    assert.equal(grouped.groups[1].sub, 'Mexico');
    assert.equal(grouped.groups[1].tickets[0].day, '02/12/2026');
    assert.equal(grouped.groups[1].tickets[0].key, 'LC-9');
  } finally {
    await new Promise(resolve => app.close(resolve));
    ['JIRA_URL', 'BEARER_TOKEN'].forEach(key => {
      if (saved[key] == null) delete process.env[key];
      else process.env[key] = saved[key];
    });
  }
}

function testOvertimeShiftCounts() {
  const ticket = (key, day, start, end, created, production, moves) => ({
    key,
    day,
    start,
    end,
    created: created ? { at: created, missing: false } : { at: '', missing: true },
    productionOk: production ? { at: production, missing: false } : { at: '', missing: true },
    moves: Array.isArray(moves) ? moves : []
  });
  const windows = jira.overtimeShiftCounts([
    ticket('LC-A', '02/12/2026', '16:00', '21:00', '2026-12-02T02:00:00-03:00', '', ['2026-12-02T02:10:00-03:00']),
    ticket('lc-a', '02/12/2026', '01:00', '03:15', '2026-12-02T12:00:00-03:00', '2026-12-02T18:00:00-03:00', ['2026-12-02T17:00:00-03:00']),
    ticket('LC-B', '02/12/2026', '01:00', '03:15', '2026-12-02T10:00:00-03:00', '2026-12-02T18:00:00-03:00', ['2026-12-02T17:00:00-03:00']),
    ticket('LC-C', '02/12/2026', '01:00', '03:15', '2026-12-02T00:30:00-03:00', '2026-12-02T22:30:00-03:00', ['2026-12-02T17:00:00-03:00']),
    ticket('LC-D', '02/12/2026', '16:00', '21:00', '2026-12-02T12:00:00-03:00', '', []),
    ticket('LC-F', '02/12/2026', '16:00', '21:00', '2026-12-02T00:10:00-03:00', '2026-12-02T00:20:00-03:00', ['2026-12-02T00:20:00-03:00']),
    ticket('LC-E', '03/12/2026', '09:00', '12:00', '2026-12-03T10:00:00-03:00', '', ['2026-12-03T10:30:00-03:00'])
  ]);
  assert.equal(windows.length, 2);
  assert.equal(windows[0].day, '02/12/2026');
  assert.equal(windows[0].hours, '01:00–03:15, 16:00–21:00');
  assert.deepEqual(windows[0].opened, { inside: 3, before: 1 });
  assert.equal(windows[0].opened.inside + windows[0].opened.before, windows[0].worked);
  assert.equal(windows[0].closed.inside, 1);
  assert.equal(windows[0].closed.after, 1);
  assert.deepEqual([windows[1].day, windows[1].hours], ['03/12/2026', '09:00–12:00']);
  assert.equal(windows[1].opened.inside + windows[1].opened.before, windows[1].worked);
  const issue = {
    fields: { created: '2026-12-02T19:30:00.000-0300' },
    changelog: {
      histories: [{
        created: '2026-12-02T20:00:00.000-0300',
        items: [{ field: 'status', fromString: 'In Progress', toString: 'PRODUCTION OK' }]
      }]
    }
  };
  const report = jira.overtimeReport([
    { key: 'LC-1', day: '02/12/2026', sub: 'Chile', campaign: 'Black', start: '18:00', end: '22:00' },
    { key: 'LC-1', day: '02/12/2026', sub: 'Chile', campaign: 'Outra', start: '22:00', end: '02:00' }
  ], { 'LC-1': { issue } });
  assert.equal(report.groups[0].tickets.length, 2);
  assert.equal(report.groups[0].tickets[1].campaign, 'Outra');
  assert.equal(report.groups[0].tickets[1].start, '22:00');
  assert.equal(report.groups[0].windows.length, 1);
  assert.deepEqual(report.groups[0].windows[0], {
    day: '02/12/2026',
    hours: '18:00–22:00, 22:00–02:00',
    opened: { inside: 1, before: 0 },
    closed: { inside: 1, after: 0 },
    worked: 1
  });
  assert.equal(report.groups[0].windows[0].opened.inside + report.groups[0].windows[0].opened.before, report.groups[0].windows[0].worked);
}

async function main() {
  await testJql();
  testEmptyUserSearch();
  testIssueTypeFilter();
  await testWindowsAndMoves();
  await testPaging();
  await testHttp();
  await testSavedDays();
  await testIssueLookup();
  await testDayByDay();
  await testClarificationGroups();
  await testClarificationSearch();
  await testSubsReport();
  testSubsClarificationColumn();
  testSubsSamePeriodCounts();
  testSubsCreationHourBand();
  testSubsDetailSkipsOtherDay();
  testSubsWeekdayHourMatch();
  testSubsLead();
  await testSubsSearch();
  testBrowseRows();
  testBrowseRedone();
  testBrowseRedoneField();
  testSubsRedone();
  testSubsShare();
  testAllSubsDetail();
  testBrowseDates();
  await testBrowseSearch();
  testOvertimeSheet();
  testOvertimeShiftCounts();
  await testOvertimeSearch();
  testSources();
  console.log('jira search tests ok');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
