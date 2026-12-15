"use strict";
// What went wrong (k), where (u), in which theme (t) and language (l). An
// error page shows under the failed page's address, so these are read from
// the error document's own address (documentURI), not location.
const q = new URLSearchParams((document.documentURI.split("?")[1] || location.search.slice(1)).split("#")[0]);
const kind = q.get("k") || "other";
const url = q.get("u") || "";
const de = (q.get("l") || "").startsWith("de");
document.documentElement.dataset.theme = q.get("t") || "dark";
document.documentElement.lang = de ? "de" : "en";
let host = url;
try { host = new URL(url).host.replace(/^www\./, ""); } catch (e) {}

const words = {
  en: {
    offline: ["You are offline", "Connect to the internet, then try again."],
    notfound: ["This site cannot be found", "Check the address for a typo."],
    noanswer: [`${host} did not answer`, "The site may be down or busy. Try again in a moment."],
    security: ["This connection is not private", `${host} sent a certificate Still cannot trust, so nothing was loaded.`],
    blocked: ["This site may harm you", "Still stopped it because it is known for phishing or harmful software."],
    crashed: ["This page stopped", "It closed unexpectedly. Loading it again usually works."],
    other: ["This page did not load", "Try again in a moment."],
    https: ["This site has no secure version", `Still opens pages only over HTTPS. ${host} does not offer it, so others on the network could read or change this page.`],
    again: "Try again", back: "Go back", http: "Continue to HTTP site"
  },
  de: {
    offline: ["Du bist offline", "Verbinde dich mit dem Internet und versuche es noch einmal."],
    notfound: ["Diese Seite wurde nicht gefunden", "Prüfe die Adresse auf Tippfehler."],
    noanswer: [`${host} hat nicht geantwortet`, "Die Seite ist vielleicht gerade nicht erreichbar. Versuche es gleich noch einmal."],
    security: ["Diese Verbindung ist nicht privat", `${host} hat ein Zertifikat gesendet, dem Still nicht vertraut. Es wurde nichts geladen.`],
    blocked: ["Diese Seite könnte dir schaden", "Still hat sie gestoppt, weil sie für Phishing oder Schadsoftware bekannt ist."],
    crashed: ["Diese Seite wurde beendet", "Sie hat sich unerwartet geschlossen. Neu laden hilft meistens."],
    other: ["Diese Seite wurde nicht geladen", "Versuche es gleich noch einmal."],
    https: ["Diese Seite hat keine sichere Version", `Still öffnet Seiten nur über HTTPS. ${host} bietet es nicht an, daher könnten andere im Netzwerk diese Seite mitlesen oder verändern.`],
    again: "Erneut versuchen", back: "Zurück", http: "Weiter zur HTTP-Seite"
  }
}[de ? "de" : "en"];

const [title, body] = words[kind] || words.other;
document.title = title;
document.getElementById("title").textContent = title;
document.getElementById("body").textContent = body;
document.getElementById("address").textContent = kind === "notfound" || kind === "noanswer" ? url : "";
const unsafe = kind === "security" || kind === "blocked" || kind === "https";
const button = document.getElementById("again");
button.textContent = unsafe ? words.back : words.again;
button.addEventListener("click", () => {
  if (unsafe) history.back();
  else if (url) location.href = url;
  else location.reload();
});

// HTTPS only: going on over plain HTTP is a choice, quieter than going back.
// The app checks that this notice was shown for this page (web/Slots.kt).
if (kind === "https" && url) {
  const http = document.createElement("button");
  http.type = "button";
  http.className = "quiet";
  http.textContent = words.http;
  http.addEventListener("click", () => { location.href = "still-http:" + encodeURIComponent(url); });
  button.after(http);
}
