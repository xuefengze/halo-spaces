browser.mailCards.start({
  version: browser.runtime.getManifest().version,
});

// Update nicht im laufenden Betrieb einspielen (sonst stellt halo.spaces kurz
// alles zurück, bis die neue Version läuft): Thunderbird hält es dann bis zum
// nächsten Start zurück, halo.spaces zeigt einen Hinweis (roter Punkt)
browser.runtime.onUpdateAvailable.addListener(details => {
  browser.mailCards.updateReady(details.version);
});

// Brücke zu CardBook (browser.runtime.sendMessage gibt es nur im Hintergrundskript)
const CARDBOOK_ID = "cardbook@vigneau.philippe";
if (browser.mailCards.onCardBookRequest) {
  browser.mailCards.onCardBookRequest.addListener(async req => {
    try {
      const result = await browser.runtime.sendMessage(CARDBOOK_ID, req.message);
      await browser.mailCards.cardBookResponse(req.id, result ?? null, "");
    } catch (e) {
      await browser.mailCards.cardBookResponse(req.id, null, String(e?.message || e || "error"));
    }
  });
}
