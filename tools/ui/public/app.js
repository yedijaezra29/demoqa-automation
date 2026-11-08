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
let resultOpen = new Map();
const resultSignature = new Map();
const featureLabel = (file) => {
  const label = file.split('/').slice(-2, -1)[0].replaceAll('-', ' ');
  return label.charAt(0).toUpperCase() + label.slice(1);
};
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
const caseTags = (item) =>
  item.tags.filter((tag) => tag !== `@${item.code}`).join(' ') || 'No tags';
const selectionHistory = [];
let savedDraft;
let polling = false;
let connected = false;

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
  const value = await response.json();
  if (!response.ok) throw new Error(value.error ?? 'The request failed.');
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
  const runnableCount = list.length;
  $('select-visible').disabled = busy || !runnableCount;
  $('select-visible').textContent = runnableCount
    ? `Select ${runnableCount} shown test${runnableCount === 1 ? '' : 's'}`
    : 'Select shown tests';
  $('clear-selection').disabled = busy || !selected.length;
  $('catalog-count').textContent =
    `${list.length} / ${source.cases.length} test`;
  $('features').innerHTML = files.length
    ? files
        .map((file) => {
          const cases = list.filter((item) => item.file === file);
          const runnable = cases;
          const checked =
            runnable.length > 0 &&
            runnable.every((item) => selected.includes(item.id));
          return `<details class="feature" data-file="${escape(file)}" ${open.has(file) || $('feature-filter').value === file ? 'open' : ''}>
      <summary><span class="feature-title">${escape(featureLabel(file))}</span> <span class="feature-count">${cases.length} test${cases.length === 1 ? '' : 's'}${cases.some((item) => selected.includes(item.id)) ? ` · ${cases.filter((item) => selected.includes(item.id)).length} selected` : ''}</span><span class="file">${escape(file)}</span></summary>
      <label class="feature-all"><input type="checkbox" data-feature="${escape(file)}" ${checked ? 'checked' : ''} ${busy || !runnable.length ? 'disabled' : ''}/>Select every test in this feature</label>
      ${cases.map((item) => `<div class="case-entry"><label class="case-row"><input type="checkbox" data-id="${escape(item.id)}" ${selected.includes(item.id) ? 'checked' : ''} ${busy ? 'disabled' : ''}/><span><span class="case-code">${escape(item.code || `Line ${item.line}`)}</span><span class="case-name">${escape(item.name)}</span><span class="case-group">${escape(caseTags(item))} · line ${item.line}</span></span></label><button class="preview-button" type="button" data-preview="${escape(item.id)}" aria-label="Show the steps of ${escape(item.code || item.name)}">Steps</button></div>`).join('')}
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
          `<option value="${escape(item.id)}">${escape(item.name)} (${item.ids.length}${item.missing.length ? `, ${item.missing.length} missing` : ''})</option>`,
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
    $('plan-detail').hidden = true;
    $('run').textContent = 'Run selection';
    return;
  }
  $('plan-summary').textContent = 'Checking the selection and run order…';
  try {
    const result = await api('plan', { ids: selected });
    if (version !== planning) return;
    plan = result;
    $('plan-summary').textContent =
      `${plan.cases.length} test${plan.cases.length === 1 ? '' : 's'} will run in the selected order.`;
    $('plan-cases').innerHTML = plan.cases
      .map(
        (item) =>
          `<li><strong>${escape(item.code || item.id)}</strong> ${escape(item.name)}<br/><span class="hint">${escape(item.id)}</span></li>`,
      )
      .join('');
    renderFeatures();
    $('plan-detail').hidden = false;
    $('run').textContent =
      `Run ${plan.cases.length} test${plan.cases.length === 1 ? '' : 's'}`;
    $('run').disabled = busy || !connected;
    $('copy-plan').disabled = false;
  } catch (error) {
    if (version === planning) {
      $('plan-summary').textContent = error.message;
      notice(error.message, true);
    }
  }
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
  $('run').disabled = busy || !plan || !connected;
  renderFeatures();
  renderSelection();
}

function codeLink(location, prefix = '') {
  if (!location) return '';
  const label = `${prefix}${location.label}`;
  return location.available
    ? `<a class="code-link" data-source="${escape(JSON.stringify(location))}" href="${escape(location.href)}" title="Open in VS Code">${escape(label)} <span aria-hidden="true">↗</span></a>`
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

function resultRow(item, info) {
  const failedSteps = item.steps.filter((step) => step.message);
  const hookError =
    item.error && !failedSteps.some((step) => step.message === item.error);
  const open =
    resultOpen.get(item.id) ?? ['RUNNING', 'FAILED'].includes(item.status);
  const reason = item.error
    ? (item.reasons?.[0] ?? item.error.split('\n')[0])
    : '';
  return `<details class="result" data-status="${escape(item.status)}" data-id="${escape(item.id)}" ${open ? 'open' : ''}>
          <summary><span class="status" data-status="${escape(item.status)}">${escape(statusLabel(item.status))}</span> <strong>${escape(info?.code || item.id)}</strong> ${escape(info?.name)}${reason ? `<span class="result-reason">${escape(reason)}</span>` : ''}</summary>
          <div class="result-meta"><p>Tags: ${escape(info?.tags?.join(' ') || 'No tags')}</p>${codeLink(item.scenario, 'Scenario: ')}</div>
          ${
            item.error
              ? `<section class="failure-summary" aria-label="Why it failed"><strong>Why it failed</strong>${failureReasons(item.reasons, item.error)}${codeLinks(item.links ?? [], 3)}</section>`
              : ''
          }
          <ol>${item.steps.map((step) => `<li class="step"><span class="status" data-status="${escape(step.status)}">${escape(statusLabel(step.status))}</span>${escape(step.text)}${step.message ? `${step.message !== item.error ? failureReasons(step.reasons, step.message) : ''}${technical(step.message, step.links)}` : ''}</li>`).join('')}</ol>
          ${hookError ? `<p class="error-text">Hook or scenario check failed</p>${technical(item.error, item.links)}` : ''}
        </details>`;
}

function renderResults(state) {
  const results = $('results');
  const byId = new Map(
    (state.plan?.cases ?? []).map((item) => [item.id, item]),
  );
  const rows = new Map(
    [...results.querySelectorAll(':scope > .result')].map((row) => [
      row.dataset.id,
      row,
    ]),
  );
  const ids = new Set(state.cases.map((item) => item.id));
  for (const [id, row] of rows)
    if (!ids.has(id)) {
      row.remove();
      resultSignature.delete(id);
    }
  let previous = null;
  for (const item of state.cases) {
    const info = byId.get(item.id);
    const signature = JSON.stringify([item, info]);
    let row = rows.get(item.id);
    if (!row || resultSignature.get(item.id) !== signature) {
      const template = document.createElement('template');
      template.innerHTML = resultRow(item, info);
      const next = template.content.firstElementChild;
      if (row) {
        const technicalOpen = [...row.querySelectorAll('.technical')].map(
          (detail) => detail.open,
        );
        next
          .querySelectorAll('.technical')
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
}

function filterResults() {
  if (!currentRun) return;
  const isShown = (item) =>
    resultFilter === 'ALL' ||
    (resultFilter === 'OTHER'
      ? !['FAILED', 'PASSED'].includes(item.status)
      : item.status === resultFilter);
  const shown = new Set(
    currentRun.cases.filter(isShown).map((item) => item.id),
  );
  for (const row of document.querySelectorAll('.result'))
    row.hidden = !shown.has(row.dataset.id);
  $('result-empty').hidden = shown.size > 0;
  $('result-empty').textContent = currentRun.cases.length
    ? 'No tests with this status in the last run.'
    : 'Results show up here after you run tests.';
  for (const button of document.querySelectorAll('[data-result-filter]'))
    button.setAttribute(
      'aria-pressed',
      String(button.dataset.resultFilter === resultFilter),
    );
}

$('results').addEventListener('click', (event) => {
  const summary = event.target.closest('summary');
  const row = summary?.parentElement;
  if (row?.classList.contains('result'))
    resultOpen.set(row.dataset.id, !row.open);
});

document.querySelector('.logs').addEventListener('toggle', (event) => {
  if (event.target.open) $('log').scrollTop = $('log').scrollHeight;
});

$('result-toolbar').addEventListener('click', (event) => {
  const button = event.target.closest('[data-result-filter]');
  if (!button) return;
  resultFilter = button.dataset.resultFilter;
  filterResults();
});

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
  $('export-results').disabled = !state.cases.length;
  $('prepare-failed').disabled =
    active ||
    !connected ||
    !state.cases.some((item) => item.status === 'FAILED');
  if (currentRun?.id !== state.id) {
    resultFilter = 'ALL';
    resultOpen = new Map();
  }
  currentRun = state;
  $('execution').dataset.phase = state.phase;
  const failed = state.cases.filter((item) => item.status === 'FAILED').length;
  const passed = state.cases.filter((item) => item.status === 'PASSED').length;
  $('count-all').textContent = state.cases.length;
  $('count-failed').textContent = failed;
  $('count-passed').textContent = passed;
  $('count-other').textContent = state.cases.length - failed - passed;
  $('result-toolbar').hidden = !state.cases.length;
  $('execution-subtitle').textContent = failed
    ? 'Some tests failed'
    : state.phase === 'running'
      ? 'Updates while the run is going'
      : 'Test status and failure details';
  $('execution').dataset.outcome =
    failed || state.phase === 'failed'
      ? 'FAILED'
      : passed && passed === state.cases.length
        ? 'PASSED'
        : '';
  setBusy(['running', 'stopping', 'reporting'].includes(state.phase));
  $('stop').disabled = state.phase !== 'running';
  $('report').hidden = !state.report;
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
    ? ` ${counts.map((item) => `${item.n} ${statusLabel(item.status)}`).join(', ')}.`
    : '';
  $('run-status').textContent =
    `${phases[state.phase]}${state.cases.length ? ` ${done}/${state.cases.length} tests done.${countText}` : ''}${state.phase === 'stopped' ? ' A stopped run does not build a report.' : ''}${state.error ? ` ${state.error}` : ''}`;
  $('progress').max = state.cases.length || 1;
  $('progress').value = done;
  renderResults(state);
  filterResults();
  processLog(state);
}

async function poll() {
  try {
    const state = await api('state');
    connected = true;
    renderRun(state);
    $('run').disabled = busy || !plan;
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
  setTimeout(poll, 750);
}

async function load() {
  try {
    source = await api('catalog');
    $('workspace').textContent = source.root;
    $('workspace-content').hidden = false;
    $('load-error').hidden = true;
    const featureFiles = [...new Set(source.cases.map((item) => item.file))];
    $('feature-total').textContent = featureFiles.length;
    $('feature-navigation').innerHTML =
      `<button type="button" class="feature-nav-item" data-feature-filter="" aria-pressed="true"><span>All features</span><span>${source.cases.length}</span></button>` +
      featureFiles
        .map(
          (file) =>
            `<button type="button" class="feature-nav-item" data-feature-filter="${escape(file)}" aria-pressed="false" title="${escape(file)}"><span>${escape(featureLabel(file))}</span><span>${source.cases.filter((item) => item.file === file).length}</span></button>`,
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
    notice('Pick tests or load a suite to build a run.');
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
    `Selection restored.${missing ? ` Skipped ${missing} test${missing === 1 ? '' : 's'} that no longer exist. Check the latest catalog.` : ''}`,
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
  notice(`Loaded suite ${suite.name}.`);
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
    renderSelection();
    notice('Suite saved to test-suites.json.');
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
    !confirm(
      'Delete this suite? The .feature files and test cases stay as they are.',
    )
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
$('run').addEventListener('click', async () => {
  if (busy || !plan || !connected) return;
  setBusy(true);
  notice('Preparing the run…');
  try {
    renderRun(await api('run', { ids: selected }));
    $('execution-heading').focus();
    notice('Run started. The previous results were archived.');
  } catch (error) {
    setBusy(false);
    notice(error.message, true);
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
$('show-last-run').addEventListener('click', () => {
  hiddenRunId = undefined;
  if (latestRun) renderRun(latestRun);
});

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
  if (!plan) return;
  const text = [
    'Demoqa Tests run plan',
    `Workspace: ${source.root}`,
    `${plan.cases.length} test${plan.cases.length === 1 ? '' : 's'}.`,
    ...plan.cases.map(
      (item, index) =>
        `${index + 1}. ${item.code || item.id}: ${item.name}\n   ${item.id}`,
    ),
  ].join('\n');
  try {
    await navigator.clipboard.writeText(text);
    notice('Run plan copied. Copying does not run anything.');
  } catch {
    notice(
      'This browser blocked copying. The full plan is still under About to run.',
      true,
    );
  }
});
$('prepare-failed').addEventListener('click', () => {
  if (busy || !currentRun || !connected) return;
  const ids = currentRun.cases
    .filter((item) => item.status === 'FAILED')
    .map((item) => item.id);
  if (!ids.length) return;
  rememberSelection();
  selected = ids;
  loadedSuite = '';
  clearSuiteError();
  $('suite-select').value = '';
  $('suite-name').value = '';
  selectionChanged();
  $('selection-heading').focus();
  notice(
    'Failed tests are now the selection. Check the plan before running again.',
  );
});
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
    cases: currentRun.cases.map((item) => ({
      id: item.id,
      code: info.get(item.id)?.code,
      name: info.get(item.id)?.name,
      status: item.status,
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
        'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), [tabindex="0"]',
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
  $('preview-heading').textContent = `Steps of ${item.code || 'this test'}`;
  $('preview-name').textContent = item.name;
  $('preview-meta').textContent = `${item.id} · ${caseTags(item)}`;
  $('preview-steps').innerHTML =
    item.steps.map((step) => `<li>${escape(step)}</li>`).join('') ||
    '<li>This scenario has no steps.</li>';
  $('preview-dialog').showModal();
});
for (const id of ['catalog-heading', 'selection-heading', 'execution-heading'])
  $(id).tabIndex = -1;
document.addEventListener('keydown', (event) => {
  if (
    event.target.closest('input, textarea, select, [contenteditable="true"]') ||
    document.querySelector('dialog[open]')
  )
    return;
  if (event.ctrlKey || event.metaKey || event.repeat) return;
  const sectionNumber =
    /^Digit([123])$/.exec(event.code)?.[1] ??
    (/^[123]$/.test(event.key) ? event.key : undefined);
  if (event.key === '/' && !event.altKey && source) {
    event.preventDefault();
    $('search').focus();
  } else if (event.key === '?' && !event.altKey) {
    event.preventDefault();
    $('help-dialog').showModal();
  } else if (event.altKey && !event.shiftKey && sectionNumber) {
    const id = ['catalog-heading', 'selection-heading', 'execution-heading'][
      Number(sectionNumber) - 1
    ];
    if (!$(id).closest('[hidden]')) {
      event.preventDefault();
      $(id).focus();
    }
  }
});
$('reload').addEventListener('click', load);
function setTheme(theme) {
  theme = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
  $('theme').textContent = theme === 'dark' ? 'Tema terang' : 'Tema gelap';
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
void load();
