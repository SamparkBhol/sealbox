var SEALBOX_DEFAULT_URL = 'https://sealbox.sampark-bhol.workers.dev';

function sealboxSettings_() {
  var doc = PropertiesService.getDocumentProperties();
  var user = PropertiesService.getUserProperties();
  return {
    url: (doc.getProperty('sealbox.url') || SEALBOX_DEFAULT_URL).replace(/\/+$/, ''),
    workspace: doc.getProperty('sealbox.workspace') || '',
    sheetKey: doc.getProperty('sealbox.sheetKey') || '',
    userKey: user.getProperty('sealbox.userKey') || ''
  };
}

function sealboxCall_(method, path, body, keyKind) {
  var s = sealboxSettings_();
  var key = keyKind === 'sheet' ? s.sheetKey : s.userKey || s.sheetKey;
  if (!s.workspace || !key) throw new Error('Open Sealbox > Settings and add the workspace and an access key first.');
  var options = {
    method: method,
    muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' }
  };
  if (body !== undefined) {
    options.contentType = 'application/json';
    options.payload = JSON.stringify(body);
    options.headers['Idempotency-Key'] = Utilities.getUuid();
  }
  var url = s.url + '/v1/w/' + encodeURIComponent(s.workspace) + path;
  for (var attempt = 0; ; attempt++) {
    var res = UrlFetchApp.fetch(url, options);
    var status = res.getResponseCode();
    if ((status === 429 || status >= 500) && attempt < 2) {
      Utilities.sleep(1000 * (attempt + 1));
      continue;
    }
    var text = res.getContentText();
    var data = text ? JSON.parse(text) : null;
    if (status >= 200 && status < 300) return data;
    var message = data && data.error && data.error.message ? data.error.message : 'no details';
    throw new Error('Sealbox answered ' + status + ': ' + message);
  }
}
