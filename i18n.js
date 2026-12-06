// Localized strings from _locales/<lang>/messages.json.
// Variables are written as {name} in the messages and filled in here.
function t(key, vars = {}) {
  let s = (typeof chrome !== 'undefined' && chrome.i18n?.getMessage(key)) || key;
  for (const [k, v] of Object.entries(vars)) s = s.split('{' + k + '}').join(String(v));
  return s;
}

if (typeof self !== 'undefined') self.t = t;
