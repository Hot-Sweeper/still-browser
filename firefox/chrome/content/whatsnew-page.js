// What's new (whatsnew.html): once loaded, the page tells the window
// (still-window.js, StillChrome.whatsNew.ready), which calls showWhatsNew
// with the release's notes and its theme; StillUI draws them.
// Pictures are named relative to whatsnew.json (whatsnew/ beside this page),
// and only plain names inside that folder count.
"use strict";

const NOTES_BASE = new URL("whatsnew/", location.href);

function localMedia(media) {
  const src = String(media?.src || "");
  if (!/^\w[\w./-]*$/.test(src) || src.split("/").includes("..")) return null;
  return { ...media, src: new URL(src, NOTES_BASE).href };
}

function withLocalMedia(notes) {
  const fix = (items) => (Array.isArray(items) ? items.map((item) => {
    if (!item?.media) return item;
    const media = localMedia(item.media);
    const copy = { ...item };
    if (media) copy.media = media;
    else delete copy.media;
    return copy;
  }) : []);
  return { ...notes, new: fix(notes.new), changed: fix(notes.changed), removed: fix(notes.removed) };
}

// eslint-disable-next-line no-unused-vars
function showWhatsNew(notes, { theme, lang }, onClosed) {
  if (["light", "dark", "oled"].includes(theme)) document.documentElement.dataset.stillTheme = theme;
  document.documentElement.lang = lang;
  // Without a picture of its own the release shows Still's mark.
  const mark = document.createElement("img");
  Object.assign(mark, { src: "still-mark.svg", alt: "", width: 72, height: 72 });
  window.StillUI.whatsNew(withLocalMedia(notes || {}), { phone: false, lang, picture: mark, onClose: onClosed });
}
window.showWhatsNew = showWhatsNew;
window.parent.StillChrome?.whatsNew?.ready(window);
