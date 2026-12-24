(() => {
  const labels = {
    en: {
      title: 'Regression overview',
      runTitle: 'Results overview',
      run: 'Report run',
      recent: 'Last 7 days',
      period: 'Last {period}',
      progress: 'Tests run',
      passRate: 'Pass rate of tests run',
      cyclePassRate: 'Pass rate across the cycle',
      groupTitle: 'Failures by category',
      triage: 'To triage',
      knownGroup: 'Known defect',
      environment: 'Environment',
      features: 'Feature matrix',
      feature: 'Feature',
      executed: 'Run',
      planned: 'Planned',
      recorded: 'Recorded',
      failed: 'Failed',
      trend: 'Closed cycles',
      trendKey: 'Run / planned · pass rate',
      cycle: 'All runs in cycle {name}',
      cyclePeriod: 'Last {period} in cycle {name}',
      empty: 'No results in this period.',
      new: 'New',
      known: 'Known {defect}',
      retest: 'Request retest / closure for {defect}',
    },
    id: {
      title: 'Ringkasan regresi',
      runTitle: 'Ringkasan hasil',
      run: 'Run pada report ini',
      recent: '7 hari terakhir',
      period: '{period} terakhir',
      progress: 'Test sudah dijalankan',
      passRate: 'Persentase lulus dari test yang sudah jalan',
      cyclePassRate: 'Persentase lulus gabungan siklus',
      groupTitle: 'Kegagalan per kategori',
      triage: 'Perlu triase',
      knownGroup: 'Defect diketahui',
      environment: 'Lingkungan',
      features: 'Matriks feature',
      feature: 'Feature',
      executed: 'Sudah run',
      planned: 'Cakupan',
      recorded: 'Tercatat',
      failed: 'Gagal',
      trend: 'Siklus yang sudah ditutup',
      trendKey: 'Sudah run / cakupan · persentase lulus',
      cycle: 'Gabungan semua run di siklus {name}',
      cyclePeriod: '{period} terakhir di siklus {name}',
      empty: 'Belum ada hasil pada periode ini.',
      new: 'Baru',
      known: 'Known {defect}',
      retest: 'Minta retest / close {defect}',
    },
  };
  const esc = (value) =>
    String(value ?? '').replace(
      /[&<>"']/g,
      (char) =>
        ({
          '&': '&amp;',
          '<': '&lt;',
          '>': '&gt;',
          '"': '&quot;',
          "'": '&#39;',
        })[char],
    );

  function mark(item, lang) {
    if (!item) return '';
    const text = labels[lang][item.kind].replace(
      '{defect}',
      item.defect ?? '?',
    );
    return `<span class="demoqa-known" data-no-translate data-kind="${item.kind}">${esc(text)}</span>`;
  }

  function overview(data, lang, context = 'run', days) {
    if (!data) return '';
    const words = labels[lang];
    const number = new Intl.NumberFormat(lang);
    const percent = new Intl.NumberFormat(lang, {
      style: 'percent',
      maximumFractionDigits: 1,
    });
    const num = (n) => number.format(n);
    const rate = (passed, executed) =>
      executed ? percent.format(passed / executed) : '−';
    const compact = context === 'print';
    const period = `${num(days)} ${lang === 'id' ? 'hari' : days === 1 ? 'day' : 'days'}`;
    const scope = data.cycle
      ? (days ? words.cyclePeriod : words.cycle)
          .replace('{period}', period)
          .replace('{name}', () => data.cycle)
      : context === 'recent'
        ? days
          ? words.period.replace('{period}', period)
          : words.recent
        : words.run;
    const rows = compact ? data.features.slice(0, 10) : data.features;
    const features = rows
      .map(
        (row) =>
          `<tr><th scope="row">${esc(row.feature.replace(/-/g, ' ').replace(/^./, (letter) => letter.toUpperCase()))}</th><td>${num(row.executed)}</td><td>${num(row.planned)}</td><td>${num(row.failed)}</td></tr>`,
      )
      .join('');
    const trend =
      data.trend.length >= 2
        ? `<section class="demoqa-overview-trend"><h3>${words.trend}</h3><p>${words.trendKey}</p><ul>${data.trend
            .map(
              (row) =>
                `<li><strong>${esc(row.cycle)}</strong><span>${num(row.executed)}/${num(row.planned)} · ${rate(row.passed, row.executed)}</span></li>`,
            )
            .join('')}</ul></section>`
        : '';
    const progress = data.cycle
      ? `<div><b>${num(data.executed)} <small>/ ${num(data.planned)}</small></b><span>${words.progress}</span><progress value="${data.executed}" max="${data.planned}" aria-label="${words.progress}"></progress></div>`
      : `<div><b>${num(data.executed)}</b><span>${words.progress}</span></div>`;
    return `<div class="demoqa-overview" data-scope="${data.cycle ? 'cycle' : 'run'}"><header class="demoqa-overview-head">
        <div><h2>${data.cycle ? words.title : words.runTitle}</h2><p>${esc(scope)}</p></div>
        <div class="demoqa-overview-metrics">${progress}<div><b>${rate(data.passed, data.executed)}</b><span>${data.cycle && !days ? words.cyclePassRate : words.passRate}</span></div></div>
      </header>
      <dl class="demoqa-overview-groups" aria-label="${words.groupTitle}">${[
        ['triage', 'triage', ['defect', 'check']],
        ['known', 'knownGroup', ['known']],
        ['environment', 'environment', ['environment']],
      ]
        .map(
          ([category, label, groups]) =>
            `<div data-overview-group="${category}"><dt>${words[label]}</dt><dd>${num(groups.reduce((sum, group) => sum + (data.groups[group] ?? 0), 0))}</dd></div>`,
        )
        .join('')}</dl>
      <div class="demoqa-overview-columns">
        <section><h3>${words.features}</h3>${rows.length ? `<table><thead><tr><th scope="col">${words.feature}</th><th scope="col">${words.executed}</th><th scope="col">${data.cycle ? words.planned : words.recorded}</th><th scope="col">${words.failed}</th></tr></thead><tbody>${features}</tbody></table>` : `<p>${words.empty}</p>`}</section>
        ${trend}
      </div></div>`;
  }

  window.runOverview = overview;
  window.knownMark = mark;
})();
