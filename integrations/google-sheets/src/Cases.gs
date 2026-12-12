var SEALBOX_BATCH = 500;
var SEALBOX_SPECIAL = { reference: true, cluster: true, tags: true, source: true };

function sealboxCell_(value) {
  if (value instanceof Date) return value.toISOString();
  return value;
}

function rowsToCases_(values) {
  if (!values || values.length < 2) throw new Error('Select a header row and at least one row of cases.');
  var header = values[0].map(function (h) { return String(h).trim(); });
  var inputs = header.filter(function (h) { return h && !SEALBOX_SPECIAL[h] && h.indexOf('reference.') !== 0; });
  var refs = header.filter(function (h) { return h.indexOf('reference.') === 0; });
  if (!inputs.length) throw new Error('Name at least one input column in the header row.');
  var cases = [];
  for (var r = 1; r < values.length; r++) {
    var row = {};
    header.forEach(function (h, i) { if (h && values[r][i] !== '' && values[r][i] !== null) row[h] = sealboxCell_(values[r][i]); });
    if (!inputs.some(function (h) { return h in row; })) continue;
    var item = {};
    if (inputs.length === 1) {
      item.input = row[inputs[0]];
    } else {
      item.input = {};
      inputs.forEach(function (h) { if (h in row) item.input[h] = row[h]; });
    }
    if ('reference' in row) {
      item.reference = row.reference;
    } else if (refs.length) {
      item.reference = {};
      refs.forEach(function (h) { if (h in row) item.reference[h.slice('reference.'.length)] = row[h]; });
    }
    if ('cluster' in row) item.cluster = String(row.cluster).slice(0, 120);
    if ('tags' in row) item.tags = String(row.tags).split(',').map(function (t) { return t.trim().toLowerCase(); }).filter(function (t) { return /^[a-z0-9:_-]{1,40}$/.test(t); }).slice(0, 12);
    if ('source' in row) item.source = String(row.source).slice(0, 80);
    cases.push(item);
  }
  return cases;
}

function sendSelectionAsCases(suite) {
  var slug = String(suite || '').trim();
  if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(slug)) throw new Error('Suite names are lowercase letters, digits and dashes.');
  var range = SpreadsheetApp.getActiveRange();
  if (!range) throw new Error('Select the rows to send, with the header row on top.');
  var cases = rowsToCases_(range.getValues());
  var added = 0;
  for (var i = 0; i < cases.length; i += SEALBOX_BATCH) {
    var res = sealboxCall_('post', '/suites/' + encodeURIComponent(slug) + '/cases', { cases: cases.slice(i, i + SEALBOX_BATCH) });
    added += res.added;
  }
  return { added: added, suite: slug };
}

function sendSelectionPrompt() {
  var ui = SpreadsheetApp.getUi();
  var answer = ui.prompt('Send cases to Sealbox', 'Which suite should these rows go to?', ui.ButtonSet.OK_CANCEL);
  if (answer.getSelectedButton() !== ui.Button.OK) return;
  try {
    var out = sendSelectionAsCases(answer.getResponseText());
    ui.alert('Sent ' + out.added + ' cases to ' + out.suite + '. Seal the suite in Sealbox before deciding on them.');
  } catch (err) {
    ui.alert(err.message);
  }
}
