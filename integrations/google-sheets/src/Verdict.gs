var SEALBOX_VERDICT_TTL = 60;

function sealboxVerdictOne_(reference, detail) {
  var ref = String(reference || '').trim();
  if (!ref) return '';
  var param = /^[A-Za-z][A-Za-z0-9_]+-\d+$/.test(ref) ? 'jira=' + encodeURIComponent(ref.toUpperCase()) : 'change=' + encodeURIComponent(ref);
  var cache = CacheService.getDocumentCache();
  var cacheKey = 'sealbox:' + param;
  var hit = cache.get(cacheKey);
  var gate = hit ? JSON.parse(hit) : sealboxCall_('get', '/gate?' + param, undefined, 'sheet');
  if (!hit) cache.put(cacheKey, JSON.stringify(gate), SEALBOX_VERDICT_TTL);
  if (detail === 'reasons') {
    return gate.arms.map(function (a) { return a.reasons.join('. '); }).filter(String).join(' | ');
  }
  if (detail === 'url') return gate.url;
  return gate.verdict;
}

function SEALBOX_VERDICT(reference, detail) {
  if (Array.isArray(reference)) {
    return reference.map(function (row) {
      return row.map(function (cell) { return sealboxVerdictOne_(cell, detail); });
    });
  }
  return sealboxVerdictOne_(reference, detail);
}
