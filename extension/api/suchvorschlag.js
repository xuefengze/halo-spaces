/* Teil von implementation.js (Experiment-API mailCards), geladen mit
 * loadPart("suchvorschlag.js"); läuft in derselben Umgebung, alle Namen von dort
 * (Services, MailServices, tr, log …) gelten hier wie eigene.
 *
 * Mail-Suche: Vorschlagsmenü unter dem Suchfeld oben zum Eingrenzen der Suche
 * (Personen, „Subject contains“, „Message contains“, frühere Suchen) und die
 * gewählten Eingrenzungen als graue Kapseln im Feld. Reine Hilfen stehen oben
 * (searchSuggestRows, searchRecentAdd, searchFilterSpecs, searchGroupTerms,
 * searchCapText), die
 * Oberfläche in der Klasse EnhancerSuchvorschlag; implementation.js übernimmt
 * deren Methoden auf CardEnhancer.prototype.
 */

"use strict";

// frühere Suchen (nur lokal, die letzten zehn)
const SEARCH_RECENT_PREF = "extensions.mailcards.searchRecent";
const SEARCH_RECENT_MAX = 10;
// Zeilen im Vorschlagsmenü
const SEARCH_SUGGEST_MAX = 8;
const SEARCH_SUGGEST_PERSONS = 3;
// Eingrenzungen: Bezeichnung in der Kapsel und Suchfeld von Thunderbird
// (nsMsgSearchAttrib); Personen je nach Wahl From / To / Any
const SEARCH_FILTER_KINDS = {
  subject: { label: "Subject", attrib: "Subject" },
  body: { label: "Message", attrib: "Body" },
};
const SEARCH_PERSON_FIELDS = {
  from: { label: "From", attrib: "Sender" },
  to: { label: "To", attrib: "ToOrCC" },
  any: { label: "Any", attrib: "AllAddresses" },
};

// Zeilen des Vorschlagsmenüs zum getippten Text: zuerst Personen (jede
// Adresse nur einmal, eine Zeile je Kontakt – alle Adressen desselben
// Kontakts und dieselbe Adresse aus mehreren Adressbüchern oder gesammelten
// Adressen in einer Zeile; zwei Kontakte mit gleichem Namen bleiben zwei
// Zeilen –, höchstens drei, nur der Name), dann „Subject contains“
// und „Message contains“, zuletzt frühere Suchen, die den Text enthalten
function searchSuggestRows(text, persons = [], recent = [], max = SEARCH_SUGGEST_MAX) {
  const term = (text || "").trim();
  if (!term) {
    return [];
  }
  const rows = [];
  const seen = new Map(); // Adresse → Zeile
  const byCard = new Map(); // Kontakt → Zeile
  for (const p of persons || []) {
    const address = (p?.address || "").trim();
    const key = address.toLowerCase();
    if (!address.includes("@")) {
      continue;
    }
    const card = p.card || "";
    const known = seen.get(key);
    if (known !== undefined) {
      // dieselbe Adresse in einem weiteren Kontakt (anderes Adressbuch):
      // dessen übrige Adressen gehören zur selben Person
      if (card && !byCard.has(card)) {
        byCard.set(card, known);
      }
      continue;
    }
    const same = card && byCard.get(card);
    if (same) {
      same.addresses.push(address);
      seen.set(key, same);
      continue;
    }
    if (rows.length >= SEARCH_SUGGEST_PERSONS) {
      continue; // (weitere Adressen schon gezeigter Personen zählen noch)
    }
    const name = (p.name || "").trim();
    const row = { kind: "person", value: address, name: name || address, addresses: [address] };
    rows.push(row);
    seen.set(key, row);
    if (card) {
      byCard.set(card, row);
    }
  }
  rows.push({ kind: "subject", value: term });
  rows.push({ kind: "body", value: term });
  const lower = term.toLowerCase();
  for (const old of recent || []) {
    if (rows.length >= max) {
      break;
    }
    const o = (old || "").trim();
    if (o && o.toLowerCase() != lower && o.toLowerCase().includes(lower) && !rows.some(r => r.kind == "recent" && r.value == o)) {
      rows.push({ kind: "recent", value: o });
    }
  }
  return rows.slice(0, max);
}

// frühere Suchen: neueste zuerst, jede nur einmal (ohne Groß-/Kleinschreibung)
function searchRecentAdd(list, text, max = SEARCH_RECENT_MAX) {
  const term = (text || "").trim();
  const rest = (Array.isArray(list) ? list : []).filter(t => typeof t == "string" && t.trim());
  if (term.length < 2) {
    return rest.slice(0, max);
  }
  return [term, ...rest.filter(t => t.toLowerCase() != term.toLowerCase())].slice(0, max);
}

// Eingrenzungen als Suchbedingungen: Name des Suchfelds (nsMsgSearchAttrib)
// und Wert; Unbekanntes und Leeres fällt weg. Eine Person mit mehreren
// Adressen sucht nach allen ihren Adressen (values, eine ODER-Gruppe), nie
// nach dem Namen: der träfe Mails ohne oder mit anderem Anzeigenamen nicht
// und dafür Namensvettern
function searchFilterSpecs(filters) {
  const specs = [];
  for (const f of filters || []) {
    if (f?.kind == "subjectOrBody") {
      const value = (typeof f.value == "string" ? f.value : "").trim();
      if (value) {
        specs.push({ attribs: ["Subject", "Body"], value });
      }
      continue;
    }
    if ((f?.kind == "dateFrom" || f?.kind == "dateTo") && Number.isFinite(f.dateMs)) {
      specs.push({ attrib: "Date", op: f.kind == "dateFrom" ? "IsAfter" : "IsBefore", dateMs: f.dateMs });
      continue;
    }
    const attrib = f?.kind == "person" ? (SEARCH_PERSON_FIELDS[f.field] || SEARCH_PERSON_FIELDS.from).attrib
      : SEARCH_FILTER_KINDS[f?.kind]?.attrib;
    const values = [];
    for (const v of f?.kind == "person" && Array.isArray(f.addresses) ? [f.value, ...f.addresses] : [f?.value]) {
      const value = (typeof v == "string" ? v : "").trim();
      if (value && !values.some(x => x.toLowerCase() == value.toLowerCase())) {
        values.push(value);
      }
    }
    if (values.length && attrib) {
      specs.push(values.length > 1 ? { attrib, value: values[0], values } : { attrib, value: values[0] });
    }
  }
  return specs;
}

// Bedingungen aus der mehrteiligen Suchleiste über Liste + Inhalt:
// leere Felder werden weggelassen, Wörter in Betreff/Text einzeln mit UND
function searchBarFilters({ from = "", fromAddresses = null, to = "", toAddresses = null, text = "", dateFrom = "", dateTo = "" } = {}) {
  const out = [];
  const pushPerson = (field, raw, addresses) => {
    const addrs = Array.isArray(addresses) ? addresses.map(a => String(a || "").trim()).filter(Boolean) : [];
    const val = String(raw || "").trim();
    if (addrs.length) {
      out.push({ kind: "person", field, value: addrs[0], addresses: addrs, name: val || addrs[0] });
    } else if (val) {
      out.push({ kind: "person", field, value: val, name: val });
    }
  };
  pushPerson("from", from, fromAddresses);
  pushPerson("to", to, toAddresses);
  for (const word of String(text || "").trim().split(/\s+/).filter(Boolean)) {
    out.push({ kind: "subjectOrBody", value: word });
  }
  const parseISO = s => {
    const m = String(s || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) {
      return null;
    }
    const y = +m[1], mo = +m[2], d = +m[3];
    const dt = new Date(y, mo - 1, d);
    return dt.getFullYear() == y && dt.getMonth() == mo - 1 && dt.getDate() == d ? dt : null;
  };
  const dFrom = parseISO(dateFrom);
  if (dFrom) {
    out.push({ kind: "dateFrom", dateMs: dFrom.getTime() - 1000 });
  }
  const dTo = parseISO(dateTo);
  if (dTo) {
    const next = new Date(dTo.getFullYear(), dTo.getMonth(), dTo.getDate() + 1);
    out.push({ kind: "dateTo", dateMs: next.getTime() });
  }
  return out;
}

// Klammern für die Suchbedingungen: Thunderbird wertet eine Liste ohne
// Klammern der Reihe nach aus, (((a ODER b) UND c) ODER d) – eine zweite
// ODER-Gruppe (Adressen einer Person nach dem freien Text) gälte dann für
// alles davor. Gruppe = eine Bedingung und die direkt folgenden mit ODER;
// die Gruppen werden mit UND verbunden. Setzt beginsGrouping/endsGrouping
// und liefert true, wenn eine ODER-Gruppe nicht am Anfang steht (nur dann
// rechnet die Liste ohne Klammern falsch). Suchordner speichern die Klammern
// nicht, die Ansicht braucht dann diese Bedingungen (searchViewTerms)
function searchGroupTerms(terms) {
  let needed = false;
  const list = Array.from(terms || []);
  for (let i = 0; i < list.length;) {
    let end = i;
    while (end + 1 < list.length && !list[end + 1].booleanAnd) {
      end++;
    }
    list[i].booleanAnd = true;
    for (let k = i; k <= end; k++) {
      list[k].beginsGrouping = k == i && end > i;
      list[k].endsGrouping = k == end && end > i;
    }
    if (end > i && i > 0) {
      needed = true;
    }
    i = end + 1;
  }
  return needed;
}

// Kapsel im Feld: Bezeichnung (grau) und Begriff, z. B. „Subject“ + „rechnung“,
// bei einer Person „From“ + Name
function searchCapText(filter) {
  if (filter?.kind == "person") {
    return { label: (SEARCH_PERSON_FIELDS[filter.field] || SEARCH_PERSON_FIELDS.from).label, value: filter.name || filter.value || "" };
  }
  return { label: SEARCH_FILTER_KINDS[filter?.kind]?.label || "", value: filter?.value || "" };
}

class EnhancerSuchvorschlag {
  searchRecentList() {
    try {
      const list = JSON.parse(Services.prefs.getStringPref(SEARCH_RECENT_PREF, "[]"));
      return Array.isArray(list) ? list.filter(t => typeof t == "string") : [];
    } catch {
      return []; // gewollt: unlesbare Einstellung zählt als leer
    }
  }

  rememberSearch(text) {
    const before = this.searchRecentList();
    const list = searchRecentAdd(before, text);
    if (JSON.stringify(list) != JSON.stringify(before)) {
      Services.prefs.setStringPref(SEARCH_RECENT_PREF, JSON.stringify(list));
    }
  }

  // Personen aus CardBook (wenn aktiv) oder Thunderbirds Adressbüchern;
  // antwortet spätestens nach 400 ms (bzw. 1500 ms bei CardBook)
  searchPersons(text) {
    if (typeof CardBookBridge != "undefined" && CardBookBridge.active) {
      return CardBookBridge.searchContacts(text, 8).then(list => {
        const out = [];
        for (const c of list || []) {
          for (const address of c.addresses?.length ? c.addresses : [c.address]) {
            if (address?.includes("@")) {
              out.push({ name: c.name || "", address, card: c.card || "" });
            }
          }
        }
        return out;
      }).catch(() => []);
    }
    return new Promise(resolve => {
      const found = [];
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(found);
        }
      };
      const timer = setTimeout(finish, 400);
      try {
        const search = Cc["@mozilla.org/autocomplete/search;1?name=addrbook"].createInstance(Ci.nsIAutoCompleteSearch);
        search.startSearch(text, "{}", null, {
          onSearchResult(s, result) {
            for (let i = 0; i < result.matchCount; i++) {
              // Kontakt dazu: seine Adressen gehören in eine Zeile
              let card = "";
              try {
                const c = result instanceof Ci.nsIAbAutoCompleteResult ? result.getCardAt(i) : null;
                card = c ? `${c.directoryUID || ""}/${c.UID || ""}` : "";
              } catch {} // gewollt: Ergebnis ohne Kontakt (andere Suche), jede Adresse für sich
              for (const a of MailServices.headerParser.makeFromDisplayAddress(result.getValueAt(i))) {
                if (a.email?.includes("@")) {
                  found.push({ name: a.name || "", address: a.email, card });
                }
              }
            }
            if (result.searchResult != Ci.nsIAutoCompleteResult.RESULT_NOMATCH_ONGOING &&
                result.searchResult != Ci.nsIAutoCompleteResult.RESULT_SUCCESS_ONGOING) {
              finish();
            }
          },
        });
      } catch (e) {
        log("search persons error", e);
        finish();
      }
    });
  }

  // Eingrenzungen der Mail-Suche setzen: Kapseln neu zeichnen und mit dem
  // Text im Feld neu suchen
  setSearchFilters(w, filters, text) {
    this.mailSearchFilters = filters;
    this.renderSearchCaps(w);
    w.clearTimeout(w.__mcMailSearchTimer);
    this.mailSearch(w, text ?? this.searchFieldInput(w)?.value ?? "");
    w.__mcSearchPlaceholder?.();
  }

  searchFieldBar(w) {
    return w.document.querySelector("#unifiedToolbarContent global-search-bar");
  }

  searchFieldInput(w) {
    return this.searchFieldBar(w)?.shadowRoot?.querySelector("input") || null;
  }

  // Kapseln der Eingrenzungen vor dem Text im Suchfeld (Shadow-DOM des
  // Felds); nur im Mail-Space sichtbar, in anderen Bereichen ruht die Suche
  renderSearchCaps(w) {
    const bar = this.searchFieldBar(w);
    const root = bar?.shadowRoot;
    if (!root) {
      return;
    }
    const X = "http://www.w3.org/1999/xhtml";
    const d = w.document;
    const filters = w.__mcSearchMode == "mail3PaneTab" ? this.mailSearchFilters || [] : [];
    // unverändert: nichts anfassen (läuft auch im Sekundentakt von markTab)
    const sig = JSON.stringify(filters);
    let box = root.getElementById("mc-caps");
    if (box && bar.__mcCapsSig == sig) {
      return;
    }
    bar.__mcCapsSig = sig;
    if (!box) {
      if (!filters.length) {
        return;
      }
      const style = d.createElementNS(X, "style");
      style.id = "mc-caps-style";
      style.textContent = `
        #mc-caps { position: absolute; inset-block: 0; inset-inline-start: 28px; max-inline-size: calc(100% - 28px - 70px);
          display: flex; align-items: center; gap: 4px; overflow: hidden; z-index: 1; }
        #mc-caps:empty { display: none; }
        .mc-cap { display: inline-flex; align-items: center; gap: 4px; flex: 0 1 auto; min-inline-size: 0; box-sizing: border-box;
          block-size: 20px; padding-inline: 8px; border-radius: 10px; background-color: var(--mt-cap-press);
          font-size: calc(12px * var(--mt-font-scale, 1)); line-height: 20px; white-space: nowrap; cursor: default; }
        .mc-cap-k { color: var(--mt-text-secondary); flex: none; }
        .mc-cap-v { color: var(--mt-text); overflow: hidden; text-overflow: ellipsis; max-inline-size: 150px; }
        #mc-caps-clear { position: absolute; inset-block: 0; inset-inline-end: 4px; inline-size: 22px; block-size: 22px; margin-block: auto;
          display: none; z-index: 1; background: var(--icon-close) center / 16px no-repeat; -moz-context-properties: fill, stroke;
          fill: color-mix(in srgb, currentColor 20%, transparent); stroke: currentColor; }
        :host([mc-caps]) #mc-caps-clear { display: block; }
        :host([mc-caps]) input { padding-inline-start: calc(32px + var(--mc-caps-w, 0px)) !important; padding-inline-end: 28px !important; }
        :host([mc-caps]) input::-moz-search-clear-button { display: none; }
        :host([mc-caps]) div { display: none !important; }
      `;
      box = d.createElementNS(X, "span");
      box.id = "mc-caps";
      const clear = d.createElementNS(X, "span");
      clear.id = "mc-caps-clear";
      clear.setAttribute("role", "button");
      clear.setAttribute("aria-label", tr("Clear Search"));
      // × des Felds: Text und Eingrenzungen weg
      clear.addEventListener("click", () => {
        const input = this.searchFieldInput(w);
        if (input) {
          input.value = "";
        }
        this.closeSearchSuggest(w);
        this.setSearchFilters(w, [], "");
        input?.focus();
      });
      // Klick auf eine Kapsel: kleines Menü zum Wechseln des Bereichs
      box.addEventListener("mousedown", e => e.preventDefault());
      box.addEventListener("click", e => {
        const cap = e.target.closest?.(".mc-cap");
        if (cap) {
          this.openSearchCapMenu(w, cap, Number(cap.dataset.i));
        }
      });
      const form = root.querySelector("form") || root;
      form.append(box, clear);
      root.append(style);
      this.restorers.push(() => {
        box.remove();
        clear.remove();
        style.remove();
        bar.removeAttribute("mc-caps");
        bar.style.removeProperty("--mc-caps-w");
        delete bar.__mcCapsWidth;
        delete bar.__mcCapsSig;
        bar.__mcFit?.();
      });
    }
    box.replaceChildren(...filters.map((f, i) => {
      const { label, value } = searchCapText(f);
      const cap = d.createElementNS(X, "span");
      cap.className = "mc-cap";
      cap.dataset.i = i;
      cap.dataset.kind = f.kind;
      cap.setAttribute("role", "button");
      const k = d.createElementNS(X, "span");
      k.className = "mc-cap-k";
      k.textContent = tr(label);
      const v = d.createElementNS(X, "span");
      v.className = "mc-cap-v";
      v.textContent = value;
      cap.append(k, v);
      return cap;
    }));
    bar.toggleAttribute("mc-caps", filters.length > 0);
    // erst mit voller Feldbreite messen (bar.__mcFit, styleSearch), sonst
    // misst man die im schmalen Feld gestauchten Kapseln
    const natural = [...box.children].reduce((sum, c) => sum + c.scrollWidth + 16 + 4, 0);
    bar.__mcCapsWidth = filters.length ? natural : 0;
    bar.__mcFit?.();
    const width = filters.length ? Math.ceil(box.getBoundingClientRect().width) : 0;
    bar.style.setProperty("--mc-caps-w", `${width}px`);
  }

  openSearchCapMenu(w, cap, index) {
    const d = w.document;
    const filter = (this.mailSearchFilters || [])[index];
    if (!filter) {
      return;
    }
    let popup = d.getElementById("mcSearchCapMenu");
    if (!popup) {
      popup = d.createXULElement("menupopup");
      popup.id = "mcSearchCapMenu";
      (d.getElementById("mainPopupSet") || d.documentElement).append(popup);
      this.restorers.push(() => popup.remove());
    }
    const choices = filter.kind == "person"
      ? Object.entries(SEARCH_PERSON_FIELDS).map(([key, v]) => ({ key, label: v.label, on: (filter.field || "from") == key, set: { field: key } }))
      : Object.entries(SEARCH_FILTER_KINDS).map(([key, v]) => ({ key, label: v.label, on: filter.kind == key, set: { kind: key } }));
    popup.replaceChildren(...choices.map(c => {
      const item = d.createXULElement("menuitem");
      item.setAttribute("label", tr(c.label));
      item.setAttribute("type", "radio");
      item.setAttribute("name", "mcSearchCap");
      item.setAttribute("value", c.key);
      if (c.on) {
        item.setAttribute("checked", "true");
      }
      item.addEventListener("command", () => {
        const filters = [...(this.mailSearchFilters || [])];
        if (filters[index] === filter) {
          filters[index] = { ...filter, ...c.set };
          this.setSearchFilters(w, filters);
        }
      });
      return item;
    }));
    popup.openPopup(cap, "after_start", 0, 4);
  }

  closeSearchSuggest(w) {
    const st = w.__mcSearchSuggest;
    if (st) {
      st.rows = [];
      st.index = -1;
      st.token++;
      st.reopen = false;
      if (st.panel.state != "closed") {
        st.closing = true;
        st.panel.hidePopup();
      }
    }
  }

  // Vorschlagsmenü unter dem Suchfeld (nur im Mail-Space): gebaut wie die
  // übrigen Menüs, der Fokus bleibt im Feld, ↓ ↑ wählen, ↩ übernimmt, ⎋ schließt
  hookSearchSuggest(w) {
    const d = w.document;
    const bar = this.searchFieldBar(w);
    if (!bar?.shadowRoot || w.__mcSearchSuggest) {
      return;
    }
    const X = "http://www.w3.org/1999/xhtml";
    const panel = d.createXULElement("panel");
    panel.id = "mcSearchSuggest";
    panel.setAttribute("noautofocus", "true");
    panel.setAttribute("consumeoutsideclicks", "false");
    panel.setAttribute("role", "listbox");
    const list = d.createElementNS(X, "div");
    list.className = "mc-sg-list";
    panel.append(list);
    (d.getElementById("mainPopupSet") || d.documentElement).append(panel);
    const st = (w.__mcSearchSuggest = { panel, rows: [], index: -1, token: 0 });
    const inMail = () => w.__mcSearchMode == "mail3PaneTab";
    const input = () => bar.shadowRoot.querySelector("input");
    const ICONS = { person: "user", subject: "mail", body: "file", recent: "search" };
    const LABELS = { subject: "Subject contains:", body: "Message contains:" };

    const select = index => {
      st.index = index;
      [...list.children].forEach((row, i) => row.toggleAttribute("selected", i == index));
    };
    const draw = () => {
      list.replaceChildren(...st.rows.map((r, i) => {
        const row = d.createElementNS(X, "div");
        row.className = "mc-sg-row";
        row.dataset.kind = r.kind;
        row.dataset.i = i;
        row.setAttribute("role", "option");
        const icon = d.createElementNS(X, "img");
        icon.className = "mc-sg-icon";
        icon.src = `resource://mailcards/icons/${ICONS[r.kind]}.svg`;
        icon.alt = "";
        row.append(icon);
        const label = d.createElementNS(X, "span");
        label.className = "mc-sg-label";
        if (LABELS[r.kind]) {
          label.textContent = tr(LABELS[r.kind]);
          const term = d.createElementNS(X, "span");
          term.className = "mc-sg-term";
          term.textContent = r.value;
          row.append(label, term);
        } else {
          label.textContent = r.kind == "person" ? r.name : r.value;
          row.append(label);
        }
        return row;
      }));
      select(-1);
    };
    const place = () => {
      // mindestens so breit wie das Suchfeld in voller Breite (333 px),
      // höchstens bis 8 px vor den Fensterrand, bündig mit dem Feldende
      const f = bar.getBoundingClientRect();
      const rtl = w.getComputedStyle(bar).direction == "rtl";
      const room = (rtl ? w.innerWidth - f.left : f.right) - 8;
      panel.style.setProperty("--mc-suggest-width", `${Math.floor(Math.max(f.width, Math.min(333, room)))}px`);
    };
    const show = rows => {
      st.rows = rows;
      // nur nach eigenem Schließen wieder öffnen, nicht nach einem Klick daneben
      st.reopen = rows.length > 0 && panel.state == "hiding" && st.closing;
      draw();
      if (!rows.length) {
        if (panel.state != "closed") {
          st.closing = true;
          panel.hidePopup();
        }
        return;
      }
      place();
      // (schließt es gerade noch, öffnet onHidden es wieder)
      if (panel.state == "closed") {
        panel.openPopup(bar, "after_end", 0, 4);
      }
    };
    const update = () => {
      const token = ++st.token;
      const text = input()?.value || "";
      if (!inMail() || !text.trim()) {
        show([]);
        return;
      }
      const recent = this.searchRecentList();
      // sofort ohne Personen, die Adressbuchsuche ergänzt gleich
      if (!st.rows.length) {
        show(searchSuggestRows(text, [], recent));
      }
      this.searchPersons(text.trim()).then(persons => {
        if (token == st.token) {
          const index = st.index;
          const before = st.rows[index];
          show(searchSuggestRows(text, persons, recent));
          // gewählte Zeile behalten, wenn es sie noch gibt
          const again = before ? st.rows.findIndex(r => r.kind == before.kind && r.value == before.value) : -1;
          select(again);
        }
      });
    };
    const apply = row => {
      const field = input();
      this.closeSearchSuggest(w);
      if (!row || !field) {
        return;
      }
      if (row.kind == "recent") {
        field.value = row.value;
        this.rememberSearch(row.value);
        this.setSearchFilters(w, this.mailSearchFilters || [], row.value);
        return;
      }
      const filter = row.kind == "person" ? { kind: "person", field: "from", value: row.value, name: row.name, addresses: row.addresses } : { kind: row.kind, value: row.value };
      field.value = "";
      this.setSearchFilters(w, [...(this.mailSearchFilters || []), filter], "");
    };
    st.apply = apply;

    const onInput = () => update();
    const onKey = e => {
      if (!inMail() || e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }
      const open = st.rows.length > 0;
      const stop = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      if (open && (e.key == "ArrowDown" || e.key == "ArrowUp")) {
        const n = st.rows.length;
        // (nach der letzten Zeile wieder keine Wahl: ↩ sucht dann normal)
        const next = e.key == "ArrowDown" ? (st.index + 2) % (n + 1) - 1 : (st.index + n + 1) % (n + 1) - 1;
        select(next);
        stop();
      } else if (e.key == "Enter") {
        if (open && st.index >= 0) {
          apply(st.rows[st.index]);
          stop();
        } else {
          this.closeSearchSuggest(w);
        }
      } else if (e.key == "Escape") {
        if (open) {
          this.closeSearchSuggest(w);
          stop();
        } else if (!input()?.value && this.mailSearchFilters?.length) {
          this.setSearchFilters(w, [], "");
          stop();
        }
      } else if (e.key == "Backspace" && this.mailSearchFilters?.length) {
        const field = input();
        if (field && field.selectionStart == 0 && field.selectionEnd == 0) {
          this.setSearchFilters(w, this.mailSearchFilters.slice(0, -1));
          stop();
        }
      }
    };
    const onBlur = () => this.closeSearchSuggest(w);
    const onDown = e => e.preventDefault(); // Fokus bleibt im Feld
    const onClick = e => {
      const row = e.target.closest?.(".mc-sg-row");
      if (row) {
        apply(st.rows[Number(row.dataset.i)]);
      }
    };
    // „popuphidden“ kommt verzögert: inzwischen kann schon wieder getippt
    // sein (neue Zeilen) – dann gilt das Menü weiter bzw. öffnet wieder
    const onHidden = e => {
      if (e.target != panel || panel.state == "showing" || panel.state == "open") {
        return;
      }
      if (st.rows.length && st.reopen) {
        st.reopen = false;
        place();
        panel.openPopup(bar, "after_end", 0, 4);
        return;
      }
      st.rows = [];
      st.index = -1;
    };
    const onShown = e => {
      if (e.target == panel) {
        st.closing = false;
      }
    };
    bar.addEventListener("input", onInput);
    bar.addEventListener("keydown", onKey, true);
    bar.addEventListener("blur", onBlur);
    list.addEventListener("mousedown", onDown);
    list.addEventListener("click", onClick);
    panel.addEventListener("popuphidden", onHidden);
    panel.addEventListener("popupshown", onShown);
    this.restorers.push(() => {
      bar.removeEventListener("input", onInput);
      bar.removeEventListener("keydown", onKey, true);
      bar.removeEventListener("blur", onBlur);
      panel.remove();
      delete w.__mcSearchSuggest;
    });
  }

  // Mehrteilige Suchleiste ganz oben im Hauptfenster (über der Toolbar-Zeile,
  // nur im Mail-Bereich sichtbar): Absender, Empfänger (mit CardBook-Vorschlägen),
  // Betreff/Text und Datumsbereich – leere Felder filtern nicht
  hookMailSearchBar(w) {
    const doc = w?.document;
    const toolbox = doc?.getElementById("navigation-toolbox");
    if (!toolbox || doc.getElementById("mcSearchBar")) {
      return;
    }
    const XHTML = "http://www.w3.org/1999/xhtml";
    const el = (tag, cls) => {
      const node = doc.createElementNS(XHTML, tag);
      if (cls) {
        node.className = cls;
      }
      return node;
    };

    const bar = el("div");
    bar.id = "mcSearchBar";
    bar.setAttribute("role", "search");

    const state = {
      from: "", fromAddresses: null,
      to: "", toAddresses: null,
      text: "",
      dateFrom: "", dateTo: "",
    };

    const mkClear = (input, onClear) => {
      const btn = el("button", "mc-sb-x");
      btn.type = "button";
      btn.textContent = "×";
      btn.tabIndex = -1;
      btn.hidden = true;
      btn.addEventListener("mousedown", e => e.preventDefault());
      btn.addEventListener("click", e => {
        e.stopPropagation();
        input.value = "";
        btn.hidden = true;
        onClear();
      });
      return btn;
    };

    const mkField = (cls, labelText, placeholder, onClear) => {
      const wrap = el("div", `mc-sb-field ${cls}`);
      const lbl = el("span", "mc-sb-label");
      lbl.textContent = labelText;
      const box = el("div", "mc-sb-box");
      const input = el("input", "mc-sb-input");
      input.type = "text";
      if (placeholder) {
        input.placeholder = placeholder;
      }
      input.autocomplete = "off";
      const x = mkClear(input, onClear);
      box.append(input, x);
      wrap.append(lbl, box);
      return { wrap, box, input, x };
    };

    let runSearch = () => {};

    const fromF = mkField("mc-sb-person", tr("From"), tr("Sender or contact…"), () => {
      state.fromAddresses = null;
      fromF.wrap.classList.remove("mc-sb-picked");
      fromF.input.title = "";
      runSearch();
    });
    const toF = mkField("mc-sb-person", tr("To"), tr("Recipient or contact…"), () => {
      state.toAddresses = null;
      toF.wrap.classList.remove("mc-sb-picked");
      toF.input.title = "";
      runSearch();
    });
    const textF = mkField("mc-sb-text", tr("Subject / Body"), tr("Keywords…"), () => runSearch());

    const dateWrap = el("div", "mc-sb-field mc-sb-date");
    const dateLbl = el("span", "mc-sb-label");
    dateLbl.textContent = tr("Date");

    const mkDateInput = title => {
      const box = el("div", "mc-sb-box mc-sb-date-box");
      const input = el("input", "mc-sb-input mc-sb-date-input");
      input.type = "text";
      input.placeholder = "YYYY-MM-DD";
      input.title = title;
      input.autocomplete = "off";
      const x = mkClear(input, () => runSearch());
      const calBtn = el("button", "mc-sb-cal-btn");
      calBtn.type = "button";
      calBtn.textContent = "▾";
      calBtn.title = title;
      calBtn.tabIndex = -1;
      box.append(input, x, calBtn);
      return { box, input, x, calBtn };
    };

    const dFrom = mkDateInput(tr("From date"));
    const dateSep = el("span", "mc-sb-date-sep");
    dateSep.textContent = "–";
    const dTo = mkDateInput(tr("To date"));

    const calPop = el("div", "mc-sb-cal");
    calPop.hidden = true;
    dateWrap.append(dateLbl, dFrom.box, dateSep, dTo.box, calPop);

    const actions = el("div", "mc-sb-actions");
    const searchBtn = el("button", "mc-sb-btn mc-sb-btn-primary");
    searchBtn.type = "button";
    searchBtn.textContent = tr("Search");
    const clearBtn = el("button", "mc-sb-btn mc-sb-btn-clear");
    clearBtn.type = "button";
    clearBtn.textContent = tr("Clear Search");
    clearBtn.hidden = true;
    actions.append(searchBtn, clearBtn);

    bar.append(fromF.wrap, toF.wrap, textF.wrap, dateWrap, actions);
    toolbox.prepend(bar);

    const fmtISO = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const parseISO = s => {
      const m = String(s || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!m) {
        return null;
      }
      const dt = new Date(+m[1], +m[2] - 1, +m[3]);
      return dt.getFullYear() == +m[1] && dt.getMonth() == +m[2] - 1 && dt.getDate() == +m[3] ? dt : null;
    };

    const syncClear = () => {
      fromF.x.hidden = !fromF.input.value;
      toF.x.hidden = !toF.input.value;
      textF.x.hidden = !textF.input.value;
      dFrom.x.hidden = !dFrom.input.value;
      dTo.x.hidden = !dTo.input.value;
      clearBtn.hidden = !(
        fromF.input.value.trim() || toF.input.value.trim() || textF.input.value.trim() || dFrom.input.value.trim() || dTo.input.value.trim()
      );
    };

    const hasAny = () => !clearBtn.hidden;

    runSearch = () => {
      state.from = fromF.input.value;
      state.to = toF.input.value;
      state.text = textF.input.value;
      state.dateFrom = dFrom.input.value.trim();
      state.dateTo = dTo.input.value.trim();
      syncClear();
      const filters = searchBarFilters(state);
      this.mailSearchFilters = filters;
      this.renderSearchCaps(w);
      this.mailSearch(w, "");
    };

    const clearAll = () => {
      fromF.input.value = "";
      toF.input.value = "";
      textF.input.value = "";
      dFrom.input.value = "";
      dTo.input.value = "";
      state.fromAddresses = null;
      state.toAddresses = null;
      fromF.wrap.classList.remove("mc-sb-picked");
      toF.wrap.classList.remove("mc-sb-picked");
      fromF.input.title = "";
      toF.input.title = "";
      calPop.hidden = true;
      runSearch();
    };

    // Kalender-Popover mit schneller Jahres- und Monatswahl
    let calTarget = null;
    let calYear = 0;
    let calMonth = 0;
    const renderCal = () => {
      calPop.replaceChildren();
      const hdr = el("div", "mc-sb-cal-hdr");
      const mkNav = (label, onClick) => {
        const b = el("button", "mc-sb-cal-nav");
        b.type = "button";
        b.textContent = label;
        b.addEventListener("click", e => {
          e.stopPropagation();
          onClick();
          renderCal();
        });
        return b;
      };
      const prevY = mkNav("«", () => { calYear--; });
      const prevM = mkNav("‹", () => {
        if (--calMonth < 0) {
          calMonth = 11;
          calYear--;
        }
      });

      const yearSel = el("select", "mc-sb-cal-sel mc-sb-cal-year");
      const curYear = new Date().getFullYear();
      const minY = Math.min(curYear - 15, calYear - 2);
      const maxY = Math.max(curYear + 1, calYear + 1);
      for (let y = maxY; y >= minY; y--) {
        const opt = el("option");
        opt.value = String(y);
        opt.textContent = String(y);
        if (y == calYear) {
          opt.selected = true;
        }
        yearSel.appendChild(opt);
      }
      yearSel.addEventListener("change", e => {
        e.stopPropagation();
        calYear = +yearSel.value;
        renderCal();
      });

      const monthSel = el("select", "mc-sb-cal-sel mc-sb-cal-month");
      for (let m = 0; m < 12; m++) {
        const opt = el("option");
        opt.value = String(m);
        opt.textContent = String(m + 1).padStart(2, "0");
        if (m == calMonth) {
          opt.selected = true;
        }
        monthSel.appendChild(opt);
      }
      monthSel.addEventListener("change", e => {
        e.stopPropagation();
        calMonth = +monthSel.value;
        renderCal();
      });

      const nextM = mkNav("›", () => {
        if (++calMonth > 11) {
          calMonth = 0;
          calYear++;
        }
      });
      const nextY = mkNav("»", () => { calYear++; });
      hdr.append(prevY, prevM, yearSel, monthSel, nextM, nextY);

      const grid = el("div", "mc-sb-cal-grid");
      for (const dw of ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"]) {
        const cell = el("span", "mc-sb-cal-dow");
        cell.textContent = dw;
        grid.appendChild(cell);
      }
      const first = new Date(calYear, calMonth, 1);
      const offset = (first.getDay() + 6) % 7;
      const start = new Date(calYear, calMonth, 1 - offset);
      const todayISO = fmtISO(new Date());
      const selISO = calTarget?.input.value.trim() || "";
      for (let i = 0; i < 42; i++) {
        const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
        const iso = fmtISO(d);
        const btn = el("button", "mc-sb-cal-day");
        btn.type = "button";
        if (d.getMonth() != calMonth) {
          btn.classList.add("mc-sb-out");
        }
        if (iso == todayISO) {
          btn.classList.add("mc-sb-today");
        }
        if (iso == selISO) {
          btn.classList.add("mc-sb-sel");
        }
        btn.textContent = String(d.getDate());
        btn.addEventListener("click", e => {
          e.stopPropagation();
          if (calTarget) {
            calTarget.input.value = iso;
          }
          calPop.hidden = true;
          runSearch();
        });
        grid.appendChild(btn);
      }

      const quick = el("div", "mc-sb-cal-quick");
      const addQuick = (label, days) => {
        const b = el("button", "mc-sb-cal-qbtn");
        b.type = "button";
        b.textContent = label;
        b.addEventListener("click", e => {
          e.stopPropagation();
          const now = new Date();
          const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days);
          dFrom.input.value = fmtISO(from);
          dTo.input.value = fmtISO(now);
          calPop.hidden = true;
          runSearch();
        });
        quick.appendChild(b);
      };
      addQuick(tr("Today"), 0);
      addQuick("7d", 6);
      addQuick("30d", 29);

      calPop.append(hdr, grid, quick);
    };

    const openCal = target => {
      if (!calPop.hidden && calTarget === target) {
        calPop.hidden = true;
        return;
      }
      calTarget = target;
      const base = parseISO(target.input.value) || new Date();
      calYear = base.getFullYear();
      calMonth = base.getMonth();
      renderCal();
      calPop.hidden = false;
    };

    for (const df of [dFrom, dTo]) {
      df.calBtn.addEventListener("mousedown", e => e.preventDefault());
      df.calBtn.addEventListener("click", e => {
        e.stopPropagation();
        openCal(df);
      });
      df.input.addEventListener("input", syncClear);
      df.input.addEventListener("keydown", e => {
        if (e.key == "Enter") {
          e.preventDefault();
          calPop.hidden = true;
          runSearch();
        } else if (e.key == "Escape") {
          e.preventDefault();
          if (!calPop.hidden) {
            calPop.hidden = true;
          } else if (hasAny()) {
            clearAll();
          }
        }
      });
    }
    const onDocDown = e => {
      if (!calPop.hidden && !dateWrap.contains(e.target)) {
        calPop.hidden = true;
      }
    };
    doc.addEventListener("mousedown", onDocDown);

    // Kontakt-Vorschläge (CardBook oder Thunderbird-Adressbuch) für Absender / Empfänger
    const wirePerson = (field, addrKey, wrap, input) => {
      const pop = el("div", "mc-sb-pop");
      pop.hidden = true;
      wrap.appendChild(pop);
      let rows = [];
      let idx = -1;
      let timer = null;
      let reqId = 0;

      const close = () => {
        clearTimeout(timer);
        pop.hidden = true;
        pop.replaceChildren();
        rows = [];
        idx = -1;
      };

      const mark = n => {
        idx = n;
        Array.from(pop.children).forEach((node, i) => node.classList.toggle("mc-sb-active", i == idx));
      };

      const pick = row => {
        if (!row) {
          return;
        }
        input.value = row.name || row.address;
        state[addrKey] = row.addresses?.length ? row.addresses : [row.address];
        wrap.classList.add("mc-sb-picked");
        input.title = state[addrKey].join(", ");
        close();
        runSearch();
      };

      const render = list => {
        pop.replaceChildren();
        rows = list;
        idx = -1;
        if (!rows.length) {
          pop.hidden = true;
          return;
        }
        for (const row of rows) {
          const item = el("div", "mc-sb-pop-row");
          const n = el("span", "mc-sb-pop-name");
          n.textContent = row.name || row.address;
          const a = el("span", "mc-sb-pop-addr");
          a.textContent = row.address;
          item.append(n, a);
          item.addEventListener("mousedown", e => {
            e.preventDefault();
            pick(row);
          });
          pop.appendChild(item);
        }
        pop.hidden = false;
      };

      const onInput = () => {
        state[addrKey] = null;
        wrap.classList.remove("mc-sb-picked");
        input.title = "";
        syncClear();
        clearTimeout(timer);
        const q = input.value.trim();
        if (!q) {
          close();
          return;
        }
        const id = ++reqId;
        timer = setTimeout(async () => {
          const found = await this.searchPersons(q);
          if (id != reqId || doc.activeElement != input) {
            return;
          }
          const grouped = [];
          const byCard = new Map();
          const seenAddr = new Set();
          for (const p of found || []) {
            const addr = (p?.address || "").trim();
            const key = addr.toLowerCase();
            if (!addr.includes("@") || seenAddr.has(key)) {
              continue;
            }
            seenAddr.add(key);
            const cid = p.card || "";
            const existing = cid && byCard.get(cid);
            if (existing) {
              existing.addresses.push(addr);
              continue;
            }
            if (grouped.length >= 6) {
              continue;
            }
            const entry = { name: (p.name || "").trim() || addr, address: addr, addresses: [addr] };
            grouped.push(entry);
            if (cid) {
              byCard.set(cid, entry);
            }
          }
          render(grouped);
        }, 150);
      };

      const onKeyDown = e => {
        if (!pop.hidden && rows.length) {
          if (e.key == "ArrowDown") {
            e.preventDefault();
            mark((idx + 1) % rows.length);
            return;
          }
          if (e.key == "ArrowUp") {
            e.preventDefault();
            mark(idx <= 0 ? rows.length - 1 : idx - 1);
            return;
          }
          if (e.key == "Enter" && idx >= 0) {
            e.preventDefault();
            pick(rows[idx]);
            return;
          }
          if (e.key == "Escape") {
            e.preventDefault();
            close();
            return;
          }
        }
        if (e.key == "Enter") {
          e.preventDefault();
          close();
          runSearch();
        } else if (e.key == "Escape") {
          e.preventDefault();
          if (hasAny()) {
            clearAll();
          }
        }
      };

      input.addEventListener("input", onInput);
      input.addEventListener("keydown", onKeyDown);
      input.addEventListener("blur", () => w.setTimeout(close, 150));
      return () => clearTimeout(timer);
    };

    const stopFrom = wirePerson("from", "fromAddresses", fromF.wrap, fromF.input);
    const stopTo = wirePerson("to", "toAddresses", toF.wrap, toF.input);

    const onTextInput = () => syncClear();
    const onTextKey = e => {
      if (e.key == "Enter") {
        e.preventDefault();
        runSearch();
      } else if (e.key == "Escape" && hasAny()) {
        e.preventDefault();
        clearAll();
      }
    };
    textF.input.addEventListener("input", onTextInput);
    textF.input.addEventListener("keydown", onTextKey);
    searchBtn.addEventListener("click", runSearch);
    clearBtn.addEventListener("click", clearAll);

    this.restorers.push(() => {
      doc.removeEventListener("mousedown", onDocDown);
      stopFrom();
      stopTo();
      bar.remove();
    });
  }
}
