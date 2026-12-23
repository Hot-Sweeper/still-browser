// The window's words for modules and pages without a window (still-strings.js holds them all).
let translate = null;

export function localize(key, values) {
  if (!translate) {
    const scope = {};
    Services.scriptloader.loadSubScript("resource://still/still-strings.js", scope);
    const make = scope.stillTranslator || globalThis.stillTranslator;
    translate = make(Services.prefs.getStringPref("still.language", "") || Services.locale.systemLocale || Services.locale.appLocaleAsBCP47);
  }
  return translate(key, values);
}
