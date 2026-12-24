const $ = (id) => document.getElementById(id);
const escape = (text) =>
  String(text ?? '').replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        char
      ],
  );
let source;
let selected = [];
let loadedSuite = '';
let plan;
let busy = false;
let planning = 0;
let lastLog = '';
let currentRun;
let latestRun;
let firstRunState = true;
let hiddenRunId;
let resultFilter = 'ALL';
let causeFilter = '';
let resultOpen = new Map();
let wasActive = false;
const PAGE_TITLE = document.title;
const NOT_DONE = [
  'SKIPPED',
  'INTERRUPTED',
  'NOT_RUN',
  'INCOMPLETE',
  'PENDING',
  'UNKNOWN',
];
const FILTERS = {
  ALL: () => true,
  FAILED: (item) => item.status === 'FAILED',
  PASSED: (item) => item.status === 'PASSED',
  QUEUED: (item) => item.status === 'QUEUED',
  NOT_DONE: (item) => NOT_DONE.includes(item.status),
};
const FILTER_COUNT = {
  ALL: 'count-all',
  FAILED: 'count-failed',
  PASSED: 'count-passed',
  QUEUED: 'count-queued',
  NOT_DONE: 'count-not-done',
};
const firstReason = (item) =>
  item.error
    ? (item.reasons?.[0] ?? item.error.split('\n')[0]) ||
      'Failed without an error message'
    : '';
function duration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60)
    return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}
const resultSignature = new Map();
const folderLabel = (folder) => {
  const label = folder.replaceAll('-', ' ');
  return label.charAt(0).toUpperCase() + label.slice(1);
};
const featureLabel = (file) => folderLabel(file.split('/').slice(-2, -1)[0]);
const STATUS_LABEL = {
  QUEUED: 'QUEUED',
  RUNNING: 'RUNNING',
  PENDING: 'WAITING',
  PASSED: 'PASSED',
  FAILED: 'FAILED',
  SKIPPED: 'SKIPPED',
  UNDEFINED: 'UNDEFINED',
  AMBIGUOUS: 'AMBIGUOUS',
  INTERRUPTED: 'INTERRUPTED',
  NOT_RUN: 'NOT RUN',
  INCOMPLETE: 'INCOMPLETE',
};
const statusLabel = (status) => STATUS_LABEL[status] ?? status;
const selectionHistory = [];
let savedDraft;
let polling = false;
let connected = false;
let stale = false;
let runReview;
let reviewTimer;
let lastRunDraft;

function storageKey() {
  return `demoqa-ui-draft:${source.root}`;
}

function rememberSelection() {
  selectionHistory.push([...selected]);
  if (selectionHistory.length > 30) selectionHistory.shift();
}

function persistSelection() {
  try {
    localStorage.setItem(storageKey(), JSON.stringify(selected));
  } catch {
    notice(
      'The selection stays for this session only. This browser does not allow saving it.',
    );
  }
}

function selectionChanged() {
  plan = undefined;
  savedDraft = undefined;
  $('draft-banner').hidden = true;
  persistSelection();
  renderFeatures();
  void updatePlan();
}

function readDraft() {
  try {
    const ids = JSON.parse(localStorage.getItem(storageKey()) || '[]');
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string'))
      return;
    savedDraft = [...new Set(ids)];
    $('draft-banner').hidden = !savedDraft.length;
    $('draft-text').textContent =
      `${savedDraft.length} selected test${savedDraft.length === 1 ? '' : 's'} from your last session can be restored. Check them again before running.`;
  } catch {}
}

function notice(text, error = false) {
  $('notice').textContent = text;
  $('notice').classList.toggle('error', error);
}

async function api(path, input) {
  const response = await fetch(
    `/api/${path}`,
    input === undefined
      ? {}
      : {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Runner-Token': source.token,
          },
          body: JSON.stringify(input),
        },
  );
  const value = await response.json().catch(() => ({}));
  if (!response.ok)
    throw Object.assign(new Error(value.error ?? 'The request failed.'), {
      status: response.status,
      code: value.code,
    });
  return value;
}

function filtered() {
  const words = $('search')
    .value.trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const file = $('feature-filter').value;
  return source.cases.filter((item) => {
    const text =
      `${item.code} ${item.name} ${item.file} ${item.tags.join(' ')}`.toLowerCase();
    return (
      words.every((word) => text.includes(word)) &&
      (!file || item.file === file) &&
      (!$('selected-only').checked || selected.includes(item.id))
    );
  });
}

function renderFeatures() {
  const focused = document.activeElement;
  const focusId = focused?.dataset.id;
  const focusFeature = focused?.dataset.feature;
  const open = new Set(
    [...document.querySelectorAll('.feature[open]')].map(
      (item) => item.dataset.file,
    ),
  );
  const list = filtered();
  for (const button of $('feature-navigation').querySelectorAll('button')) {
    button.setAttribute(
      'aria-pressed',
      String(button.dataset.featureFilter === $('feature-filter').value),
    );
  }
  const files = [...new Set(list.map((item) => item.file))];
  $('filter-summary').textContent =
    `${files.length} feature${files.length === 1 ? '' : 's'} shown`;
  $('select-visible').disabled = busy || !list.length;
  $('select-visible').textContent = list.length
    ? `Select ${plural(list.length, 'shown test')}`
    : 'Select shown tests';
  $('clear-selection').disabled = busy || !selected.length;
  $('catalog-count').textContent =
    `${list.length} / ${source.cases.length} tests`;
  $('features').innerHTML = files.length
    ? files
        .map((file) => {
          const cases = list.filter((item) => item.file === file);
          const checked = cases.every((item) => selected.includes(item.id));
          return `<details class="feature" data-file="${escape(file)}" ${open.has(file) || $('feature-filter').value === file ? 'open' : ''}>
      <summary><span class="feature-title">${escape(featureLabel(file))}</span> <span class="feature-count">${cases.length} test${cases.length === 1 ? '' : 's'}${cases.some((item) => selected.includes(item.id)) ? ` · ${cases.filter((item) => selected.includes(item.id)).length} selected` : ''}</span><span class="file">${escape(file)}</span></summary>
      <label class="feature-all"><input type="checkbox" data-feature="${escape(file)}" ${checked ? 'checked' : ''} ${busy ? 'disabled' : ''}/>Select all tests in this feature</label>
      ${cases.map((item) => `<div class="case-entry"><label class="case-row"><input type="checkbox" data-id="${escape(item.id)}" ${selected.includes(item.id) ? 'checked' : ''} ${busy ? 'disabled' : ''}/><span><span class="case-code">${escape(item.code || `Line ${item.line}`)}</span><span class="case-name">${escape(item.name)}</span><span class="case-group">Line ${item.line}</span></span></label><button class="preview-button" type="button" data-preview="${escape(item.id)}" aria-label="Show the steps of ${escape(item.code || item.name)}">Steps</button></div>`).join('')}
    </details>`;
        })
        .join('')
    : `<p class="hint">${source.cases.length ? 'No tests match. Change the search or press Reset filters.' : 'This workspace has no scenarios yet. Add a .feature file, then reload the catalog.'}</p>`;
  for (const input of $('features').querySelectorAll('[data-feature]')) {
    const items = list.filter((item) => item.file === input.dataset.feature);
    input.indeterminate =
      items.some((item) => selected.includes(item.id)) &&
      !items.every((item) => selected.includes(item.id));
  }
  if (focusId)
    document
      .querySelector(`input[data-id="${CSS.escape(focusId)}"]`)
      ?.focus({ preventScroll: true });
  if (focusFeature)
    document
      .querySelector(`input[data-feature="${CSS.escape(focusFeature)}"]`)
      ?.focus({ preventScroll: true });
}

function renderSelection() {
  $('selection-count').textContent = `${selected.length} selected`;
  const byId = new Map(source.cases.map((item) => [item.id, item]));
  $('chosen').innerHTML = selected.length
    ? selected
        .map((id, index) => {
          const item = byId.get(id);
          return `<li class="chosen-row"><p><strong>${index + 1}. ${escape(item?.code ?? 'Not found')}</strong> ${escape(item?.name ?? id)}</p><div class="move"><button type="button" data-move="${index}" data-direction="-1" ${index === 0 || busy ? 'disabled' : ''} aria-label="Move ${escape(item?.code ?? id)} up">Up</button><button type="button" data-move="${index}" data-direction="1" ${index === selected.length - 1 || busy ? 'disabled' : ''} aria-label="Move ${escape(item?.code ?? id)} down">Down</button><button type="button" data-remove="${escape(id)}" ${busy ? 'disabled' : ''} aria-label="Remove ${escape(item?.code ?? id)}">Remove</button></div></li>`;
        })
        .join('')
    : '<li class="hint">Nothing selected yet. Check tests to build a run or a suite.</li>';
  $('save-suite').disabled = !selected.length || busy;
  $('suite-edit').hidden = !selected.length && !loadedSuite;
  $('delete-suite').disabled = !loadedSuite || busy;
  $('load-suite').disabled = busy || !$('suite-select').value;
  $('undo-selection').disabled = !selectionHistory.length || busy;
  syncChosenScrollHint();
}

function syncChosenScrollHint() {
  const overflow = $('chosen').scrollHeight > $('chosen').clientHeight + 1;
  $('chosen-scroll-hint').hidden = !overflow;
  if (overflow)
    $('chosen').setAttribute('aria-describedby', 'chosen-scroll-hint');
  else $('chosen').removeAttribute('aria-describedby');
}
window.addEventListener('resize', syncChosenScrollHint);

function clearSuiteError() {
  $('suite-name').removeAttribute('aria-invalid');
  $('suite-error').hidden = true;
}

function renderSuites() {
  const value = $('suite-select').value;
  $('suite-select').innerHTML =
    '<option value="">New suite</option>' +
    source.suites
      .map(
        (item) =>
          `<option value="${escape(item.id)}">${escape(item.name)} (${item.ids.length}${item.missing.length ? `, ${item.missing.length} unavailable` : ''})</option>`,
      )
      .join('');
  $('suite-select').value = source.suites.some((item) => item.id === value)
    ? value
    : '';
}

async function updatePlan() {
  const version = ++planning;
  plan = undefined;
  $('run').disabled = true;
  $('copy-plan').disabled = true;
  renderSelection();
  if (!selected.length) {
    $('plan-summary').textContent = 'Pick tests from the feature list.';
    return;
  }
  $('plan-summary').textContent = 'Checking the run order…';
  try {
    const result = await api('plan', { ids: selected });
    if (version !== planning) return;
    plan = result;
    $('plan-summary').textContent = planSummary(plan);
    renderFeatures();
    $('run').disabled = busy || !connected || stale;
  } catch (error) {
    if (version === planning) {
      $('plan-summary').textContent = error.message;
      notice(error.message, true);
    }
  }
}

function planSummary(value) {
  return `${plural(value.cases.length, 'test')} in the run plan.`;
}

function choose(ids, checked) {
  if (busy) return;
  rememberSelection();
  selected = checked
    ? [...new Set([...selected, ...ids])]
    : selected.filter((id) => !ids.includes(id));
  selectionChanged();
}

function setBusy(value) {
  if (busy === value) return;
  busy = value;
  for (const id of [
    'select-visible',
    'clear-selection',
    'suite-select',
    'suite-name',
    'load-suite',
    'restore-draft',
    'discard-draft',
  ])
    $(id).disabled = busy;
  $('run').disabled = busy || !plan || !connected || stale;
  renderFeatures();
  renderSelection();
  cycleControls();
  reviewControls();
}

function codeLink(location, prefix = '') {
  if (!location) return '';
  const label = `${prefix}${location.label}`;
  return location.available
    ? `<a class="code-link" data-source="${escape(JSON.stringify(location))}" href="${escape(location.href)}" data-tip="Open this line in VS Code">${escape(label)} <span aria-hidden="true">↗</span></a>`
    : `<span class="code-missing">${escape(label)} (file no longer exists)</span>`;
}

function technical(message, links = []) {
  if (!message) return '';
  return `<details class="technical"><summary>Technical details</summary><pre>${escape(message)}</pre>${[...new Map(links.map((link) => [link.href, link])).values()].map((link) => codeLink(link, 'Code: ')).join('')}</details>`;
}

function failureReasons(reasons, message) {
  const list = reasons?.length
    ? reasons
    : [message?.split('\n')[0] || 'Failed without an error message'];
  return `<ul class="failure-reasons">${list.map((reason) => `<li>${escape(reason)}</li>`).join('')}</ul>`;
}

function processLog(state) {
  const query = $('log-search').value.trim().toLowerCase();
  const signature = JSON.stringify([state.log, state.logLinks, query]);
  if (signature === lastLog) return;
  lastLog = signature;
  const text = state.log || 'The log appears when a run starts.';
  const log = $('log');
  if (query) {
    const lines = (state.log || '')
      .split('\n')
      .filter((line) => line.toLowerCase().includes(query));
    log.textContent = lines.length
      ? lines.join('\n')
      : 'No log lines match. Change the search.';
    $('log-count').textContent =
      `${lines.length} matching line${lines.length === 1 ? '' : 's'}. Clear the search to see the full log.`;
    return;
  }
  $('log-count').textContent = state.log
    ? 'Showing the process log, up to the last 50,000 characters.'
    : 'The log is available after a run starts.';
  const following = log.scrollHeight - log.clientHeight - log.scrollTop < 24;
  let offset = 0;
  let html = '';
  for (const entry of state.logLinks ?? []) {
    html += escape(text.slice(offset, entry.start)) + codeLink(entry.location);
    offset = entry.end;
  }
  log.innerHTML = html + escape(text.slice(offset));
  if (following) log.scrollTop = log.scrollHeight;
}

function codeLinks(links, limit) {
  const unique = [...new Map(links.map((link) => [link.href, link])).values()];
  const core = (link) => link.file.startsWith('src/core/');
  return [...unique.filter((link) => !core(link)), ...unique.filter(core)]
    .slice(0, limit)
    .map((link) => codeLink(link, 'Code: '))
    .join('');
}

function shotUrl(run, index, n) {
  return `/api/screenshot?run=${encodeURIComponent(run)}&case=${index}&n=${n}`;
}

function shotCaption(item, shot) {
  const where =
    shot.step >= 0
      ? `Step ${shot.step + 1}`
      : shot.failure
        ? 'At failure'
        : 'Hook';
  const label = shot.failure && shot.step < 0 ? '' : shot.name;
  return label ? `${where} · ${label}` : where;
}

function shotFigure(url, caption, alt, extra = '') {
  return `<figure class="shot ${extra}"><button type="button" class="shot-open" data-shot="${escape(url)}" data-caption="${escape(caption)}" aria-label="Enlarge: ${escape(alt)}"><img class="shot-img" src="${escape(url)}" alt="${escape(alt)}" loading="lazy" decoding="async" width="320" height="200" /></button><figcaption>${escape(caption)}</figcaption></figure>`;
}

function shotSections(item, info, index, run) {
  const shots = item.screenshots ?? [];
  if (!run || !shots.length) return { failure: '', gallery: '' };
  const code = info?.code || item.id;
  const failureIndex =
    item.status === 'FAILED'
      ? (() => {
          const marked = shots.findLastIndex((shot) => shot.failure);
          return marked >= 0 ? marked : shots.length - 1;
        })()
      : -1;
  const failure =
    failureIndex >= 0
      ? shotFigure(
          shotUrl(run, index, failureIndex),
          'Screen when the test failed',
          `Screen when ${code} failed`,
          'shot-failure',
        )
      : '';
  const gallery = `<details class="shots"><summary>Screenshots (${shots.length})</summary><div class="shot-grid">${shots
    .map((shot, n) =>
      shotFigure(
        shotUrl(run, index, n),
        shotCaption(item, shot),
        `${code}, ${shotCaption(item, shot)}`,
      ),
    )
    .join('')}</div></details>`;
  return { failure, gallery };
}

function resultRow(item, info, index, run) {
  const shots = shotSections(item, info, index, run);
  const failedSteps = item.steps.filter((step) => step.message);
  const hookError =
    item.error && !failedSteps.some((step) => step.message === item.error);
  const open =
    resultOpen.get(item.id) ?? ['RUNNING', 'FAILED'].includes(item.status);
  const reason = firstReason(item);
  const took = duration(item.duration);
  return `<details class="result" data-status="${escape(item.status)}" data-id="${escape(item.id)}" ${open ? 'open' : ''}>
          <summary><span class="status" data-status="${escape(item.status)}">${escape(statusLabel(item.status))}</span> <strong>${escape(info?.code || item.id)}</strong> ${escape(info?.name)}${took ? `<span class="result-time" title="Time this test took">${took}</span>` : ''}${reason ? `<span class="result-reason">${escape(reason)}</span>` : ''}
    ${window.knownMark(item.known, document.documentElement.lang)}</summary>
          <div class="result-meta"><p>Tags: ${escape(info?.tags?.join(' ') || 'No tags')}</p>${codeLink(item.scenario, 'Scenario: ')}</div>
          ${
            item.error
              ? `<section class="failure-summary" aria-label="Why it failed"><div class="failure-body"><div><strong>Why it failed</strong>${failureReasons(item.reasons, item.error)}${codeLinks(item.links ?? [], 3)}</div>${shots.failure}</div></section>`
              : ''
          }
          ${shots.gallery}
          <ol>${item.steps.map((step) => `<li class="step"><span class="status" data-status="${escape(step.status)}">${escape(statusLabel(step.status))}</span>${escape(step.text)}${step.message ? `${step.message !== item.error ? failureReasons(step.reasons, step.message) : ''}${technical(step.message, step.links)}` : ''}</li>`).join('')}</ol>
          ${hookError ? `<p class="error-text">Hook or scenario check failed</p>${technical(item.error, item.links)}` : ''}
        </details>`;
}

const RESULT_PAGE = 100;
let resultLimit = RESULT_PAGE;
let resultQuery = '';
const GROUP_ORDER = ['defect', 'check', 'known', 'environment'];
const MOVE_GROUPS = ['defect', 'check', 'environment'];
const GROUP_LABEL = {
  defect: 'Possible defect',
  check: 'Unverified',
  known: 'Known defect',
  environment: 'Environment issue',
};
const SEVERITY_LABEL = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
};
const DEFAULT_PRIORITY = {
  critical: 'P0',
  high: 'P0',
  medium: 'P1',
  low: 'P2',
};
const GROUP_HELP = {
  defect:
    'The result differs from the expected value. Check it by hand before you report it.',
  environment:
    'Network failure, a server error, or a closed browser. Not a defect by itself.',
  check:
    'Element not found or timeout. Usually a locator or flow problem in the automation.',
  known: 'Matches a known defect in tools/report/known-defects.json.',
};
const causeLabel = (cause) =>
  cause.element ? `${cause.title} · ${cause.element}` : cause.title;
const shortTitle = (text, max = 90) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

function causeMembers(state, filter) {
  const triage = state.triage;
  if (!triage || !filter) return undefined;
  const cause = triage.causes.find((item) => item.id === filter);
  return cause ? new Set(cause.keys) : undefined;
}

function shownResults(state) {
  const members = causeMembers(state, causeFilter);
  const byId = new Map(
    (state.plan?.cases ?? []).map((item) => [item.id, item]),
  );
  const query = resultQuery.trim().toLowerCase();
  return state.cases
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => {
      if (members) return members.has(item.id);
      if (!(FILTERS[resultFilter] ?? FILTERS.ALL)(item)) return false;
      if (!query) return true;
      const info = byId.get(item.id);
      return [info?.code, info?.name, item.id].some((value) =>
        String(value ?? '')
          .toLowerCase()
          .includes(query),
      );
    });
}

function renderResults(state, shown = shownResults(state)) {
  const results = $('results');
  const byId = new Map(
    (state.plan?.cases ?? []).map((item) => [item.id, item]),
  );
  const visible = shown.slice(0, resultLimit);
  const rows = new Map(
    [...results.querySelectorAll(':scope > .result')].map((row) => [
      row.dataset.id,
      row,
    ]),
  );
  const ids = new Set(visible.map(({ item }) => item.id));
  for (const [id, row] of rows)
    if (!ids.has(id)) {
      row.remove();
      resultSignature.delete(id);
    }
  let previous = null;
  for (const { item, index } of visible) {
    const info = byId.get(item.id);
    const signature = JSON.stringify([item, info, index, state.id]);
    let row = rows.get(item.id);
    if (!row || resultSignature.get(item.id) !== signature) {
      const template = document.createElement('template');
      template.innerHTML = resultRow(item, info, index, state.id);
      const next = template.content.firstElementChild;
      if (row) {
        const technicalOpen = [
          ...row.querySelectorAll('.technical, .shots'),
        ].map((detail) => detail.open);
        next
          .querySelectorAll('.technical, .shots')
          .forEach((detail, index) => (detail.open = !!technicalOpen[index]));
        const focused = row.contains(document.activeElement);
        row.replaceWith(next);
        if (focused)
          next.querySelector('summary').focus({ preventScroll: true });
      }
      row = next;
      resultSignature.set(item.id, signature);
    }
    const expected = previous
      ? previous.nextElementSibling
      : results.firstElementChild;
    if (row !== expected) results.insertBefore(row, expected);
    previous = row;
  }
  const more = shown.length - visible.length;
  $('results-more').hidden = more <= 0;
  $('results-more').textContent =
    `Show ${Math.min(more, RESULT_PAGE)} more (${visible.length} of ${shown.length} shown)`;
}

function filterResults() {
  if (!currentRun) return;
  const shown = shownResults(currentRun);
  renderResults(currentRun, shown);
  $('result-empty').hidden = shown.length > 0;
  $('result-empty').textContent = currentRun.cases.length
    ? resultQuery.trim()
      ? 'No test in this run matches the search.'
      : 'No tests with this status in the last run.'
    : 'Results show up here after you run tests.';
  for (const button of document.querySelectorAll('[data-result-filter]')) {
    const key = button.dataset.resultFilter;
    const count = currentRun.cases.filter(FILTERS[key]).length;
    $(FILTER_COUNT[key]).textContent = count;
    button.hidden = key !== 'ALL' && !count && key !== resultFilter;
    button.setAttribute(
      'aria-pressed',
      String(key === resultFilter && !causeFilter),
    );
  }
  for (const button of document.querySelectorAll('[data-show-cause]'))
    button.setAttribute(
      'aria-pressed',
      String(button.dataset.showCause === causeFilter),
    );
}

function causeCard(state, cause, info, group, caseMarks) {
  const codes = cause.keys.map((key) => info.get(key)?.code || key);
  const options = MOVE_GROUPS.concat(group === 'known' ? ['known'] : [])
    .map(
      (value) =>
        `<option value="${value}"${value === group ? ' selected' : ''}>${escape(GROUP_LABEL[value])}</option>`,
    )
    .join('');
  const id = escape(cause.id);
  const choices = (values, labels, current) =>
    values
      .map(
        (value) =>
          `<option value="${value}"${value === current ? ' selected' : ''}>${escape(labels[value] ?? value)}</option>`,
      )
      .join('');
  const rated = group === 'defect' && cause.severity;
  const rating = rated
    ? `<div class="cause-rating">
        <span class="rating-field"><label for="severity-${id}">Severity</label>
        <select id="severity-${id}" data-rate-cause="${id}" data-field="severity" data-tip="Impact on the system. Set automatically to Low for text, label, or format checks and Medium for other checks. Raise it when a main flow is blocked or data is wrong.">${choices(Object.keys(SEVERITY_LABEL), SEVERITY_LABEL, cause.severity)}</select></span>
        <span class="rating-field"><label for="priority-${id}">Priority</label>
        <select id="priority-${id}" data-rate-cause="${id}" data-field="priority" data-tip="How soon it must be fixed. Follows the severity until you pick one: Critical and High are P0, Medium is P1, Low is P2.">${choices(['P0', 'P1', 'P2'], {}, cause.priority)}</select></span>
      </div>`
    : '';
  return `<li class="cause-card" data-group="${group}">
    ${cause.shot ? `<button type="button" class="cause-shot shot-open" data-shot="${escape(cause.shot)}" data-caption="${escape(shortTitle(causeLabel(cause)))}" aria-label="Enlarge the screenshot of ${escape(codes[0] ?? '')}"><img class="shot-img" src="${escape(cause.shot)}" alt="Screen when ${escape(codes[0] ?? '')} failed" loading="lazy" decoding="async" width="160" height="100" /></button>` : '<span class="cause-shot cause-noshot">No screenshot</span>'}
    <div class="cause-main">
      ${[
        ...new Map(
          cause.keys
            .map((key) => caseMarks.get(key))
            .filter(Boolean)
            .map((mark) => [`${mark.kind}:${mark.defect}`, mark]),
        ).values(),
      ]
        .map((mark) => window.knownMark(mark, document.documentElement.lang))
        .join(' ')}
      <p class="cause-title">${rated ? `<span class="severity-badge" data-severity="${cause.severity}">${SEVERITY_LABEL[cause.severity]} · ${cause.priority}</span> ` : ''}<span class="cause-count">${cause.keys.length}×</span> <span title="${escape(causeLabel(cause))}">${escape(shortTitle(causeLabel(cause)))}</span></p>
      <details class="cause-codes"><summary>${cause.keys.length} test${cause.keys.length === 1 ? '' : 's'}</summary><p>${escape(codes.join(', '))}</p></details>
      <div class="cause-actions">
        <button type="button" data-rerun-cause="${escape(cause.id)}" data-tip="Run ${cause.keys.length === 1 ? 'this test' : `these ${cause.keys.length} tests`} again. You review the plan first.">Rerun ${plural(cause.keys.length, 'test')}</button>
        <button type="button" data-show-cause="${escape(cause.id)}" aria-pressed="false" data-tip="Show only these tests in the list below. Pick it again to show every test.">Show tests</button>
        <label class="cause-group-label" for="group-${escape(cause.id)}">Group</label>
        <select id="group-${escape(cause.id)}" data-move-cause="${escape(cause.id)}" data-tip="Move this cause when the automatic group is wrong. Saved to tools/report/triage-rules.json, also used by the HTML report.">${options}</select>
        ${cause.rule ? `<button type="button" data-reset-cause="${escape(cause.id)}" data-tip="Delete the saved rule for this cause and use its automatic group, severity, and priority again.">${cause.group === cause.autoGroup ? 'Use automatic rating' : `Back to ${escape(GROUP_LABEL[cause.autoGroup])}`}</button>` : ''}
      </div>
      ${rating}
      ${cause.rule ? `<p class="hint cause-rule">${cause.group === cause.autoGroup ? `Rated by a saved rule. Automatic severity: ${escape(SEVERITY_LABEL[cause.autoSeverity] ?? '')}.` : `Moved by a saved rule. Automatic group: ${escape(GROUP_LABEL[cause.autoGroup])}.`}</p>` : ''}
    </div>
  </li>`;
}

const CAUSES_SHOWN = 3;
const openCauseGroups = new Set();

function renderCauses(state) {
  const triage = state.triage;
  const failed = state.cases.filter(FILTERS.FAILED).length;
  if (causeFilter && !causeMembers(state, causeFilter)) causeFilter = '';
  const passed = state.cases.filter(FILTERS.PASSED).length;
  const caseMarks = new Map(
    state.cases
      .filter((item) => item.known)
      .map((item) => [item.id, item.known]),
  );
  const signature = JSON.stringify([
    triage,
    state.id,
    failed,
    passed,
    [...caseMarks],
  ]);
  $('causes').hidden = !triage || failed < 1;
  $('causes-summary').textContent =
    triage && failed >= 1
      ? `${triage.causes.length} cause${triage.causes.length === 1 ? '' : 's'} · ${plural(failed, 'test')}`
      : '';
  if ($('causes-list').dataset.signature === signature) return;
  $('causes-list').dataset.signature = signature;
  if (!triage) return;
  const info = new Map(
    (state.plan?.cases ?? []).map((item) => [item.id, item]),
  );
  $('causes-passed').textContent =
    `${passed} passed, ${failed} failed. Passed tests are only counted here; find them in the list below.`;
  const sections = GROUP_ORDER.map((group) => {
    const causes = triage.causes.filter((cause) => cause.group === group);
    const total = causes.reduce((sum, cause) => sum + cause.keys.length, 0);
    const top = causes.slice(0, CAUSES_SHOWN);
    const rest = causes.slice(CAUSES_SHOWN);
    if (!causes.length)
      return `<section class="cause-group" data-group="${group}" data-empty><h4><span>${escape(GROUP_LABEL[group])}</span> <span class="cause-group-count">None in this run</span></h4></section>`;
    const split = Object.keys(SEVERITY_LABEL)
      .map((level) => [
        level,
        causes
          .filter((cause) => cause.severity === level)
          .reduce((sum, cause) => sum + cause.keys.length, 0),
      ])
      .filter(([, count]) => count)
      .map(([level, count]) => `${SEVERITY_LABEL[level]} ${count}`)
      .join(' · ');
    return `<section class="cause-group" data-group="${group}"><h4><span>${escape(GROUP_LABEL[group])}</span> <span class="cause-group-count">${causes.length} cause${causes.length === 1 ? '' : 's'} · ${plural(total, 'test')}</span>${split ? `<span class="cause-group-severity">${split}</span>` : ''}</h4><p class="hint">${escape(GROUP_HELP[group])}</p><ul class="cause-list">${top.map((cause) => causeCard(state, cause, info, group, caseMarks)).join('')}</ul>${rest.length ? `<details class="cause-more" data-group-more="${group}"${openCauseGroups.has(group) ? ' open' : ''}><summary>${rest.length} more cause${rest.length === 1 ? '' : 's'} in this group</summary><ul class="cause-list">${rest.map((cause) => causeCard(state, cause, info, group, caseMarks)).join('')}</ul></details>` : ''}</section>`;
  });
  $('causes-list').innerHTML = sections.join('');
}

function renderTiming(state, active) {
  const finished = state.cases.filter((item) => Number.isFinite(item.duration));
  const remaining = state.cases.filter((item) =>
    ['QUEUED', 'RUNNING'].includes(item.status),
  ).length;
  const end = active ? Date.now() : state.finishedAt;
  const parts = [];
  if (state.startedAt && end)
    parts.push(
      `${active ? 'Running for' : 'Took'} ${duration(end - state.startedAt)}`,
    );
  if (active && remaining && finished.length >= 2) {
    const average =
      finished.reduce((sum, item) => sum + item.duration, 0) / finished.length;
    parts.push(
      `about ${duration(average * remaining)} left at ${duration(average)} per test so far`,
    );
  }
  $('run-timing').hidden = !parts.length;
  $('run-timing').textContent = parts.length ? `${parts.join(', ')}.` : '';

  const running = active
    ? state.cases.find((item) => item.status === 'RUNNING')
    : undefined;
  $('now-running').hidden = !running;
  if (running) {
    const info = state.plan?.cases.find((entry) => entry.id === running.id);
    $('now-running-test').textContent =
      `${info?.code || running.id}${info?.name ? ` · ${info.name}` : ''}`;
    const index = running.steps.findIndex((step) => step.status === 'RUNNING');
    const done = running.steps.filter((step) =>
      ['PASSED', 'FAILED', 'SKIPPED'].includes(step.status),
    ).length;
    $('now-running-step').textContent =
      index >= 0
        ? `Step ${index + 1} of ${running.steps.length}: ${running.steps[index].text}`
        : `${done} of ${running.steps.length} steps done`;
  }
}

let executionInView = true;
let runBar = { active: false, text: '' };
function renderRunBar() {
  $('run-bar').hidden = !runBar.active || executionInView;
  $('run-bar-text').textContent = runBar.text;
  $('run-bar-stop').disabled = $('stop').disabled;
}
new IntersectionObserver(([entry]) => {
  executionInView = entry.isIntersecting;
  renderRunBar();
}).observe($('execution'));
$('run-bar-stop').addEventListener('click', () => $('stop').click());

function renderTitle(state, active, failed, done) {
  runBar = {
    active,
    text: `Running: ${done}/${state.cases.length} tests done${failed ? `, ${failed} failed` : ''}`,
  };
  renderRunBar();
  if (!state.cases.length) {
    document.title = PAGE_TITLE;
    return;
  }
  const failText = failed ? ` · ${failed} failed` : '';
  document.title = active
    ? `${done}/${state.cases.length}${failText} · DemoQA Tests`
    : `${state.phase === 'stopped' ? 'Stopped' : 'Done'}${failText || ' · all passed'} · DemoQA Tests`;
}

function runStart(state) {
  if (state.startedAt) return new Date(state.startedAt);
  const stamp = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/.exec(
    state.id ?? '',
  );
  return stamp
    ? new Date(`${stamp[1]}T${stamp[2]}:${stamp[3]}:${stamp[4]}.${stamp[5]}Z`)
    : undefined;
}

function chatSummary(state) {
  const id = document.documentElement.lang === 'id';
  const say = (en, idText) => (id ? idText : en);
  const active = ['running', 'stopping', 'reporting'].includes(state.phase);
  const info = new Map(
    (state.plan?.cases ?? []).map((item) => [item.id, item]),
  );
  const count = (key, list = state.cases) => list.filter(FILTERS[key]).length;
  const total = state.cases.length;
  const started = runStart(state);
  const when = started
    ? started.toLocaleString(id ? 'id-ID' : undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    : '';
  const took =
    state.startedAt && state.finishedAt && !active
      ? say(
          `, took ${duration(state.finishedAt - state.startedAt)}`,
          `, ${duration(state.finishedAt - state.startedAt)}`,
        )
      : '';
  const parts = [
    say(`${count('PASSED')} passed`, `${count('PASSED')} lolos`),
    say(`${count('FAILED')} failed`, `${count('FAILED')} gagal`),
    count('NOT_DONE')
      ? say(
          `${count('NOT_DONE')} skipped or stopped`,
          `${count('NOT_DONE')} skip atau berhenti`,
        )
      : '',
    active
      ? say(
          `${count('RUNNING') + count('QUEUED')} still to run`,
          `${count('RUNNING') + count('QUEUED')} belum jalan`,
        )
      : '',
  ].filter(Boolean);
  const lines = [
    `${say('DemoQA test run', 'Run test DemoQA')}${when ? `, ${when}` : ''}${took}`,
    active
      ? say(
          'Status: still running, numbers will change.',
          'Status: masih berjalan, angka bisa berubah.',
        )
      : state.phase === 'stopped'
        ? say(
            'Status: stopped before the end.',
            'Status: dihentikan sebelum selesai.',
          )
        : state.phase === 'failed'
          ? say(
              'Status: the run process hit a problem.',
              'Status: proses run bermasalah.',
            )
          : say('Status: finished.', 'Status: selesai.'),
    `${total} ${say(total === 1 ? 'test' : 'tests', 'test')}: ${parts.join(', ')}.`,
  ];
  const triage = state.triage;
  if (triage?.causes.length) {
    const label = {
      defect: say('possible defect', 'calon defect'),
      check: say('unverified', 'belum terverifikasi'),
      known: say('known defect', 'defect diketahui'),
      environment: say('environment', 'lingkungan'),
    };
    const total = (groups) =>
      triage.causes
        .filter((cause) => groups.includes(cause.group))
        .reduce((sum, cause) => sum + cause.keys.length, 0);
    const groups = [
      [say('to triage', 'perlu triase'), total(['defect', 'check'])],
      [say('known defect', 'defect diketahui'), total(['known'])],
      [say('environment', 'lingkungan'), total(['environment'])],
    ].map(([name, n]) => `${name} ${n}`);
    lines.push('', `${say('Failures', 'Gagal')}: ${groups.join(', ')}.`);
    const rank = (cause) =>
      cause.group === 'check' ? 0 : GROUP_ORDER.indexOf(cause.group);
    const top = [...triage.causes].sort(
      (a, b) => rank(a) - rank(b) || b.keys.length - a.keys.length,
    );
    lines.push('', say('Top causes', 'Sebab teratas'));
    for (const cause of top.slice(0, 5)) {
      const codes = cause.keys.map((key) => info.get(key)?.code || key);
      lines.push(
        `- ${cause.keys.length}× [${label[cause.group]}${cause.known ? ` ${cause.known}` : cause.code ? ` ${cause.code}` : ''}] ${shortTitle(causeLabel(cause), 80)}`,
        `  ${codes.slice(0, 8).join(', ')}${codes.length > 8 ? say(` and ${codes.length - 8} more`, ` dan ${codes.length - 8} lainnya`) : ''}`,
      );
    }
    if (top.length > 5)
      lines.push(
        say(
          `and ${top.length - 5} other causes`,
          `dan ${top.length - 5} sebab lain`,
        ),
      );
  }
  return lines.join('\n');
}

const HEALTH_LETTER = { PASSED: '✓', FAILED: '✕' };

function age(time) {
  const minutes = Math.max(0, Math.round((Date.now() - time) / 60000));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

function healthBar(cell, counts) {
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0) || 1;
  for (const segment of cell.querySelectorAll('[data-segment]'))
    segment.style.width = `${(counts[segment.dataset.segment] / total) * 100}%`;
}

let regressionHistory;
let flakyPage = 0;
let healthCasePage = 0;
let historyVersion = 0;
let archiveBusy = false;
let cycleBusy = false;
let retentionPending = false;
const HEALTH_PAGE = 15;
const HISTORY_PERIOD_PRESETS = [1, 3, 7, 30];
let historyDays;
try {
  const saved = Number(localStorage.getItem('demoqa-runner-history-days'));
  if (Number.isInteger(saved) && saved >= 1 && saved <= 36500)
    historyDays = saved;
} catch {}

function historyPath(resource) {
  return historyDays === undefined
    ? resource
    : `${resource}?days=${historyDays}`;
}

const historyPeriodForm = $('history-period');
const historyPeriod = historyPeriodForm.elements.period;
function showHistoryPeriod(choice) {
  historyPeriod.value = choice;
  historyPeriodForm.querySelector('.history-period-custom').hidden =
    choice !== 'custom';
  historyPeriodForm.elements.days.disabled = choice !== 'custom';
  historyPeriodForm.elements.days.value = historyDays ?? 7;
}

function setHistoryPeriod(days, choice) {
  historyDays = days;
  showHistoryPeriod(choice);
  try {
    if (days === undefined)
      localStorage.removeItem('demoqa-runner-history-days');
    else localStorage.setItem('demoqa-runner-history-days', String(days));
  } catch {}
  flakyPage = 0;
  healthCasePage = 0;
  void loadHistory();
}

showHistoryPeriod(
  historyDays === undefined
    ? 'auto'
    : HISTORY_PERIOD_PRESETS.includes(historyDays)
      ? String(historyDays)
      : 'custom',
);
historyPeriod.addEventListener('change', () => {
  const choice = historyPeriod.value;
  if (choice === 'custom') {
    showHistoryPeriod(choice);
    historyPeriodForm.elements.days.focus();
    return;
  }
  setHistoryPeriod(choice === 'auto' ? undefined : Number(choice), choice);
});
historyPeriodForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (historyPeriod.value === 'custom')
    setHistoryPeriod(historyPeriodForm.elements.days.valueAsNumber, 'custom');
});

function renderCycleOverview() {
  if (!regressionHistory) return;
  $('cycle-overview').innerHTML = window.runOverview(
    regressionHistory.overview,
    document.documentElement.lang,
    'recent',
    regressionHistory.days,
  );
}

function cycleControls() {
  const active = regressionHistory?.active;
  const disabled = busy || cycleBusy || !regressionHistory;
  $('cycle-open').hidden = Boolean(active);
  $('cycle-open').disabled = disabled;
  $('cycle-close').hidden = !active;
  $('cycle-close').disabled = disabled;
  $('cycle-attach').disabled = disabled;
  $('cycle-unassigned').disabled = disabled;
  $('report-zip').disabled = busy || archiveBusy;
  for (const id of ['prune-days', 'prune-preview', 'prune-apply'])
    $(id).disabled = busy || archiveBusy || retentionPending;
  const picks = cyclePicks();
  $('cycle-pick').hidden = !active;
  $('cycle-pick-unrun').textContent =
    `Select not yet run (${picks.unrun.length})`;
  $('cycle-pick-unrun').disabled = busy || !connected || !picks.unrun.length;
  $('cycle-pick-failed').textContent =
    `Select failed in cycle (${picks.failed.length})`;
  $('cycle-pick-failed').disabled = busy || !connected || !picks.failed.length;
}

function renderCycle(history) {
  $('cycle-status').textContent = history.active
    ? 'Runs are recorded in the active cycle.'
    : 'No active regression cycle.';
  renderCycleOverview();
  const loose = history.unassigned;
  $('cycle-attach-form').hidden = !history.active || !loose.length;
  const current = $('cycle-unassigned').value;
  $('cycle-unassigned').innerHTML = loose
    .map(
      (run) =>
        `<option value="${escape(run.id)}">${escape(runStart(run).toLocaleString())} · ${plural(run.total, 'test')}</option>`,
    )
    .join('');
  if (loose.some((item) => item.id === current))
    $('cycle-unassigned').value = current;
  cycleControls();
}

function pageHealth(prefix, list, page, markup) {
  const index = Math.min(
    page,
    Math.max(0, Math.ceil(list.length / HEALTH_PAGE) - 1),
  );
  const start = index * HEALTH_PAGE;
  const stop = Math.min(start + HEALTH_PAGE, list.length);
  const target = prefix === 'flaky' ? 'flaky' : 'health-case-list';
  $(target).innerHTML = list.slice(start, stop).map(markup).join('');
  $(`${prefix}-prev`).disabled = index === 0;
  $(`${prefix}-next`).disabled = stop >= list.length;
  $(`${prefix}-page`).textContent = list.length
    ? `${start + 1} to ${stop} of ${list.length}`
    : 'No results in this period.';
  return index;
}

function renderHealth(history) {
  const runs = history.runs ?? [];
  const days = history.days ?? 7;
  const period = `${days} ${days === 1 ? 'day' : 'days'}`;
  $('health-subtitle').textContent = history.active
    ? history.days === undefined
      ? 'Results in the active cycle'
      : `Active cycle results from the last ${period}`
    : `Results from the last ${period}`;
  const hasFlakyHistory = Object.values(history.results).some(
    (items) => items.length > 1,
  );
  if (!runs.length && !history.active && !hasFlakyHistory) {
    $('health-content').hidden = true;
    $('health-status').hidden = false;
    $('health-status').classList.remove('error');
    $('health-status').textContent = 'No finished runs yet in this period.';
    return;
  }
  $('health-status').hidden = true;
  $('health-content').hidden = false;
  const scope = history.active && new Set(history.active.scope);
  const casesInScope = source.cases.filter(
    (item) => !scope || scope.has(item.historyId),
  );
  const latest = (item) => history.latest[item.historyId]?.status ?? 'NEVER';
  const latestTime = (item) => history.latest[item.historyId]?.startedAt;
  const files = [...new Set(casesInScope.map((item) => item.file))];
  const rows = files.map((file) => {
    const counts = { PASSED: 0, FAILED: 0, NOT_DONE: 0, NEVER: 0 };
    const cases = casesInScope.filter((item) => item.file === file);
    const times = cases.map(latestTime).filter(Number.isFinite);
    for (const item of cases) {
      const status = latest(item);
      counts[
        status in counts
          ? status
          : NOT_DONE.includes(status)
            ? 'NOT_DONE'
            : 'NEVER'
      ] += 1;
    }
    return {
      file,
      total: cases.length,
      counts,
      age: times.length
        ? (() => {
            const newest = age(Math.max(...times));
            const oldestAge = age(Math.min(...times));
            return newest === oldestAge ? newest : `${newest} to ${oldestAge}`;
          })()
        : 'No result yet',
    };
  });
  $('health-features').innerHTML = rows
    .map(
      ({ file, total, counts, age: resultAge }) =>
        `<tr><th scope="row"><span>${escape(featureLabel(file))}</span><span class="health-bar" aria-hidden="true" data-file="${escape(file)}"><span data-segment="PASSED"></span><span data-segment="FAILED"></span><span data-segment="NOT_DONE"></span></span></th><td>${total}</td><td>${counts.PASSED}</td><td>${counts.FAILED}</td><td>${counts.NOT_DONE}</td><td>${counts.NEVER}</td><td>${escape(resultAge)}</td></tr>`,
    )
    .join('');
  for (const { file, counts } of rows)
    healthBar(
      $('health-features').querySelector(
        `.health-bar[data-file="${CSS.escape(file)}"]`,
      ),
      counts,
    );

  const byKey = new Map(source.cases.map((item) => [item.historyId, item]));
  const flaky = Object.entries(history.results)
    .map(([key, results]) => {
      const ordered = [...results].reverse();
      const changes = ordered.filter(
        (result, index) =>
          index > 0 &&
          HEALTH_LETTER[result.status] &&
          HEALTH_LETTER[ordered[index - 1].status] &&
          result.status !== ordered[index - 1].status,
      ).length;
      return { key, ordered, changes };
    })
    .filter((entry) => entry.changes > 0)
    .sort((a, b) => b.changes - a.changes);
  $('flaky-block').hidden = !flaky.length;
  $('flaky-summary').textContent =
    `Changed result between runs (${flaky.length})`;
  flakyPage = pageHealth(
    'flaky',
    flaky,
    flakyPage,
    ({ key, ordered, changes }) => {
      const item = byKey.get(key);
      const said = ordered.map((result) =>
        statusLabel(result.status).toLowerCase(),
      );
      const newest = ordered.at(-1)?.startedAt;
      return `<li><p><strong>${escape(item?.code || ordered.at(-1)?.code || 'Test')}</strong> ${escape(item?.name ?? 'No longer in the catalog')}</p><p class="hint">Changed ${changes} time${changes === 1 ? '' : 's'} in ${ordered.length} runs${newest ? `. Latest result ${age(newest)}` : ''}</p><ol class="result-strip" aria-label="Results from oldest to newest: ${escape(said.join(', '))}">${ordered
        .map(
          (result) =>
            `<li data-status="${escape(result.status)}" title="${escape(`${statusLabel(result.status)}${result.startedAt ? `, ${age(result.startedAt)}` : ''}`)}">${HEALTH_LETTER[result.status] ?? '-'}</li>`,
        )
        .join('')}</ol></li>`;
    },
  );
  const recentCases = history.active
    ? casesInScope
    : casesInScope.filter((item) => Number.isFinite(latestTime(item)));
  $('health-cases').querySelector('summary').textContent =
    `${history.active ? 'Tests in scope' : 'Latest result by test'} (${recentCases.length})`;
  healthCasePage = pageHealth(
    'health-case',
    recentCases,
    healthCasePage,
    (item) =>
      `<li><strong>${escape(item.code || item.name)}</strong> ${item.code ? escape(item.name) : ''} · <span class="status-text" data-status="${escape(latest(item))}">${latest(item) === 'NEVER' ? 'Never run' : escape(statusLabel(latest(item)))}</span>${latestTime(item) ? ` · <span>${escape(age(latestTime(item)))}</span>` : ''}</li>`,
  );

  const ended = {
    finished: 'Finished',
    stopped: 'Stopped',
    failed: 'Process problem',
  };
  $('health-runs').innerHTML = runs
    .slice(0, 10)
    .map((run) => {
      const started = runStart(run);
      return `<tr><th scope="row">${escape(started ? started.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : run.id)}</th><td>${run.total}</td><td>${run.passed}</td><td>${run.failed}</td><td>${run.startedAt && run.finishedAt ? duration(run.finishedAt - run.startedAt) : 'Not recorded'}</td><td>${escape(run.baseUrl ?? 'Not recorded')}</td><td>${escape(ended[run.phase] ?? run.phase)}</td></tr>`;
    })
    .join('');
}

function showHistory(history) {
  regressionHistory = history;
  renderCycle(history);
  renderHealth(history);
}

async function loadHistory() {
  if (!source || cycleBusy) return;
  const version = ++historyVersion;
  try {
    const history = await api(historyPath('history'));
    if (version === historyVersion) showHistory(history);
  } catch (error) {
    if (version !== historyVersion) return;
    $('cycle-status').textContent = 'Could not read the run history.';
    $('health-content').hidden = true;
    $('health-status').hidden = false;
    $('health-status').classList.add('error');
    $('health-status').textContent =
      `Could not read the run history: ${error.message}`;
  }
}

async function changeCycle(input) {
  cycleBusy = true;
  historyVersion++;
  cycleControls();
  const requestedDays = historyDays;
  try {
    showHistory(await api(historyPath('cycles'), input));
  } finally {
    cycleBusy = false;
    cycleControls();
    if (requestedDays !== historyDays) void loadHistory();
  }
}

async function startSelectedRun(input) {
  try {
    return await api('run', input);
  } catch (error) {
    if (error.code !== 'NO_CYCLE') throw error;
    const ok = await confirmAction(
      'No active regression cycle.',
      'This run will be saved as unassigned. You can add it to a cycle later.',
      'Run without a cycle',
      false,
    );
    return ok ? api('run', { ...input, unassigned: true }) : undefined;
  }
}

const REVIEW_FIELDS = [
  'browser',
  'headless',
  'timeout',
  'screenshot',
  'recordVideo',
];
const BOOLEAN_REVIEW_FIELDS = ['headless', 'recordVideo'];
const REVIEW_SOURCES = {
  workspace: 'Workspace',
  profile: 'Profile',
  run: 'This run',
};
const SETTING_VALUES = {
  browser: { chromium: 'Chromium', firefox: 'Firefox', webkit: 'WebKit' },
  headless: { true: 'Hidden', false: 'Visible' },
  screenshot: {
    expected: 'Expected results and failures',
    true: 'Every step',
    false: 'Failures only',
  },
  recordVideo: { true: 'On', false: 'Off' },
};
const REVIEW_TABS = ['tests', 'data', 'settings', 'profiles'];

function dataKey(set, path) {
  return `${set}:${path}`;
}

function runOverrides() {
  const overrides = {};
  for (const field of REVIEW_FIELDS) {
    const control = $(`run-${field}`);
    const value = control.value.trim();
    if (field === 'timeout' && (value || control.validity.badInput))
      overrides.timeout = value ? Number(value) : 0;
    else if (value)
      overrides[field] = BOOLEAN_REVIEW_FIELDS.includes(field)
        ? value === 'true'
        : value;
  }
  const data = runReview?.draft;
  if (data && Object.keys(data).length) {
    overrides.data = {};
    for (const [set, entries] of Object.entries(data))
      overrides.data[set] = { ...entries };
  }
  return overrides;
}

const CONTROL_CHARACTER = /[\p{Cc}\p{Cf}]/u;
const REVIEW_CHECKS = {
  timeout: (value, control) =>
    !control.validity.badInput &&
    Number.isSafeInteger(Number(value)) &&
    Number(value) > 0
      ? ''
      : 'Enter a whole timeout in milliseconds greater than zero.',
};

function checkDataText(field, text) {
  if (field.kind === 'number') {
    const number = Number(text);
    return text.trim() && Number.isFinite(number)
      ? { value: number }
      : { error: 'Enter a number.' };
  }
  if (field.kind === 'boolean') return { value: text === 'true' };
  if (CONTROL_CHARACTER.test(text) || text.length > 200)
    return {
      error: 'Enter text without control characters, up to 200 characters.',
    };
  return { value: text };
}

function validateRunFields() {
  let valid = true;
  for (const [field, check] of Object.entries(REVIEW_CHECKS)) {
    const control = $(`run-${field}`);
    const value = control.value.trim();
    const message =
      value || control.validity.badInput ? check(value, control) : '';
    const error = $(`run-${field}-error`);
    error.textContent = message;
    error.hidden = !message;
    const base = control.dataset.describedby ?? '';
    if (message) {
      control.setAttribute('aria-invalid', 'true');
      control.setAttribute(
        'aria-describedby',
        `${base} run-${field}-error`.trim(),
      );
      valid = false;
    } else {
      control.removeAttribute('aria-invalid');
      if (base) control.setAttribute('aria-describedby', base);
      else control.removeAttribute('aria-describedby');
    }
  }
  if (runReview?.dataErrors.size) valid = false;
  return valid;
}

function removalAvailable(state, key, source) {
  return Boolean(
    selectedRunProfile(state) &&
    (state.removed.has(key) || source === 'profile'),
  );
}

function toggleProfileRemoval(field) {
  const state = runReview;
  if (!state || state.saving || state.starting) return;
  if (state.removed.has(field)) state.removed.delete(field);
  else state.removed.add(field);
  renderRemoveButtons(state, state.plan?.review);
  reviewControls();
}

function renderRemoveButtons(state, details) {
  for (const field of REVIEW_FIELDS) {
    const button = $(`run-${field}-remove`);
    const removed = state.removed.has(field);
    button.hidden = !(
      details && removalAvailable(state, field, details.sources[field])
    );
    button.textContent = removed ? 'Keep in profile' : 'Remove from profile';
    button.setAttribute('aria-pressed', String(removed));
  }
  for (const row of document.querySelectorAll('#run-data-editor .data-field')) {
    const entry = state.fields?.get(row.dataset.key);
    const button = row.querySelector('[data-remove]');
    if (!entry || !button) continue;
    const id = `data:${row.dataset.key}`;
    const removed = state.removed.has(id);
    button.hidden = !(
      !entry.field.readOnly && removalAvailable(state, id, entry.field.source)
    );
    button.textContent = removed ? 'Keep in profile' : 'Remove from profile';
    button.setAttribute('aria-pressed', String(removed));
  }
}

for (const field of REVIEW_FIELDS) {
  const control = $(`run-${field}`);
  const holder =
    control.closest('.select-control')?.parentElement ?? control.parentElement;
  if (field in REVIEW_CHECKS) {
    control.dataset.describedby =
      control.getAttribute('aria-describedby') ?? '';
    const error = document.createElement('p');
    error.id = `run-${field}-error`;
    error.className = 'error-text';
    error.hidden = true;
    holder.append(error);
  }
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.id = `run-${field}-remove`;
  remove.className = 'field-remove';
  remove.hidden = true;
  remove.textContent = 'Remove from profile';
  remove.dataset.tip =
    'Stop using this profile value. It is removed when you save the profile.';
  remove.addEventListener('click', () => toggleProfileRemoval(field));
  holder.append(remove);
}

function selectedRunProfile(state) {
  return state.profiles?.find(({ id }) => id === $('run-profile').value);
}

function selectReviewTab(name, focus = true) {
  if (focus && runReview) runReview.userTab = true;
  for (const tab of REVIEW_TABS) {
    const active = tab === name;
    const button = $(`run-tab-${tab}`);
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
    $(`run-panel-${tab}`).hidden = !active;
    if (active && focus) button.focus();
  }
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function runBlocker(state) {
  if (stale) return { text: 'Restart npm run ui' };
  if (!connected) return { text: 'Connection lost' };
  if (busy) return { text: 'Another run is active' };
  if (state.starting) return { text: 'Preparing the run…' };
  if (state.saving) return { text: 'Saving the profile…' };
  if (state.dataErrors.size)
    return {
      text: `Fix ${plural(state.dataErrors.size, 'field')} in Test data`,
      action: { tab: 'data', field: [...state.dataErrors.keys()][0] },
    };
  if (state.invalid)
    return {
      text: 'Fix the run settings marked in red',
      action: { tab: 'settings' },
    };
  if (state.retry)
    return { text: 'Refresh the preview', action: { retry: true } };
  if (!state.profiles) return { text: 'Reading local profiles…' };
  return { text: 'Checking the run plan…' };
}

function renderRunReason(blocker) {
  const box = $('run-confirm-reason');
  const signature = blocker ? JSON.stringify(blocker) : '';
  if (box.dataset.signature === signature) return;
  box.dataset.signature = signature;
  box.replaceChildren();
  if (!blocker) return;
  if (!blocker.action) {
    box.textContent = blocker.text;
    return;
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'reason-link';
  button.textContent = blocker.text;
  button.dataset.tip = 'Go to what blocks the run.';
  button.addEventListener('click', () => followReason(blocker.action));
  box.append(button);
}

function followReason(action) {
  if (!runReview) return;
  if (action.retry) {
    $('run-review-retry').click();
    return;
  }
  selectReviewTab(action.tab);
  const target = action.field
    ? [...document.querySelectorAll('#run-data-editor .data-field')]
        .find((row) => row.dataset.key === action.field)
        ?.querySelector('input, select')
    : undefined;
  target?.scrollIntoView({ block: 'center' });
  target?.focus({ preventScroll: true });
}

function renderStale(value) {
  stale = value;
  if (value) $('run').disabled = true;
  $('stale-banner').hidden = !value;
  $('run-review-stale').hidden = !value;
  const run = $('run');
  if (value) {
    run.dataset.staleTip ??= run.dataset.tip ?? '';
    run.dataset.tip = 'Restart npm run ui first.';
  } else if (run.dataset.staleTip !== undefined) {
    if (run.dataset.staleTip) run.dataset.tip = run.dataset.staleTip;
    else delete run.dataset.tip;
    delete run.dataset.staleTip;
  }
}

function reviewControls() {
  const state = runReview;
  if (!state) return;
  const changing = state.saving || state.starting;
  const ready =
    Boolean(state.plan?.review?.revision) &&
    !state.invalid &&
    connected &&
    !busy &&
    !stale &&
    !changing;
  const profile = selectedRunProfile(state);
  const name = $('run-profile-name').value.trim();
  const changed = Boolean(
    Object.keys(runOverrides()).length || state.removed.size,
  );
  $('run-confirm').disabled = !ready;
  renderRunReason(ready ? undefined : runBlocker(state));
  $('copy-plan').disabled = !ready;
  $('run-profile').disabled = changing || !state.profiles;
  $('run-review-back').disabled = changing;
  $('run-profile-save').disabled =
    !ready || !name || (profile ? !changed && name === profile.name : !changed);
  $('run-profile-save-new').hidden = !profile;
  $('run-profile-save-new').disabled =
    !ready || !name || name.toLowerCase() === profile?.name.toLowerCase();
  $('run-profile-delete').hidden = !profile;
  $('run-profile-delete').disabled = Boolean(changing || !connected || busy);
  $('run-profile-name').disabled = Boolean(changing);
  $('run-review-retry').hidden = !state.retry;
  $('run-review-retry').disabled = Boolean(changing || !connected);
  $('run-reuse').disabled = !ready;
  for (const field of REVIEW_FIELDS) {
    $(`run-${field}`).disabled = Boolean(changing);
    $(`run-${field}-remove`).disabled = Boolean(changing);
  }
  for (const control of document.querySelectorAll(
    '#run-data-editor :is(input, select, button)',
  ))
    if (!control.dataset.locked) control.disabled = Boolean(changing);
}

function renderReviewProfiles(state, id = '') {
  const picker = $('run-profile');
  picker.replaceChildren(new Option('Default workspace', ''));
  for (const profile of state.profiles ?? []) {
    const option = new Option(profile.name, profile.id);
    option.setAttribute('data-no-translate', '');
    picker.add(option);
  }
  if (id && !state.profiles?.some((profile) => profile.id === id)) {
    const missing = new Option('Previous profile unavailable', id);
    missing.disabled = true;
    picker.add(missing);
  }
  picker.value = id;
  $('run-profile-name').value = selectedRunProfile(state)?.name ?? '';
}

function reusableRunOverrides(state, current) {
  const previous = state.previous;
  const overrides = {};
  if (!current || !previous) return overrides;
  for (const field of REVIEW_FIELDS)
    if (previous.sources?.[field] === 'run')
      overrides[field] = previous.settings[field];
  for (const [set, entries] of Object.entries(state.previousDraft?.data ?? {}))
    for (const [path, value] of Object.entries(entries)) {
      const entry = state.fields?.get(dataKey(set, path));
      if (!entry || entry.field.readOnly) continue;
      overrides.data ??= {};
      overrides.data[set] ??= {};
      overrides.data[set][path] = value;
    }
  return overrides;
}

function dataSignature(sets) {
  return JSON.stringify(
    sets.map((set) => [
      set.name,
      set.available,
      set.fields.map((field) => field.path),
    ]),
  );
}

function dataFieldRow(set, field, index) {
  const id = `data-field-${index}`;
  const target = `data-set="${escape(set)}" data-path="${escape(field.path)}" aria-describedby="${id}-error"`;
  const control =
    field.kind === 'boolean' && !field.readOnly
      ? `<select id="${id}" ${target}><option value="">Use profile or workspace</option><option value="true">true</option><option value="false">false</option></select>`
      : `<input id="${id}" type="text" autocomplete="off" spellcheck="false" ${target} ${field.readOnly ? 'readonly data-locked="true"' : ''}${field.kind === 'number' ? ' inputmode="decimal"' : ''} />`;
  return `<div class="data-field" data-key="${escape(dataKey(set, field.path))}" data-label="${escape(`${field.label} ${field.path}`.toLowerCase())}">
    <label for="${id}"><span class="data-label" data-no-translate>${escape(field.label)}</span> <small class="data-path" data-no-translate>${escape(field.path)}</small></label>
    <div class="data-input">${control}<span class="source-tag" data-source></span></div>
    ${field.readOnly ? '<p class="hint">This names a form field or a file. Change it in the test data file.</p>' : ''}
    <div class="inline data-actions">
      <button type="button" class="field-reset" data-reset data-tip="Clear the value you typed for this run." hidden>Reset</button>
      <button type="button" class="field-remove" data-remove data-tip="Stop using this profile value. It is removed when you save the profile." hidden>Remove from profile</button>
    </div>
    <p class="error-text" id="${id}-error" hidden></p>
  </div>`;
}

function dataSetMarkup(set, counter) {
  const sections = new Map();
  for (const field of set.fields)
    sections.set(field.section, [
      ...(sections.get(field.section) ?? []),
      field,
    ]);
  const body = [...sections]
    .map(
      ([section, fields]) =>
        `<details class="data-section" open><summary>${section ? `<span data-no-translate>${escape(section)}</span>` : 'General'} <span class="hint" data-no-translate>${fields.length}</span></summary>${fields.map((field) => dataFieldRow(set.name, field, counter.next++)).join('')}</details>`,
    )
    .join('');
  return `<details class="data-feature" open data-name="${escape(set.name)}"><summary><span data-no-translate>${escape(folderLabel(set.name))}</span> <span class="hint" data-set-count></span></summary>${set.available ? '' : '<p class="status-warn">The test data file could not be read. Check that it is valid JSON.</p>'}${body}</details>`;
}

function renderDataEditor(state, review) {
  const editor = $('run-data-editor');
  const sets = review?.sets ?? [];
  state.fields = new Map();
  for (const set of sets)
    for (const field of set.fields)
      state.fields.set(dataKey(set.name, field.path), { set: set.name, field });
  $('run-data-empty').hidden = !review || sets.length > 0;
  $('run-data-tools').hidden = !sets.some((set) => set.fields.length);
  if (!review) return;
  const signature = dataSignature(sets);
  if (state.editorSignature !== signature) {
    const counter = { next: 0 };
    editor.innerHTML = sets.map((set) => dataSetMarkup(set, counter)).join('');
    state.editorSignature = signature;
  }
  for (const set of sets) {
    const changed = set.fields.filter((field) => field.source !== 'workspace');
    editor.querySelector(
      `.data-feature[data-name="${set.name}"] [data-set-count]`,
    ).textContent =
      `${plural(set.fields.length, 'field')}, ${changed.length} changed`;
  }
  for (const row of editor.querySelectorAll('.data-field')) {
    const { field } = state.fields.get(row.dataset.key);
    const control = row.querySelector('input, select');
    if (field.readOnly) control.value = String(field.original);
    else {
      const raw = state.raw.get(row.dataset.key) ?? '';
      if (control.value !== raw) control.value = raw;
      control.placeholder = String(field.value) || 'Empty';
    }
    const source = row.querySelector('[data-source]');
    source.dataset.source = field.source;
    source.textContent = REVIEW_SOURCES[field.source];
  }
  renderDataFlags(state);
}

function applyDataFilter() {
  const query = $('run-data-search').value.trim().toLowerCase();
  const changedOnly = $('run-data-changed').checked;
  let shown = 0;
  for (const row of document.querySelectorAll('#run-data-editor .data-field')) {
    const visible =
      (!query || row.dataset.label.includes(query)) &&
      (!changedOnly || row.dataset.changed === 'true');
    row.hidden = !visible;
    if (visible) shown++;
  }
  for (const section of document.querySelectorAll(
    '#run-data-editor .data-section',
  )) {
    const empty = !section.querySelector('.data-field:not([hidden])');
    section.hidden = empty;
    if (!empty && (query || changedOnly)) section.open = true;
  }
  for (const feature of document.querySelectorAll(
    '#run-data-editor .data-feature',
  ))
    feature.hidden =
      Boolean(query || changedOnly) &&
      !feature.querySelector('.data-field:not([hidden])');
  $('run-data-nomatch').hidden =
    shown > 0 || !(query || changedOnly) || $('run-data-tools').hidden;
}

function editDataField(control) {
  const state = runReview;
  if (!state || state.saving || state.starting) return;
  const key = dataKey(control.dataset.set, control.dataset.path);
  const entry = state.fields?.get(key);
  if (!entry || entry.field.readOnly) return;
  const text = control.value;
  const { set } = entry;
  const { path } = entry.field;
  if (text === '') {
    state.raw.delete(key);
    state.dataErrors.delete(key);
    if (state.draft[set]) {
      delete state.draft[set][path];
      if (!Object.keys(state.draft[set]).length) delete state.draft[set];
    }
  } else {
    state.raw.set(key, text);
    const { value, error } = checkDataText(entry.field, text);
    if (error) {
      state.dataErrors.set(key, error);
      if (state.draft[set]) delete state.draft[set][path];
    } else {
      state.dataErrors.delete(key);
      (state.draft[set] ??= {})[path] = value;
    }
  }
  refreshRunReview(control.matches('select') ? 0 : 220);
}

function clearDataDraft(state) {
  state.draft = {};
  state.raw = new Map();
  state.dataErrors = new Map();
}

function applyDataDraft(state, data) {
  for (const [set, entries] of Object.entries(data ?? {}))
    for (const [path, value] of Object.entries(entries)) {
      const key = dataKey(set, path);
      if (!state.fields?.has(key)) continue;
      state.raw.set(key, String(value));
      (state.draft[set] ??= {})[path] = value;
    }
}

function renderReviewPreview(details) {
  $('run-review-profile').textContent = details.profileName;
  $('run-review-target').textContent = details.target;
  for (const field of REVIEW_FIELDS) {
    const value = details.settings[field];
    $(`run-effective-${field}`).textContent =
      SETTING_VALUES[field]?.[value] ?? value;
    $(`run-${field}-source`).textContent =
      REVIEW_SOURCES[details.sources[field]];
    $(`run-${field}-source`).dataset.source = details.sources[field];
  }
  $('run-timeout').placeholder = details.settings.timeout;
  const { sets, ignoredProfile } = details.data;
  $('run-review-data-empty').hidden = sets.length > 0;
  $('run-review-data').innerHTML = sets
    .map((set) => {
      const changed = set.fields.filter(
        (field) => field.source !== 'workspace',
      );
      const shown = changed.slice(0, 3);
      const list = shown
        .map(
          (field) =>
            `<div><dt data-no-translate>${escape(field.label)}</dt><dd><span data-no-translate>${escape(String(field.value))}</span> <span class="source-tag" data-source="${escape(field.source)}">${escape(REVIEW_SOURCES[field.source])}</span></dd></div>`,
        )
        .join('');
      const more = changed.length - shown.length;
      return `<section class="data-summary"><h5 data-no-translate>${escape(folderLabel(set.name))}</h5><p class="hint">${plural(set.fields.length, 'field')}, ${changed.length} changed</p>${list ? `<dl>${list}</dl>` : ''}${more > 0 ? `<p class="hint">${more} more changed in Test data.</p>` : ''}${set.available ? '' : '<p><button type="button" class="link-button" data-goto="data">Test data file could not be read</button></p>'}</section>`;
    })
    .join('');
  $('run-data-ignored').hidden = !ignoredProfile;
  $('run-data-ignored').textContent = ignoredProfile
    ? `${ignoredProfile} profile test data ${ignoredProfile === 1 ? 'value is' : 'values are'} not used by these tests.`
    : '';
}

function renderReviewedPlan(state) {
  const reviewed = state.plan;
  const details = reviewed?.review;
  $('run-review-summary').textContent = reviewed ? planSummary(reviewed) : '';
  $('run-tab-tests').textContent = reviewed
    ? `Tests (${reviewed.cases.length})`
    : 'Tests';
  $('plan-cases').innerHTML = reviewed
    ? reviewed.cases
        .map(
          (item) =>
            `<li><strong>${escape(item.code || item.id)}</strong> ${escape(item.name)}</li>`,
        )
        .join('')
    : '';
  if (details) {
    renderReviewPreview(details);
    renderDataEditor(state, details.data);
    if (!state.tabDefaulted) {
      state.tabDefaulted = true;
      if (!state.userTab)
        selectReviewTab(
          details.data.sets.some((set) => set.fields.length) ? 'data' : 'tests',
          false,
        );
    }
  }
  renderRemoveButtons(state, details);
  $('run-reuse').hidden = !Object.keys(reusableRunOverrides(state, details))
    .length;
}

function refreshRunReview(delay = 0, success = '') {
  const state = runReview;
  if (!state?.profiles) return;
  const version = ++state.version;
  clearTimeout(reviewTimer);
  state.plan = undefined;
  state.retry = false;
  state.invalid = !validateRunFields();
  $('run-review-error').textContent = '';
  $('run-review-status').textContent = '';
  if (state.invalid) {
    renderDataFlags(state);
    reviewControls();
    return;
  }
  reviewControls();
  reviewTimer = setTimeout(async () => {
    try {
      const reviewed = await api('plan', {
        ids: state.ids,
        review: true,
        profileId: $('run-profile').value,
        ...runOverrides(),
      });
      if (state !== runReview || version !== state.version) return;
      state.plan = reviewed;
      $('run-review-status').textContent = success;
      renderReviewedPlan(state);
    } catch (error) {
      if (state !== runReview || version !== state.version) return;
      if (error.code === 'STALE') renderStale(true);
      $('run-review-status').textContent = '';
      $('run-review-error').textContent = error.message;
      state.retry = true;
      renderReviewedPlan(state);
    }
    reviewControls();
  }, delay);
}

function renderDataFlags(state) {
  for (const row of document.querySelectorAll('#run-data-editor .data-field')) {
    const message = state.dataErrors.get(row.dataset.key) ?? '';
    const control = row.querySelector('input, select');
    const error = row.querySelector('.error-text');
    error.textContent = message;
    error.hidden = !message;
    if (message) control.setAttribute('aria-invalid', 'true');
    else control.removeAttribute('aria-invalid');
    row.querySelector('[data-reset]').hidden = !state.raw.has(row.dataset.key);
    row.dataset.changed = String(
      state.raw.has(row.dataset.key) ||
        state.fields?.get(row.dataset.key)?.field.source !== 'workspace',
    );
  }
  applyDataFilter();
}

async function loadReviewProfiles(state, selectedId = '') {
  $('run-review-error').textContent = '';
  $('run-review-status').textContent = 'Reading local profiles…';
  state.retry = false;
  reviewControls();
  try {
    const { profiles } = await api('profiles');
    if (state !== runReview) return;
    state.profiles = profiles;
    renderReviewProfiles(state, selectedId);
    refreshRunReview();
  } catch (error) {
    if (state !== runReview) return;
    $('run-review-status').textContent = '';
    $('run-review-error').textContent = error.message;
    state.retry = true;
    reviewControls();
  }
}

function openRunReview(ids, previous, fromResults = false, previousDraft) {
  if (busy || !connected || !ids.length || runReview) return;
  if (stale) {
    notice('Restart npm run ui before reviewing a run.', true);
    return;
  }
  const state = {
    ids: [...ids],
    previous,
    previousDraft,
    version: 0,
    removed: new Set(),
    draft: {},
    raw: new Map(),
    dataErrors: new Map(),
    userTab: false,
    tabDefaulted: false,
    fields: new Map(),
    editorSignature: '',
    trigger: document.activeElement,
    scroll: { left: window.scrollX, top: window.scrollY, behavior: 'instant' },
  };
  runReview = state;
  for (const field of REVIEW_FIELDS) $(`run-${field}`).value = '';
  validateRunFields();
  $('run-data-editor').replaceChildren();
  $('run-data-search').value = '';
  $('run-data-changed').checked = false;
  $('run-data-empty').hidden = true;
  $('run-data-tools').hidden = true;
  $('run-review-profile').textContent = '';
  $('run-review-data').replaceChildren();
  $('run-confirm-reason').dataset.signature = '';
  $('run-tab-tests').textContent = 'Tests';
  selectReviewTab('tests', false);
  $('run-review-back').textContent = fromResults
    ? 'Back to results'
    : 'Back to catalog';
  renderReviewProfiles(state);
  renderReviewedPlan(state);
  void loadReviewProfiles(state, previous?.profileId);
  $('run-review').showModal();
}

async function changeRunProfile(action) {
  const state = runReview;
  if (!state || state.saving || state.starting || !connected || busy) return;
  const profile = selectedRunProfile(state);
  const name = $('run-profile-name').value.trim();
  const overrides = runOverrides();
  if (action !== 'delete' && !state.plan) return;
  if (action !== 'delete' && !name) {
    $('run-review-error').textContent = 'Enter a profile name.';
    $('run-profile-name').focus();
    return;
  }
  if (
    action === 'delete' &&
    (!profile ||
      !(await confirmAction(
        'Delete this profile?',
        'This removes the local preset.',
        'Delete profile',
      )))
  )
    return;
  if (state !== runReview) return;
  state.saving = true;
  $('run-review-error').textContent = '';
  reviewControls();
  const removeFields = [...state.removed];
  try {
    const { profiles, savedId } = await api(
      'profiles',
      action === 'delete'
        ? { action, id: profile.id }
        : {
            action: 'save',
            name,
            ...(profile
              ? action === 'save'
                ? { id: profile.id }
                : { fromProfileId: profile.id }
              : {}),
            ...(removeFields.length ? { removeFields } : {}),
            ...overrides,
          },
    );
    if (state !== runReview) return;
    state.profiles = profiles;
    state.removed.clear();
    renderReviewProfiles(state, savedId);
    for (const field of REVIEW_FIELDS) $(`run-${field}`).value = '';
    clearDataDraft(state);
    refreshRunReview(
      0,
      action === 'delete' ? 'Profile deleted.' : 'Profile saved.',
    );
    $('run-profile').focus();
  } catch (error) {
    if (state === runReview) $('run-review-error').textContent = error.message;
  } finally {
    state.saving = false;
    if (state === runReview) reviewControls();
  }
}

function notifyFinished(state, failed, passed) {
  if (!$('notify').checked || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  const title =
    state.phase === 'stopped'
      ? 'DemoQA run stopped'
      : failed
        ? `DemoQA run finished: ${failed} failed`
        : 'DemoQA run finished: all passed';
  try {
    new Notification(title, {
      body: `${passed} passed, ${failed} failed, ${state.cases.length} tests in total.`,
      tag: `demoqa-run-${state.id}`,
    });
  } catch {}
}

$('results').addEventListener('click', (event) => {
  const shot = event.target.closest('[data-shot]');
  if (shot) {
    $('shot-heading').textContent = shot.dataset.caption;
    $('shot-image').src = shot.dataset.shot;
    $('shot-image').alt = shot.querySelector('img')?.alt ?? '';
    $('shot-full').href = shot.dataset.shot;
    $('shot-dialog').showModal();
    return;
  }
  const summary = event.target.closest('summary');
  const row = summary?.parentElement;
  if (row?.classList.contains('result'))
    resultOpen.set(row.dataset.id, !row.open);
});

document.addEventListener(
  'error',
  (event) => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement) || !image.matches('.shot-img'))
      return;
    const note = document.createElement('span');
    note.className = 'shot-missing';
    note.textContent =
      'Screenshot unavailable. The run files may have been deleted.';
    image.closest('.shot-open')?.replaceWith(note);
  },
  true,
);

document.querySelector('.logs').addEventListener('toggle', (event) => {
  if (event.target.open) $('log').scrollTop = $('log').scrollHeight;
});

$('result-toolbar').addEventListener('click', (event) => {
  const button = event.target.closest('[data-result-filter]');
  if (!button) return;
  resultFilter = button.dataset.resultFilter;
  causeFilter = '';
  resultLimit = RESULT_PAGE;
  filterResults();
});

$('causes-list').addEventListener('click', (event) => {
  const shot = event.target.closest('[data-shot]');
  if (shot) {
    $('shot-heading').textContent = shot.dataset.caption;
    $('shot-image').src = shot.dataset.shot;
    $('shot-image').alt = shot.querySelector('img')?.alt ?? '';
    $('shot-full').href = shot.dataset.shot;
    $('shot-dialog').showModal();
    return;
  }
  const show = event.target.closest('[data-show-cause]');
  if (show) {
    const same = causeFilter === show.dataset.showCause;
    causeFilter = same ? '' : show.dataset.showCause;
    resultFilter = 'ALL';
    resultLimit = RESULT_PAGE;
    filterResults();
    ensureSectionExpanded('execution');
    ensureSectionExpanded('results');
    $('results-heading').focus({ preventScroll: true });
    $('results-heading').scrollIntoView({ block: 'start' });
    notice(
      same
        ? 'Showing every test again.'
        : 'Showing only the tests of this cause. Pick Show tests again to show every test.',
    );
    return;
  }
  const reset = event.target.closest('[data-reset-cause]');
  if (reset) {
    const cause = currentRun?.triage?.causes.find(
      (item) => item.id === reset.dataset.resetCause,
    );
    if (cause?.rule) void saveCauseRule(cause, cause.autoGroup, {});
    return;
  }
  const rerun = event.target.closest('[data-rerun-cause]');
  if (!rerun || !currentRun?.triage || busy || !connected) return;
  const cause = currentRun.triage.causes.find(
    (item) => item.id === rerun.dataset.rerunCause,
  );
  if (!cause) return;
  reviewFromResults([...cause.keys]);
});

$('causes-list').addEventListener('change', async (event) => {
  const select = event.target.closest('[data-move-cause], [data-rate-cause]');
  if (!select || !currentRun?.triage) return;
  const cause = currentRun.triage.causes.find(
    (item) =>
      item.id === (select.dataset.moveCause ?? select.dataset.rateCause),
  );
  if (!cause) return;
  const rating = {
    severity: cause.rule?.severity,
    priority: cause.rule?.priority,
  };
  const field = select.dataset.field;
  if (field) rating[field] = select.value;
  if (field === 'severity' && !cause.rule?.priority)
    rating.priority = undefined;
  const saved = await saveCauseRule(
    cause,
    field ? cause.group : select.value,
    rating,
  );
  if (!saved) select.value = field ? cause[field] : cause.group;
});
async function saveCauseRule(cause, group, { severity, priority }) {
  const ruleSeverity =
    group === 'defect' && severity !== cause.autoSeverity
      ? severity
      : undefined;
  const effective = ruleSeverity ?? cause.autoSeverity;
  const rulePriority =
    group === 'defect' && effective && priority !== DEFAULT_PRIORITY[effective]
      ? priority
      : undefined;
  const reset = group === cause.autoGroup && !ruleSeverity && !rulePriority;
  try {
    const result = await api(
      'triage-rule',
      reset
        ? { action: 'delete', match: cause.rule?.match ?? causeLabel(cause) }
        : {
            match: causeLabel(cause),
            group,
            severity: ruleSeverity,
            priority: rulePriority,
          },
    );
    $('causes-list').dataset.signature = '';
    renderRun(result.state);
    void loadHistory();
    const moved = group !== cause.group;
    notice(
      reset
        ? moved
          ? `Back to ${GROUP_LABEL[group]}. The rule was removed from tools/report/triage-rules.json; commit it with your next change.`
          : 'Back to the automatic severity and priority. The rule was removed from tools/report/triage-rules.json; commit it with your next change.'
        : moved
          ? `Moved to ${GROUP_LABEL[group]}. Saved in tools/report/triage-rules.json; commit it with your next change.`
          : `Severity ${SEVERITY_LABEL[effective]}, priority ${rulePriority ?? DEFAULT_PRIORITY[effective]}. Saved in tools/report/triage-rules.json; commit it with your next change.`,
    );
    return true;
  } catch (error) {
    notice(error.message, true);
    return false;
  }
}

$('causes-list').addEventListener(
  'toggle',
  (event) => {
    const group = event.target.dataset?.groupMore;
    if (!group) return;
    if (event.target.open) openCauseGroups.add(group);
    else openCauseGroups.delete(group);
  },
  true,
);

$('result-search').addEventListener('input', () => {
  resultQuery = $('result-search').value;
  causeFilter = '';
  resultLimit = RESULT_PAGE;
  filterResults();
});

$('results-more').addEventListener('click', () => {
  resultLimit += RESULT_PAGE;
  filterResults();
});

if ('Notification' in window) {
  $('notify-control').hidden = false;
  try {
    $('notify').checked =
      localStorage.getItem('demoqa-ui-notify') === 'true' &&
      Notification.permission === 'granted';
  } catch {}
  $('notify').addEventListener('change', async () => {
    if ($('notify').checked && Notification.permission !== 'granted') {
      const permission = await Notification.requestPermission().catch(
        () => 'denied',
      );
      if (permission !== 'granted') {
        $('notify').checked = false;
        notice(
          'The browser blocked notifications. Allow them for this page in the browser settings, then try again.',
          true,
        );
      }
    }
    try {
      localStorage.setItem('demoqa-ui-notify', String($('notify').checked));
    } catch {}
  });
}

function renderRun(state) {
  latestRun = state;
  const active = ['running', 'stopping', 'reporting'].includes(state.phase);
  if (firstRunState) {
    firstRunState = false;
    if (!active) hiddenRunId = state.id;
  }
  const hidden = !active && state.id && state.id === hiddenRunId;
  $('show-last-run').hidden = !hidden;
  if (hidden) state = { phase: 'idle', cases: [], log: '', report: false };
  $('clear-results').disabled = active || !state.cases.length;
  $('delete-reports').disabled = active;
  $('export-results').disabled = !state.cases.length;
  $('chat-summary').disabled = !state.cases.length;
  $('prepare-failed').disabled =
    active ||
    !connected ||
    !state.cases.some((item) => item.status === 'FAILED');
  if (currentRun?.id !== state.id) {
    resultFilter = 'ALL';
    causeFilter = '';
    resultLimit = RESULT_PAGE;
    resultOpen = new Map();
  }
  currentRun = state;
  $('execution').dataset.phase = state.phase;
  const failed = state.cases.filter((item) => item.status === 'FAILED').length;
  const passed = state.cases.filter((item) => item.status === 'PASSED').length;
  $('result-toolbar').hidden = !state.cases.length;
  $('results-heading').hidden = !state.cases.length;
  $('results-summary').textContent = state.cases.length
    ? `${state.cases.length} test${state.cases.length === 1 ? '' : 's'}`
    : '';
  $('execution-subtitle').textContent = failed
    ? 'Some tests failed'
    : state.phase === 'running'
      ? 'Updates while the run is going'
      : 'Test status and failure details';
  $('execution').dataset.outcome =
    !active && passed && passed === state.cases.length ? 'PASSED' : '';
  setBusy(['running', 'stopping', 'reporting'].includes(state.phase));
  $('stop').disabled = state.phase !== 'running';
  $('stop').hidden = !active;
  $('report').hidden = !state.report;
  cycleControls();
  const done = state.cases.filter(
    (item) => !['QUEUED', 'RUNNING'].includes(item.status),
  ).length;
  const counts = [
    'PASSED',
    'FAILED',
    'SKIPPED',
    'INTERRUPTED',
    'NOT_RUN',
    'INCOMPLETE',
  ]
    .map((status) => ({
      status,
      n: state.cases.filter((item) => item.status === status).length,
    }))
    .filter((item) => item.n);
  const phases = {
    idle: 'No results yet. Pick tests to start a run.',
    running: 'Tests are running.',
    stopping: 'Stopping. Waiting for the browser to close…',
    reporting: 'Building the HTML report…',
    finished: 'Run finished.',
    failed: 'The run process hit a problem.',
    stopped: 'Run stopped.',
  };
  const countText = counts.length
    ? ` ${counts.map((item) => `<span class="count" data-status="${item.status}">${item.n} ${escape(statusLabel(item.status).toLowerCase())}</span>`).join(' ')}`
    : '';
  const runStatus = `<span>${escape(phases[state.phase])}</span>${state.cases.length ? ` <span>${done}/${state.cases.length} tests done.</span>${countText}` : ''}${state.error ? ` ${escape(state.error)}` : ''}`;
  if ($('run-status').dataset.html !== runStatus) {
    $('run-status').dataset.html = runStatus;
    $('run-status').innerHTML = runStatus;
  }
  $('progress').max = state.cases.length || 1;
  $('progress').value = done;
  renderTiming(state, active);
  renderTitle(state, active, failed, done);
  if (wasActive && !active && state.cases.length) {
    notifyFinished(state, failed, passed);
    void loadHistory();
  }
  wasActive = active;
  renderCauses(state);
  filterResults();
  processLog(state);
}

let lastHistoryRevision;
async function poll() {
  try {
    const state = await api('state');
    connected = true;
    renderStale(state.stale !== false);
    renderRun(state);
    if (
      lastHistoryRevision !== undefined &&
      state.historyRevision !== lastHistoryRevision
    )
      void loadHistory();
    lastHistoryRevision = state.historyRevision;
    $('run').disabled = busy || !plan || stale;
    $('connection').textContent = 'Runner connected';
    $('connection').dataset.connected = 'true';
  } catch {
    connected = false;
    $('run').disabled = true;
    $('stop').disabled = true;
    $('prepare-failed').disabled = true;
    $('connection').dataset.connected = 'false';
    $('connection').textContent =
      'Connection lost. Start npm run ui again, and do not start another run until the old one has ended.';
  }
  reviewControls();
  setTimeout(poll, 750);
}

async function load() {
  try {
    source = await api('catalog');
    $('workspace').textContent = [
      source.root.split(/[\\/]/).filter(Boolean).at(-1),
      source.branch,
    ]
      .filter(Boolean)
      .join(' · ');
    $('workspace-content').hidden = false;
    $('load-error').hidden = true;
    const featureFiles = [...new Set(source.cases.map((item) => item.file))];
    $('feature-total').textContent = featureFiles.length;
    $('feature-navigation').innerHTML =
      `<button type="button" class="feature-nav-item" data-feature-filter="" aria-pressed="true"><span>All features</span><span>${source.cases.length}</span></button>` +
      featureFiles
        .map(
          (file) =>
            `<button type="button" class="feature-nav-item" data-feature-filter="${escape(file)}" aria-pressed="false" data-tip="${escape(file)}"><span>${escape(featureLabel(file))}</span><span>${source.cases.filter((item) => item.file === file).length}</span></button>`,
        )
        .join('');
    renderFeatures();
    $('feature-filter').innerHTML =
      '<option value="">All features</option>' +
      [...new Set(source.cases.map((item) => item.file))]
        .map(
          (file) =>
            `<option value="${escape(file)}">${escape(featureLabel(file))} (${source.cases.filter((item) => item.file === file).length})</option>`,
        )
        .join('');
    renderSuites();
    renderSelection();
    readDraft();
    void loadHistory();
    notice('Pick tests or load a suite, then review the run.');
    if (!polling) {
      polling = true;
      void poll();
    }
  } catch (error) {
    $('load-error').hidden = false;
    $('load-error-text').textContent =
      `Could not read the catalog: ${error.message}`;
    notice('The catalog is not available yet.', true);
  }
}

document.addEventListener('click', async (event) => {
  const link = event.target.closest('a[data-source]');
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
    return;
  event.preventDefault();
  try {
    await api('open-source', JSON.parse(link.dataset.source));
    notice('Opened the code location in VS Code.');
  } catch (error) {
    notice(`Could not open VS Code: ${error.message}`, true);
  }
});

$('features').addEventListener('change', (event) => {
  const target = event.target;
  if (target.dataset.id) choose([target.dataset.id], target.checked);
  if (target.dataset.feature)
    choose(
      filtered()
        .filter((item) => item.file === target.dataset.feature)
        .map((item) => item.id),
      target.checked,
    );
});
$('search').addEventListener('input', renderFeatures);
$('feature-navigation').addEventListener('click', (event) => {
  const button = event.target.closest('[data-feature-filter]');
  if (!button) return;
  $('feature-filter').value = button.dataset.featureFilter;
  renderFeatures();
});
for (const id of ['feature-filter', 'selected-only'])
  $(id).addEventListener('change', renderFeatures);
$('reset-filters').addEventListener('click', () => {
  $('search').value = '';
  $('feature-filter').value = '';
  $('selected-only').checked = false;
  renderFeatures();
});
for (const [id, open] of [
  ['expand-features', true],
  ['collapse-features', false],
]) {
  $(id).addEventListener('click', () =>
    document
      .querySelectorAll('.feature')
      .forEach((feature) => (feature.open = open)),
  );
}
$('undo-selection').addEventListener('click', () => {
  if (busy || !selectionHistory.length) return;
  selected = selectionHistory.pop();
  selectionChanged();
  notice('Undid the last selection change.');
});
$('restore-draft').addEventListener('click', () => {
  if (busy || !savedDraft) return;
  rememberSelection();
  const valid = new Set(source.cases.map((item) => item.id));
  const missing = savedDraft.filter((id) => !valid.has(id)).length;
  selected = savedDraft.filter((id) => valid.has(id));
  selectionChanged();
  notice(
    `Selection restored.${missing ? ` Skipped ${missing} unavailable test${missing === 1 ? '' : 's'}. Check the latest catalog.` : ''}`,
  );
});
$('discard-draft').addEventListener('click', () => {
  if (busy) return;
  savedDraft = undefined;
  $('draft-banner').hidden = true;
  persistSelection();
});
$('select-visible').addEventListener('click', () =>
  choose(
    filtered().map((item) => item.id),
    true,
  ),
);
$('clear-selection').addEventListener('click', () =>
  choose([...selected], false),
);
$('chosen').addEventListener('click', (event) => {
  const target = event.target.closest('button');
  if (!target || busy) return;
  rememberSelection();
  if (target.dataset.remove)
    selected = selected.filter((id) => id !== target.dataset.remove);
  else if (target.dataset.move !== undefined) {
    const index = Number(target.dataset.move);
    const next = index + Number(target.dataset.direction);
    [selected[index], selected[next]] = [selected[next], selected[index]];
  }
  const action = target.dataset.remove ? 'remove' : target.dataset.direction;
  const index = Number(target.dataset.move);
  selectionChanged();
  const nextIndex =
    action === 'remove'
      ? Math.min(selected.length - 1, index || 0)
      : index + Number(action);
  const nextControl =
    action === 'remove'
      ? $('chosen').querySelectorAll('[data-remove]')[nextIndex]
      : $('chosen').querySelector(
          `[data-move="${nextIndex}"][data-direction="${action}"]`,
        );
  (nextControl && !nextControl.disabled
    ? nextControl
    : $('selection-heading')
  ).focus({ preventScroll: true });
});
$('suite-select').addEventListener('change', () => {
  clearSuiteError();
  loadedSuite = '';
  $('suite-name').value = '';
  renderSelection();
  if ($('suite-select').value) notice('Press Load suite to open that suite.');
});
$('load-suite').addEventListener('click', () => {
  if (busy) return;
  clearSuiteError();
  const suite = source.suites.find(
    (item) => item.id === $('suite-select').value,
  );
  if (!suite) return;
  rememberSelection();
  loadedSuite = suite.id;
  $('suite-name').value = suite.name;
  selected = [...suite.ids];
  selectionChanged();
  if (suite.missing.length) {
    plan = undefined;
    planning += 1;
    const message = `Could not load every test in ${suite.name}. Review the available tests and save the suite to update it.`;
    $('plan-summary').textContent = message;
    notice(message, true);
  } else notice(`Loaded suite ${suite.name}.`);
});
$('save-suite').addEventListener('click', async () => {
  try {
    const name = $('suite-name').value;
    if (!name.trim()) {
      $('suite-error').hidden = false;
      $('suite-error').textContent = 'Enter a suite name.';
      $('suite-name').setAttribute('aria-invalid', 'true');
      $('suite-name').focus();
      notice('Enter a suite name.', true);
      return;
    }
    source.suites = await api('suites', {
      ...(loadedSuite ? { id: loadedSuite } : {}),
      name,
      ids: selected,
    });
    loadedSuite =
      source.suites.find((item) => item.name === name.trim())?.id ?? '';
    renderSuites();
    $('suite-select').value = loadedSuite;
    await updatePlan();
    notice('Suite saved in this workspace.');
  } catch (error) {
    notice(error.message, true);
  }
});
$('suite-name').addEventListener('input', () => {
  clearSuiteError();
});
$('delete-suite').addEventListener('click', async () => {
  if (
    !loadedSuite ||
    !(await confirmAction(
      'Delete this suite?',
      'Only the saved list of tests is removed. Feature files stay.',
      'Delete suite',
    ))
  )
    return;
  try {
    source.suites = await api('suites', { action: 'delete', id: loadedSuite });
    loadedSuite = '';
    clearSuiteError();
    $('suite-name').value = '';
    renderSuites();
    renderSelection();
    notice('Suite deleted.');
  } catch (error) {
    notice(error.message, true);
  }
});
$('run').addEventListener('click', () => {
  if (plan) openRunReview(selected);
});
$('run-review').addEventListener('close', () => {
  const state = runReview;
  clearTimeout(reviewTimer);
  runReview = undefined;
  if (!state || state.launched) return;
  state.trigger?.focus({ preventScroll: true });
  window.scrollTo(state.scroll);
});
$('run-review').addEventListener('cancel', (event) => {
  if (runReview?.starting || runReview?.saving) event.preventDefault();
});
$('run-profile').addEventListener('change', () => {
  for (const field of REVIEW_FIELDS) $(`run-${field}`).value = '';
  runReview.removed.clear();
  clearDataDraft(runReview);
  $('run-profile-name').value = selectedRunProfile(runReview)?.name ?? '';
  refreshRunReview();
});
for (const field of REVIEW_FIELDS) {
  const control = $(`run-${field}`);
  const isInput = control.matches('input');
  control.addEventListener(isInput ? 'input' : 'change', () =>
    refreshRunReview(isInput ? 220 : 0),
  );
}
$('run-review-retry').addEventListener('click', () => {
  if (!runReview) return;
  void loadReviewProfiles(
    runReview,
    runReview.profiles ? $('run-profile').value : runReview.previous?.profileId,
  );
});
$('run-profile-save').addEventListener(
  'click',
  () => void changeRunProfile('save'),
);
$('run-profile-save-new').addEventListener(
  'click',
  () => void changeRunProfile('save-new'),
);
$('run-profile-name').addEventListener('input', reviewControls);
$('run-profile-delete').addEventListener(
  'click',
  () => void changeRunProfile('delete'),
);
$('run-reuse').addEventListener('click', () => {
  const details = runReview?.plan?.review;
  if (!details) return;
  const reused = reusableRunOverrides(runReview, details);
  const { data, ...settings } = reused;
  for (const [field, value] of Object.entries(settings)) {
    const input = $(`run-${field}`);
    const text = String(value);
    if (
      input.matches('select') &&
      !Array.from(input.options).some(
        (option) => option.value === text && !option.disabled,
      )
    )
      continue;
    input.value = text;
  }
  applyDataDraft(runReview, data);
  refreshRunReview();
});
for (const tab of REVIEW_TABS) {
  $(`run-tab-${tab}`).addEventListener('click', () => selectReviewTab(tab));
  $(`run-tab-${tab}`).addEventListener('keydown', (event) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (step === undefined && event.key !== 'Home' && event.key !== 'End')
      return;
    event.preventDefault();
    const index = REVIEW_TABS.indexOf(tab);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? REVIEW_TABS.length - 1
          : (index + step + REVIEW_TABS.length) % REVIEW_TABS.length;
    selectReviewTab(REVIEW_TABS[next]);
  });
}
$('run-data-search').addEventListener('input', applyDataFilter);
$('run-data-changed').addEventListener('change', applyDataFilter);
$('run-data-editor').addEventListener('input', (event) => {
  if (event.target.matches('[data-set]')) editDataField(event.target);
});
$('run-data-editor').addEventListener('change', (event) => {
  if (event.target.matches('select[data-set]')) editDataField(event.target);
});
$('run-data-editor').addEventListener('click', (event) => {
  const row = event.target.closest('.data-field');
  if (!row || !runReview) return;
  if (event.target.closest('[data-remove]'))
    toggleProfileRemoval(`data:${row.dataset.key}`);
  else if (event.target.closest('[data-reset]')) {
    const control = row.querySelector('input, select');
    control.value = '';
    editDataField(control);
    control.focus();
  }
});
$('run-review-data').addEventListener('click', (event) => {
  if (event.target.closest('[data-goto]')) selectReviewTab('data');
});
$('run-review-form').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && event.target.matches('input'))
    event.preventDefault();
});
$('run-review-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const state = runReview;
  if (!state?.plan || $('run-confirm').disabled) return;
  state.starting = true;
  $('run-review-error').textContent = '';
  $('run-review-status').textContent = 'Preparing the run…';
  reviewControls();
  try {
    const overrides = runOverrides();
    const result = await startSelectedRun({
      ids: state.ids,
      profileId: $('run-profile').value,
      revision: state.plan.review.revision,
      ...overrides,
    });
    if (!result) {
      $('run-review-status').textContent = 'Run canceled.';
      return;
    }
    lastRunDraft = { id: result.id, overrides };
    state.launched = true;
    $('run-review').close();
    ensureSectionExpanded('execution');
    ensureSectionExpanded('results');
    renderRun(result);
    $('execution-heading').focus();
    notice('Run started. The previous results were archived.');
  } catch (error) {
    if (error.code === 'STALE') renderStale(true);
    $('run-review-status').textContent = '';
    $('run-review-error').textContent = error.message;
    state.plan = undefined;
    state.retry = true;
    renderReviewedPlan(state);
  } finally {
    state.starting = false;
    reviewControls();
  }
});
$('clear-results').addEventListener('click', () => {
  if (!latestRun || busy) return;
  hiddenRunId = latestRun.id;
  renderRun(latestRun);
  document.querySelector('.logs').open = false;
  notice(
    'Results cleared from view. The report and archived files are still there.',
  );
});
let reportEntries = [];
function reportLabel(name) {
  if (name.startsWith('ui-runs/')) {
    const stamp =
      /^ui-runs\/(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/.exec(
        name,
      );
    const started = stamp
      ? new Date(`${stamp[1]}T${stamp[2]}:${stamp[3]}:${stamp[4]}.${stamp[5]}Z`)
      : undefined;
    return started && !Number.isNaN(started.getTime())
      ? `Archived runner result, started ${started.toLocaleString()}`
      : 'Archived runner result';
  }
  if (name.endsWith('.pdf')) return 'Summary PDF';
  if (name.endsWith('.zip')) return 'Report ZIP';
  return (
    {
      'messages.ndjson': 'Last run results',
      'run-info.json': 'Last run info',
      'ui-order.json': 'Runner run order',
      shots: 'Last run screenshots',
    }[name] ?? name
  );
}
function fileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}
function selectedReports() {
  return [...document.querySelectorAll('#reports-list input:checked')].map(
    (input) => input.value,
  );
}
function updateReportSelection() {
  const count = selectedReports().length;
  $('delete-selected-reports').disabled = !count;
  $('delete-selected-reports').textContent = count
    ? `Delete selected (${count})`
    : 'Delete selected';
  $('reports-select-all').checked = count > 0 && count === reportEntries.length;
  $('reports-select-all').indeterminate =
    count > 0 && count < reportEntries.length;
  $('reports-select-all').disabled = !reportEntries.length;
}
async function loadReports() {
  $('reports-list').innerHTML =
    '<li class="empty">Reading the reports folder…</li>';
  try {
    reportEntries = await api('reports');
  } catch (error) {
    reportEntries = [];
    $('reports-list').innerHTML =
      `<li class="empty">${escape(error.message)}</li>`;
    updateReportSelection();
    return;
  }
  reportEntries = reportEntries.filter(
    (entry) => entry.name !== 'latest-report.json',
  );
  $('reports-list').innerHTML = reportEntries.length
    ? reportEntries
        .map(
          (entry) =>
            `<li><label><input type="checkbox" value="${escape(entry.name)}" /><span><span class="report-name">${escape(reportLabel(entry.name))}</span><span class="report-meta">${escape(entry.name)}${entry.folder ? '/' : ''} · ${fileSize(entry.size)} · ${new Date(entry.modified).toLocaleString()}</span></span></label></li>`,
        )
        .join('')
    : '<li class="empty">The reports folder is empty.</li>';
  updateReportSelection();
}
$('reports-list').addEventListener('change', updateReportSelection);
$('reports-select-all').addEventListener('change', (event) => {
  for (const input of document.querySelectorAll('#reports-list input'))
    input.checked = event.target.checked;
  updateReportSelection();
});
$('delete-reports').addEventListener('click', () => {
  $('prune-form').reset();
  resetPrune();
  $('reports-dialog').showModal();
  void loadReports();
  void loadRetention();
});
function confirmAction(title, text, action, danger = true) {
  const dialog = $('confirm-dialog');
  $('confirm-heading').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-ok').textContent = action;
  $('confirm-ok').classList.toggle('danger', danger);
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) =>
    dialog.addEventListener(
      'close',
      () => resolve(dialog.returnValue === 'ok'),
      {
        once: true,
      },
    ),
  );
}
function showReportsResult(title, text, items = [], error = false) {
  $('reports-dialog').close();
  $('reports-result-heading').textContent = title;
  $('reports-result-text').textContent = text;
  $('reports-result-list').innerHTML = items
    .map((item) => `<li>${escape(item)}</li>`)
    .join('');
  $('reports-result').dataset.tone = error ? 'error' : 'ok';
  $('reports-result').showModal();
}
async function deleteReports(all, names) {
  if (
    names &&
    !(await confirmAction(
      `Delete ${names.length} selected item${names.length === 1 ? '' : 's'}?`,
      names.map(reportLabel).join(', ') + '. This cannot be undone.',
      'Delete selected',
    ))
  )
    return;
  if (
    !names &&
    all &&
    !(await confirmAction(
      'Delete all reports?',
      'Everything in the reports folder is removed, including archived runner results. This cannot be undone.',
      'Delete all reports',
    ))
  )
    return;
  for (const id of [
    'delete-exports',
    'delete-all-reports',
    'delete-selected-reports',
  ])
    $(id).disabled = true;
  try {
    const result = await api('reports/clean', names ? { names } : { all });
    renderRun(result.state);
    const count = result.deleted.length;
    void loadHistory();
    const text = count
      ? `Deleted ${count} item${count === 1 ? '' : 's'} from the reports folder.`
      : all || names
        ? 'The reports folder was already empty.'
        : 'There were no exports to delete.';
    notice(text);
    showReportsResult(
      count ? 'Reports deleted' : 'Nothing to delete',
      text,
      result.deleted,
    );
  } catch (error) {
    const text =
      error.status === 404
        ? 'This runner was started before Clean up reports was added. Stop npm run ui (Ctrl+C), start it again, and reload this page.'
        : error.message;
    notice(text, true);
    showReportsResult('Reports were not deleted', text, [], true);
  } finally {
    for (const id of ['delete-exports', 'delete-all-reports'])
      $(id).disabled = false;
    if ($('reports-dialog').open || names) void loadReports();
  }
}
$('delete-exports').addEventListener('click', () => deleteReports(false));
$('delete-selected-reports').addEventListener('click', () =>
  deleteReports(false, selectedReports()),
);
$('delete-all-reports').addEventListener('click', () => deleteReports(true));
$('show-last-run').addEventListener('click', () => {
  hiddenRunId = undefined;
  ensureSectionExpanded('execution');
  if (latestRun) renderRun(latestRun);
});

for (const id of ['catalog-options', 'more-actions']) {
  const menu = $(id);
  menu.addEventListener('click', (event) => {
    if (!event.target.closest('.more-menu button')) return;
    menu.open = false;
    if (!document.querySelector('dialog[open]'))
      menu.querySelector('summary').focus({ preventScroll: true });
  });
  document.addEventListener('click', (event) => {
    if (!menu.contains(event.target)) menu.open = false;
  });
  menu.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !menu.open) return;
    event.preventDefault();
    menu.open = false;
    menu.querySelector('summary').focus();
  });
}
$('stop').addEventListener('click', async () => {
  $('stop').disabled = true;
  try {
    renderRun(await api('stop', {}));
  } catch (error) {
    notice(error.message, true);
    if (currentRun) renderRun(currentRun);
  }
});
$('log-search').addEventListener('input', () => {
  if (currentRun) processLog(currentRun);
});
$('copy-plan').addEventListener('click', async () => {
  const plan = runReview?.plan;
  if (!plan) return;
  const text = [
    'DemoQA Tests run plan',
    planSummary(plan),
    ...plan.cases.map(
      (item, index) =>
        `${index + 1}. ${item.code || item.id}: ${item.name}\n   ${item.id}`,
    ),
  ].join('\n');
  try {
    await navigator.clipboard.writeText(text);
    $('run-review-status').textContent = 'Run plan copied.';
  } catch {
    $('run-review-error').textContent =
      'This browser blocked copying. The plan is available in this review.';
  }
});
function selectForRun(ids, message, focus = true) {
  if (busy || !connected || !ids.length) return false;
  rememberSelection();
  selected = ids;
  loadedSuite = '';
  clearSuiteError();
  $('suite-select').value = '';
  $('suite-name').value = '';
  selectionChanged();
  if (focus) {
    ensureSectionExpanded('selection');
    $('selection-heading').focus();
  }
  notice(message);
  return true;
}
function reviewFromResults(ids) {
  const previous = currentRun?.plan?.review;
  const previousDraft =
    lastRunDraft?.id === currentRun?.id ? lastRunDraft?.overrides : undefined;
  if (
    selectForRun(
      ids,
      'Selected the failed tests. Check the run plan before running again.',
      false,
    )
  )
    openRunReview(ids, previous, true, previousDraft);
}
$('prepare-failed').addEventListener('click', () => {
  if (!currentRun) return;
  reviewFromResults(
    currentRun.cases
      .filter((item) => item.status === 'FAILED')
      .map((item) => item.id),
  );
});
function cyclePicks() {
  const active = regressionHistory?.active;
  const picks = { unrun: [], failed: [] };
  if (!active || !source) return picks;
  const byHistory = new Map(
    source.cases.map((item) => [item.historyId, item.id]),
  );
  for (const id of active.scope) {
    const caseId = byHistory.get(id);
    if (!caseId) continue;
    const status = regressionHistory.cycleLatest
      ? regressionHistory.cycleLatest[id]
      : regressionHistory.latest[id]?.status;
    if (status === 'FAILED') picks.failed.push(caseId);
    else if (status !== 'PASSED') picks.unrun.push(caseId);
  }
  return picks;
}
$('cycle-pick-unrun').addEventListener('click', () =>
  selectForRun(
    cyclePicks().unrun,
    'Selected the cycle tests without a pass or fail yet. Check the run plan before running.',
  ),
);
$('cycle-pick-failed').addEventListener('click', () =>
  selectForRun(
    cyclePicks().failed,
    'Selected the tests that failed in this cycle. Check the run plan before running again.',
  ),
);
$('export-results').addEventListener('click', () => {
  if (!currentRun?.cases.length) return;
  const info = new Map(
    (currentRun.plan?.cases ?? []).map((item) => [item.id, item]),
  );
  const summary = {
    format: 'demoqa-run-summary-v1',
    id: currentRun.id,
    phase: currentRun.phase,
    exitCode: currentRun.exitCode,
    error: currentRun.error,
    startedAt: currentRun.startedAt,
    finishedAt: currentRun.finishedAt,
    cases: currentRun.cases.map((item) => ({
      id: item.id,
      code: info.get(item.id)?.code,
      name: info.get(item.id)?.name,
      status: item.status,
      durationMs: item.duration,
      reasons: item.reasons ?? (item.error ? [item.error.split('\n')[0]] : []),
      steps: item.steps.map((step) => ({
        text: step.text,
        status: step.status,
      })),
    })),
  };
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(summary, null, 2)], { type: 'application/json' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = `demoqa-run-${(currentRun.id || 'summary').replace(/[^a-z0-9-]/gi, '_')}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  notice(
    'Downloaded a JSON summary with statuses and failure reasons, without the process log.',
  );
});
$('chat-summary').addEventListener('click', () => {
  if (!currentRun?.cases.length) return;
  $('chat-text').value = chatSummary(currentRun);
  $('chat-copy-status').textContent = '';
  $('chat-dialog').showModal();
  $('chat-copy').focus();
});
$('chat-copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('chat-text').value);
    $('chat-copy-status').textContent = 'Copied. Paste it into the chat.';
  } catch {
    $('chat-text').select();
    $('chat-copy-status').textContent =
      'This browser blocked copying. The text is selected: press Cmd+C or Ctrl+C.';
  }
});
for (const id of ['help', 'guide-open'])
  $(id).addEventListener('click', () => $('help-dialog').showModal());
$('guide-dismiss').addEventListener('click', () => {
  $('guide').hidden = true;
  try {
    localStorage.setItem('demoqa-ui-guide-dismissed', 'true');
  } catch {}
});
document
  .querySelectorAll('[data-close-dialog]')
  .forEach((button) =>
    button.addEventListener('click', () => button.closest('dialog').close()),
  );
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    const controls = [
      ...dialog.querySelectorAll(
        'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), summary, [tabindex="0"]',
      ),
    ].filter((element) => element.getClientRects().length);
    const first = controls[0];
    const last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  });
}
$('features').addEventListener('click', (event) => {
  const button = event.target.closest('[data-preview]');
  if (!button) return;
  const item = source.cases.find((item) => item.id === button.dataset.preview);
  if (!item) return;
  $('preview-heading').textContent = item.code
    ? `Steps for ${item.code}`
    : 'Test steps';
  $('preview-name').textContent = item.name;
  $('preview-meta').textContent =
    `${item.id}${item.tags.length ? ` · ${item.tags.join(' ')}` : ''}`;
  $('preview-steps').innerHTML =
    item.steps.map((step) => `<li>${escape(step)}</li>`).join('') ||
    '<li>This scenario has no steps.</li>';
  $('preview-dialog').showModal();
});
const SECTION_SHORTCUTS = [
  'catalog',
  'selection',
  'execution',
  'cycle',
  'health',
];
for (const id of SECTION_SHORTCUTS) $(`${id}-heading`).tabIndex = -1;
document.addEventListener('keydown', (event) => {
  if (
    event.target.closest('input, textarea, select, [contenteditable="true"]') ||
    document.querySelector('dialog[open]')
  )
    return;
  if (event.ctrlKey || event.metaKey || event.repeat) return;
  const sectionNumber =
    /^Digit([1-5])$/.exec(event.code)?.[1] ??
    (/^[1-5]$/.test(event.key) ? event.key : undefined);
  if (event.key === '/' && !event.altKey && source) {
    event.preventDefault();
    ensureSectionExpanded('catalog');
    $('search').focus();
  } else if (event.key === '?' && !event.altKey) {
    event.preventDefault();
    $('help-dialog').showModal();
  } else if (event.altKey && !event.shiftKey && sectionNumber) {
    const section = SECTION_SHORTCUTS[Number(sectionNumber) - 1];
    const heading = $(`${section}-heading`);
    if (!heading.closest('[hidden]')) {
      event.preventDefault();
      ensureSectionExpanded(section);
      heading.focus();
    }
  }
});
let tipTarget;
let tipTimer;
function placeTip(target) {
  const tip = $('tooltip');
  const box = target.getBoundingClientRect();
  const gap = 8;
  const width = tip.offsetWidth;
  const height = tip.offsetHeight;
  const left = Math.min(
    Math.max(8, box.left + box.width / 2 - width / 2),
    window.innerWidth - width - 8,
  );
  const below = box.bottom + gap + height <= window.innerHeight;
  tip.dataset.side = below ? 'below' : 'above';
  tip.style.left = `${left}px`;
  tip.style.top = `${below ? box.bottom + gap : box.top - gap - height}px`;
}
function showTip(target) {
  clearTimeout(tipTimer);
  if (tipTarget && tipTarget !== target) hideTip();
  const text = target.dataset.tip;
  if (!text || !target.isConnected) return;
  tipTarget = target;
  $('tooltip').textContent = text;
  $('tooltip').hidden = false;
  placeTip(target);
  const ids = (target.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean);
  if (!ids.includes('tooltip'))
    target.setAttribute('aria-describedby', [...ids, 'tooltip'].join(' '));
}
function hideTip() {
  clearTimeout(tipTimer);
  $('tooltip').hidden = true;
  if (!tipTarget) return;
  const ids = (tipTarget.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter((id) => id && id !== 'tooltip');
  if (ids.length) tipTarget.setAttribute('aria-describedby', ids.join(' '));
  else tipTarget.removeAttribute('aria-describedby');
  tipTarget = undefined;
}
document.addEventListener('pointerover', (event) => {
  if (event.pointerType === 'touch') return;
  const target = event.target.closest?.('[data-tip]');
  if (!target || target === tipTarget) return;
  clearTimeout(tipTimer);
  tipTimer = setTimeout(() => showTip(target), 350);
});
document.addEventListener('pointerout', (event) => {
  const target = event.target.closest?.('[data-tip], #tooltip');
  if (!target) return;
  const next = event.relatedTarget;
  if (next && (tipTarget?.contains(next) || $('tooltip').contains(next)))
    return;
  hideTip();
});
document.addEventListener('focusin', (event) => {
  const target = event.target.closest?.('[data-tip]');
  if (target && target.matches(':focus-visible')) showTip(target);
  else if (tipTarget) hideTip();
});
document.addEventListener('focusout', (event) => {
  if (event.target === tipTarget) hideTip();
});
document.addEventListener(
  'keydown',
  (event) => {
    if (event.key === 'Escape' && !$('tooltip').hidden) {
      hideTip();
      if (!document.querySelector('dialog[open]')) event.stopPropagation();
    }
  },
  true,
);
document.addEventListener('click', hideTip, true);
window.addEventListener('resize', hideTip);
document.addEventListener('scroll', hideTip, true);

$('reload').addEventListener('click', load);
$('cycle-open').addEventListener('click', () => {
  $('cycle-form').reset();
  $('cycle-scope').querySelector('[value="selection"]').disabled =
    !selected.length;
  $('cycle-scope').value = selected.length ? 'selection' : 'all';
  $('cycle-form-error').hidden = true;
  $('cycle-dialog').showModal();
});
$('cycle-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (cycleBusy || busy) return;
  $('cycle-submit').disabled = true;
  try {
    await changeCycle({
      action: 'open',
      name: $('cycle-name').value,
      ids: $('cycle-scope').value === 'selection' ? selected : undefined,
    });
    $('cycle-dialog').close();
    $('cycle-close').focus();
  } catch (error) {
    $('cycle-form-error').hidden = false;
    $('cycle-form-error').textContent = error.message;
  } finally {
    $('cycle-submit').disabled = false;
  }
});
$('cycle-close').addEventListener('click', async () => {
  const cycle = regressionHistory?.active;
  if (cycleBusy || busy || !cycle) return;
  if (
    !(await confirmAction(
      'Close the active cycle?',
      'The results stay in history. Later runs are saved as unassigned until you open a new cycle.',
      'Close cycle',
      false,
    ))
  )
    return;
  try {
    await changeCycle({ action: 'close', cycle: cycle.id });
    $('cycle-open').focus();
  } catch (error) {
    notice(error.message, true);
  }
});
$('cycle-attach-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const cycle = regressionHistory?.active;
  if (cycleBusy || busy || !cycle) return;
  try {
    await changeCycle({
      action: 'attach',
      cycle: cycle.id,
      run: $('cycle-unassigned').value,
    });
    if ($('cycle-attach-form').hidden) $('cycle-close').focus();
    notice('Run added to the active cycle.');
  } catch (error) {
    notice(error.message, true);
  }
});
async function downloadReport(path, input, fallback) {
  const response = await fetch(`/api/reports/${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Runner-Token': source.token,
    },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw new Error((await response.json()).error);
  const filename = response.headers
    .get('Content-Disposition')
    ?.split("UTF-8''")[1];
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = filename ? decodeURIComponent(filename) : fallback;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function archiveStatus(id, message, error = false) {
  $(id).textContent = message;
  $(id).classList.toggle('error', error);
}

$('report-zip').addEventListener('click', async () => {
  if (!source || busy || archiveBusy) return;
  archiveBusy = true;
  cycleControls();
  notice('Preparing the report ZIP…');
  try {
    await downloadReport(
      'zip',
      { language: document.documentElement.lang },
      'test-report.zip',
    );
    notice('Report ZIP ready.');
  } catch (error) {
    notice(error.message, true);
  } finally {
    archiveBusy = false;
    cycleControls();
  }
});

const RETENTION_PRESETS = [1, 7, 30];
let retentionDays;

function retentionMessage(days) {
  return `Report folders older than ${days} ${days === 1 ? 'day' : 'days'} move to the Trash after each run.`;
}

function showRetentionChoice(days) {
  const preset = RETENTION_PRESETS.includes(days);
  $(`retention-${preset ? days : 'custom'}`).checked = true;
  $('retention-custom-row').hidden = preset;
  $('retention-days').value = days;
  $('retention-days').removeAttribute('aria-invalid');
  $('retention-warning').hidden = days !== 1;
}

function applyRetention(days) {
  retentionDays = days;
  showRetentionChoice(days);
  const manual = $('prune-days');
  const useDefault = manual.value === manual.defaultValue;
  manual.defaultValue = String(days);
  if (useDefault) {
    manual.value = String(days);
    resetPrune();
  }
}

async function loadRetention() {
  if (retentionPending) return;
  retentionPending = true;
  cycleControls();
  $('retention-fields').disabled = true;
  archiveStatus('retention-status', 'Reading automatic retention…');
  try {
    const { days } = await api('reports/retention');
    applyRetention(days);
    archiveStatus('retention-status', retentionMessage(days));
  } catch {
    archiveStatus(
      'retention-status',
      'Could not read automatic retention. Reopen this dialog to try again.',
      true,
    );
  } finally {
    retentionPending = false;
    cycleControls();
    $('retention-fields').disabled = retentionDays === undefined;
  }
}

async function saveRetention(days, fromCustom = false) {
  if (retentionPending) return;
  const previous = retentionDays;
  const focus = document.activeElement;
  retentionPending = true;
  cycleControls();
  $('retention-fields').disabled = true;
  archiveStatus('retention-status', 'Saving automatic retention…');
  try {
    if (busy || archiveBusy)
      throw new Error('Wait for the current run or report export to finish.');
    const saved = await api('reports/retention', { days });
    applyRetention(saved.days);
    archiveStatus(
      'retention-status',
      retentionMessage(saved.days) +
        (saved.days < previous
          ? ' This shorter period takes effect after the next run.'
          : ''),
    );
  } catch (error) {
    if (!fromCustom) showRetentionChoice(previous);
    archiveStatus(
      'retention-status',
      error instanceof TypeError
        ? 'Could not save automatic retention.'
        : error.message,
      true,
    );
  } finally {
    retentionPending = false;
    cycleControls();
    $('retention-fields').disabled = false;
    if (
      $('reports-dialog').open &&
      (document.activeElement === document.body ||
        document.activeElement === focus) &&
      $('retention-form').contains(focus)
    ) {
      const selected = $('retention-fields').querySelector('input:checked');
      (focus.closest('[hidden]') ? selected : focus)?.focus();
    }
  }
}

$('retention-form').addEventListener('change', (event) => {
  if (event.target.name !== 'retention') return;
  const custom = event.target.value === 'custom';
  $('retention-custom-row').hidden = !custom;
  $('retention-warning').hidden = event.target.value !== '1';
  if (custom) {
    $('retention-days').removeAttribute('aria-invalid');
    archiveStatus('retention-status', retentionMessage(retentionDays));
  } else void saveRetention(Number(event.target.value));
});
$('retention-days').addEventListener('input', () => {
  if (!$('retention-days').hasAttribute('aria-invalid')) return;
  $('retention-days').removeAttribute('aria-invalid');
  archiveStatus('retention-status', retentionMessage(retentionDays));
});
$('retention-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!$('retention-custom').checked || retentionPending) return;
  const input = $('retention-days');
  if (!input.validity.valid) {
    input.setAttribute('aria-invalid', 'true');
    archiveStatus(
      'retention-status',
      'Enter a retention period from 1 to 36500 days.',
      true,
    );
    input.focus();
    return;
  }
  void saveRetention(input.valueAsNumber, true);
});

let prunePreview;
function resetPrune() {
  prunePreview = undefined;
  $('prune-list').hidden = true;
  $('prune-list').replaceChildren();
  $('prune-apply').hidden = true;
  archiveStatus('prune-status', '');
}
$('prune-days').addEventListener('input', resetPrune);
$('prune-form').addEventListener('submit', (event) => {
  event.preventDefault();
  void prune(false);
});
$('prune-apply').addEventListener('click', () => void prune(true));

async function prune(apply) {
  if (busy || archiveBusy || retentionPending || (apply && !prunePreview))
    return;
  const keepDays = Number($('prune-days').value);
  const signature = prunePreview?.signature;
  archiveBusy = true;
  cycleControls();
  resetPrune();
  archiveStatus(
    'prune-status',
    apply ? 'Deleting previewed folders…' : 'Checking report folders…',
  );
  try {
    const result = await api('reports/prune', { keepDays, apply, signature });
    const size = fileSize(result.bytes);
    const count = result.folders.length;
    const folders = `${count} ${count === 1 ? 'folder' : 'folders'}`;
    if (apply) {
      archiveStatus('prune-status', `Deleted ${folders} (${size}).`);
      void loadReports();
    } else if (!count)
      archiveStatus('prune-status', 'No folders match this retention period.');
    else {
      prunePreview = result;
      archiveStatus(
        'prune-status',
        `Delete ${folders} (${size})? This cannot be undone.`,
      );
      $('prune-list').innerHTML =
        result.folders
          .slice(0, 20)
          .map((item) => `<li><code>${escape(item.path)}</code></li>`)
          .join('') +
        (count > 20 ? '<li>Showing the first 20 folders.</li>' : '');
      $('prune-list').hidden = false;
      $('prune-apply').hidden = false;
    }
  } catch (error) {
    archiveStatus('prune-status', error.message, true);
  } finally {
    archiveBusy = false;
    cycleControls();
  }
}

for (const [prefix, move] of [
  ['flaky', (step) => (flakyPage += step)],
  ['health-case', (step) => (healthCasePage += step)],
]) {
  for (const [button, step] of [
    ['prev', -1],
    ['next', 1],
  ]) {
    $(`${prefix}-${button}`).addEventListener('click', () => {
      move(step);
      renderHealth(regressionHistory);
      if ($(`${prefix}-${button}`).disabled)
        $(`${prefix}-${step < 0 ? 'next' : 'prev'}`).focus();
    });
  }
}
window.addEventListener('demoqa-language-change', () => {
  renderCycleOverview();
  if (!currentRun) return;
  $('causes-list').dataset.signature = '';
  resultSignature.clear();
  renderCauses(currentRun);
  filterResults();
});
window.addEventListener('focus', () => void loadHistory());
document
  .querySelector('a[href="#cycle"]')
  .addEventListener('click', () => void loadHistory());
document
  .querySelector('a[href="#health"]')
  .addEventListener('click', () => void loadHistory());
function setTheme(theme) {
  theme = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
  const label =
    theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
  $('theme').setAttribute('aria-label', label);
  $('theme').dataset.tip = label;
  if (tipTarget === $('theme')) showTip($('theme'));
}
try {
  setTheme(localStorage.getItem('demoqa-ui-theme') || 'light');
  $('guide').hidden =
    localStorage.getItem('demoqa-ui-guide-dismissed') === 'true';
} catch {
  setTheme('light');
}
$('theme').addEventListener('click', () => {
  const theme =
    document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  setTheme(theme);
  try {
    localStorage.setItem('demoqa-ui-theme', theme);
  } catch {}
});
function syncLocation() {
  const current = location.hash || '#catalog';
  for (const link of document.querySelectorAll('.header-actions a')) {
    if (link.getAttribute('href') === current)
      link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
}
window.addEventListener('hashchange', syncLocation);
syncLocation();

const COLLAPSIBLE_SECTIONS = [
  ['features', 'Features', 'feature-browser'],
  ['catalog', 'Test cases'],
  ['selection', 'Selected tests'],
  ['execution', 'Run results'],
  ['results', 'Tests in this run'],
  ['causes', 'Failures by cause'],
  ['cycle', 'Regression cycle'],
  ['health', 'Result history'],
].map(([id, name, prefix = id]) => ({
  id,
  name,
  bodyId: `${prefix}-body`,
  toggleId: `${prefix}-toggle`,
}));

const COLLAPSE_STORAGE_KEY = 'demoqa-runner-collapsed';

function readCollapsedSections() {
  try {
    const raw = localStorage.getItem(COLLAPSE_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
}

const collapsedSections = readCollapsedSections();

function writeCollapsedSections() {
  try {
    localStorage.setItem(
      COLLAPSE_STORAGE_KEY,
      JSON.stringify([...collapsedSections]),
    );
  } catch {}
}

function renderSectionCollapse({ id, bodyId, toggleId, name }) {
  const isCollapsed = collapsedSections.has(id);
  const toggle = $(toggleId);
  $(bodyId).hidden = isCollapsed;
  toggle.setAttribute('aria-expanded', String(!isCollapsed));
  const action = isCollapsed ? 'Expand' : 'Collapse';
  toggle.dataset.tip = `${action} ${name}`;
}

function ensureSectionExpanded(sectionId) {
  if (!collapsedSections.delete(sectionId)) return;
  renderSectionCollapse(
    COLLAPSIBLE_SECTIONS.find(({ id }) => id === sectionId),
  );
  writeCollapsedSections();
}

for (const config of COLLAPSIBLE_SECTIONS) {
  renderSectionCollapse(config);
  $(config.toggleId).addEventListener('click', () => {
    if (!collapsedSections.delete(config.id)) collapsedSections.add(config.id);
    renderSectionCollapse(config);
    writeCollapsedSections();
  });
}
document.addEventListener('click', (event) => {
  const section = event.target.closest('a[href^="#"]')?.hash.slice(1);
  if (SECTION_SHORTCUTS.includes(section)) ensureSectionExpanded(section);
});

void load();
