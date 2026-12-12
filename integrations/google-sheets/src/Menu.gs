function onOpen(e) {
  SpreadsheetApp.getUi()
    .createAddonMenu()
    .addItem('Send selected rows as cases', 'sendSelectionPrompt')
    .addItem('Review answers', 'showReviews')
    .addSeparator()
    .addItem('Settings', 'showSettings')
    .addToUi();
}

function onInstall(e) {
  onOpen(e);
}

function showSettings() {
  var html = HtmlService.createHtmlOutputFromFile('Settings').setTitle('Sealbox settings');
  SpreadsheetApp.getUi().showSidebar(html);
}

function showReviews() {
  var html = HtmlService.createHtmlOutputFromFile('Review').setTitle('Sealbox reviews');
  SpreadsheetApp.getUi().showSidebar(html);
}

function settingsView() {
  var s = sealboxSettings_();
  return { url: s.url, workspace: s.workspace, hasSheetKey: !!s.sheetKey, hasUserKey: !!s.userKey };
}

function saveSettings(form) {
  var url = String(form.url || SEALBOX_DEFAULT_URL).trim();
  if (!/^https:\/\//.test(url)) throw new Error('The Sealbox address must start with https://');
  var workspace = String(form.workspace || '').trim();
  if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(workspace)) throw new Error('The workspace is the short name in your Sealbox address, like acme.');
  var doc = PropertiesService.getDocumentProperties();
  doc.setProperties({ 'sealbox.url': url, 'sealbox.workspace': workspace });
  if (form.sheetKey) doc.setProperty('sealbox.sheetKey', String(form.sheetKey).trim());
  if (form.userKey) PropertiesService.getUserProperties().setProperty('sealbox.userKey', String(form.userKey).trim());
  return settingsView();
}
