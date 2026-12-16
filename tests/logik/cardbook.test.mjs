// CardBook-Anbindung (api/grundlagen.js): Kontakte, Fotos, vCard-Erzeugung und automatischer Rückfall
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { lade } from "./lader.mjs";

const plain = o => JSON.parse(JSON.stringify(o));

test("CardBookBridge.normalizeContact: headerContacts-Format und ungültige Foto-URLs", () => {
  const { CardBookBridge } = lade();
  assert.deepEqual(
    plain(CardBookBridge.normalizeContact({ found: true, displayName: "  Anna Muster  ", photoURL: "data:image/png;base64,AAAA" })),
    { found: true, displayName: "Anna Muster", photoURL: "data:image/png;base64,AAAA" }
  );
  assert.deepEqual(
    plain(CardBookBridge.normalizeContact({ found: true, displayName: "Bob", photoURL: "javascript:alert(1)" })),
    { found: true, displayName: "Bob", photoURL: null }
  );
  assert.deepEqual(
    plain(CardBookBridge.normalizeContact({ found: false })),
    { found: false, displayName: "", photoURL: null }
  );
});

test("CardBookBridge.normalizeContact: smartTemplates-Array (Listen überspringen, Base64-Foto)", () => {
  const { CardBookBridge } = lade();
  const res = CardBookBridge.normalizeContact([
    { isAList: true, fn: "Team" },
    { isAList: false, fn: "", firstname: "Max", lastname: "Beispiel", photo: { value: "AQID", extension: "jpg" } },
  ]);
  assert.deepEqual(plain(res), {
    found: true,
    displayName: "Max Beispiel",
    photoURL: "data:image/jpeg;base64,AQID",
  });
});

test("CardBookBridge.buildVCard: Name, Maskierung und Rückfall ohne Namen", () => {
  const { CardBookBridge } = lade();
  const vc = CardBookBridge.buildVCard("Anna, Muster; Jr.", "anna@example.org");
  assert.match(vc, /^BEGIN:VCARD\r\nVERSION:3\.0\r\n/);
  assert.match(vc, /FN:Anna\\, Muster\\; Jr\.\r\n/);
  assert.match(vc, /EMAIL;TYPE=INTERNET:anna@example\.org\r\n/);
  assert.match(vc, /END:VCARD\r\n$/);

  const fallback = CardBookBridge.buildVCard("", "max.mustermann@example.org");
  assert.match(fallback, /FN:max mustermann\r\n/);
  assert.match(fallback, /N:mustermann;max;;;\r\n/);
});

test("CardBookBridge: lookup über Hintergrundbrücke, Zwischenspeicher und automatisches Abschalten", async () => {
  const { CardBookBridge } = lade();
  let calls = 0;
  CardBookBridge.requestHandlers.add(req => {
    calls++;
    if (req.message.query == "smartTemplates.getContactsFromMail") {
      CardBookBridge.resolveExternal(req.id, [{ fn: "Erika Muster", photo: { value: "R0lGOD", extension: "gif" } }], "");
    }
  });

  // Inaktiv: liefert null und fragt CardBook nicht an
  assert.equal(await CardBookBridge.lookup("erika@example.org"), null);
  assert.equal(calls, 0);

  // Aktiv: lädt einmal und speichert im Zwischenspeicher
  CardBookBridge.setActive(true);
  const first = await CardBookBridge.lookup("Erika@Example.org");
  assert.deepEqual(plain(first), { found: true, displayName: "Erika Muster", photoURL: "data:image/gif;base64,R0lGOD" });
  assert.deepEqual(plain(CardBookBridge.peek("erika@example.org")), plain(first));
  const second = await CardBookBridge.lookup("erika@example.org");
  assert.deepEqual(plain(second), plain(first));
  assert.equal(calls, 1);

  // Deaktiviert: Cache geleert, peek() wieder undefined
  CardBookBridge.setActive(false);
  assert.equal(CardBookBridge.peek("erika@example.org"), undefined);
});

test("CardBookBridge.addContact: legt vCard im ersten beschreibbaren Adressbuch an", async () => {
  const { CardBookBridge } = lade();
  const sent = [];
  CardBookBridge.requestHandlers.add(req => {
    sent.push(req.message);
    if (req.message.query == "simpleMailRedirection.getAddressBooks") {
      CardBookBridge.resolveExternal(req.id, [
        { id: "ro", name: "Schreibgeschützt", readonly: true },
        { id: "rw", name: "Privat", readonly: false },
      ], "");
    } else if (req.message.query == "myphoneexplorer.addContact") {
      CardBookBridge.resolveExternal(req.id, 42, "");
    } else if (req.message.query == "myphoneexplorer.refreshCBView") {
      CardBookBridge.resolveExternal(req.id, true, "");
    }
  });

  CardBookBridge.setActive(true);
  const ok = await CardBookBridge.addContact({ name: "Clara Neu", email: "clara@example.org" }, null);
  assert.equal(ok, true);
  assert.equal(sent.length, 3);
  assert.equal(sent[1].query, "myphoneexplorer.addContact");
  assert.equal(sent[1].dirPrefId, "rw");
  assert.match(sent[1].vCard, /FN:Clara Neu\r\n/);
  assert.equal(sent[2].query, "myphoneexplorer.refreshCBView");
  assert.equal(sent[2].dirPrefId, "rw");
});

test("AvatarResolver.fromAddressBook: nutzt CardBook wenn aktiv und Thunderbirds Adressbuch wenn inaktiv", async () => {
  const { CardBookBridge, AvatarResolver, context } = lade();
  let tbLookups = 0;
  vm.runInContext(`MailServices.ab.cardForEmailAddress = email => {
    globalThis.__tbLookups = (globalThis.__tbLookups || 0) + 1;
    return email == "tb@example.org" ? { photoURL: "data:image/png;base64,TB", emailAddresses: [] } : null;
  };`, context);
  const resolver = new AvatarResolver(() => null);

  // CardBook aus → Thunderbird-Adressbuch wird genutzt
  assert.equal(await resolver.fromAddressBook("tb@example.org"), "data:image/png;base64,TB");
  tbLookups = vm.runInContext("globalThis.__tbLookups", context);
  assert.equal(tbLookups, 1);

  // CardBook an → nur CardBook, kein Zugriff mehr auf Thunderbirds Adressbuch
  CardBookBridge.requestHandlers.add(req => {
    if (req.message.mail == "cb@example.org") {
      CardBookBridge.resolveExternal(req.id, [{ fn: "CB", photo: { value: "Q0I=", extension: "png" } }], "");
    } else {
      CardBookBridge.resolveExternal(req.id, [], "");
    }
  });
  CardBookBridge.setActive(true);
  assert.equal(await resolver.fromAddressBook("cb@example.org"), "data:image/png;base64,Q0I=");
  assert.equal(await resolver.fromAddressBook("tb@example.org"), null);
  assert.equal(vm.runInContext("globalThis.__tbLookups", context), 1);
});

test("CardBookSpace: erkennt den CardBook-Bereich und nimmt ihn aus dem fünften Bereich heraus", () => {
  const { CardBookBridge, CardBookSpace, FifthSpace } = lade();
  const cbSpace = { isExtensionSpace: true, name: "cardbook_vigneau_philippe-spacesToolbar-1", button: { title: "CardBook" }, extension: { id: "cardbook@vigneau.philippe" } };
  const otherSpace = { isExtensionSpace: true, name: "other-space", button: { title: "Other" }, extension: { id: "other@example.org" } };
  const win = { gSpacesToolbar: { spaces: [cbSpace, otherSpace] } };

  assert.equal(CardBookSpace.isCardBookSpace(cbSpace), true);
  assert.equal(CardBookSpace.isCardBookSpace(otherSpace), false);
  assert.equal(CardBookSpace.findSpace(win), cbSpace);

  // Aktiv: FifthSpace wählt nicht CardBook (das schon auf dem Adressbuch-Platz sitzt)
  CardBookBridge.setActive(true);
  assert.equal(FifthSpace.addonChoice(win)?.name, "other-space");
});

test("CardBookBridge.searchContacts: normalisiert CardBook-Kontakte und filtert Listen", async () => {
  const { CardBookBridge } = lade();
  CardBookBridge.requestHandlers.add(req => {
    if (req.message.query == "simpleMailRedirection.contacts") {
      CardBookBridge.resolveExternal(req.id, [
        { isAList: true, fn: "Team", emails: ["team@example.org"] },
        { isAList: false, cbid: "ab1::1", fn: "武文杨", email: [[["wu@huawei.com"], ["WORK"]], [["wu2@example.com"], ["HOME"]]] },
      ], "");
    }
  });
  CardBookBridge.setActive(true);
  const res = await CardBookBridge.searchContacts("武");
  assert.deepEqual(plain(res), [
    { name: "武文杨", address: "wu@huawei.com", addresses: ["wu@huawei.com", "wu2@example.com"], card: "ab1::1" },
  ]);
});

test("searchBarFilters + searchFilterSpecs: leere Felder entfallen, Wörter & Datum & CardBook-Adressen werden kombiniert", () => {
  const { searchBarFilters, searchFilterSpecs } = lade();
  assert.deepEqual(plain(searchBarFilters({})), []);

  const filters = searchBarFilters({
    from: "武文杨",
    fromAddresses: ["wu@huawei.com", "wu2@example.com"],
    to: "",
    text: "报价 2026",
    dateFrom: "2026-12-01",
    dateTo: "2026-12-11",
  });
  const specs = plain(searchFilterSpecs(filters));
  assert.equal(specs.length, 5);
  assert.deepEqual(specs[0], { attrib: "Sender", value: "wu@huawei.com", values: ["wu@huawei.com", "wu2@example.com"] });
  assert.deepEqual(specs[1], { attribs: ["Subject", "Body"], value: "报价" });
  assert.deepEqual(specs[2], { attribs: ["Subject", "Body"], value: "2026" });
  assert.equal(specs[3].attrib, "Date");
  assert.equal(specs[3].op, "IsAfter");
  assert.equal(specs[4].attrib, "Date");
  assert.equal(specs[4].op, "IsBefore");
  assert.ok(specs[4].dateMs > specs[3].dateMs);
});
