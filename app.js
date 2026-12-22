// Gift cards nearby: BUYME ALL and Swish Unique places, sorted by distance.
"use strict";

const DATA_URL = "data/places.json";
const DEFAULT_ORIGIN = { lat: 32.0853, lng: 34.7818 }; // Tel Aviv, until location is known
const PAGE = 60; // list items shown per "show more"
const CARD_COLORS = { buyme: "#f26a1b", swish: "#5b3cc4" };
const CARD_NAMES = { buyme: "BuyMe", swish: "Swish" };

// Terms that mean the visit must be booked in advance
const BOOKING_RE = /תיאום|לתאם|בתאום|מראש|הזמנת מקום|יש להזמין|הזמנה טלפונית|לשריין/;
// "up to 400 ₪" style redemption limits
const LIMIT_RE = /עד\s*([\d,.]+)\s*(?:₪|ש"ח|ש״ח|שח|שקל)/;

const state = {
  places: [], groups: {}, updated: null,
  card: "all", group: "", query: "", onlineOnly: false,
  origin: null, view: "list", shown: PAGE,
  radius: 0, favOnly: false, favs: new Set(),
  place: null,   // {label, lat, lng} chosen by the user; null = follow the device location
  live: false,   // origin came from the device in this session
  recents: [],   // last chosen places, newest first
};
const GEOCODE_URL = "https://nominatim.openstreetmap.org/search";
const MAX_RECENTS = 6;
const STALE_DAYS = 3; // the lists are updated daily
const STORE = "giftcards-settings";
let map = null, markerLayer = null, originMarker = null;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Lowercase, drop punctuation and Hebrew quote marks, so "ג'אפן" matches "גאפן"
function norm(s) {
  return String(s || "").toLowerCase()
    .replace(/[֑-ׇ]/g, "")           // niqqud
    .replace(/["'`׳״\-–_.,:;!?()/\\&+]/g, " ")
    .replace(/\s+/g, " ").trim();
}

function distanceKm(a, b) {
  const R = 6371, toRad = (x) => x * Math.PI / 180;
  const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// approx: the branch is placed at the town centre, so metres would be misleading
function fmtDist(km, approx) {
  if (!isFinite(km)) return "";
  if (approx) return `≈ ${Math.max(1, Math.round(km))} км`;
  return km < 1 ? `${Math.round(km * 1000)} м` : `${km < 10 ? km.toFixed(1) : Math.round(km)} км`;
}

// Query word -> stem, so Russian word forms match ("электроника" ~ "электроники")
function stem(w) {
  if (w.length >= 6) return w.slice(0, -2);
  if (w.length === 5) return w.slice(0, -1);
  return w;
}

function siteUrl(url) {
  return url ? (url.startsWith("http") ? url : "https://" + url) : "";
}

function siteHost(url) {
  try { return new URL(siteUrl(url)).hostname.replace(/^www\./, ""); } catch (e) { return ""; }
}

// Remember filters, last search point and favourites on this device only
function saveSettings() {
  try {
    localStorage.setItem(STORE, JSON.stringify({
      card: state.card, group: state.group, onlineOnly: state.onlineOnly, radius: state.radius,
      favOnly: state.favOnly, view: state.view, origin: state.origin, favs: [...state.favs],
      place: state.place, recents: state.recents,
    }));
  } catch (e) { /* private mode: nothing is remembered */ }
}

function loadSettings() {
  try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch (e) { return {}; }
}

// "3383*" (as written in Hebrew texts) -> "*3383"; drop spaces and dashes
function telHref(phone) {
  let s = String(phone).replace(/[^\d*+]/g, "");
  if (/^\d+\*$/.test(s)) s = "*" + s.slice(0, -1);
  return "tel:" + s;
}

// Route and call buttons for one branch; approximate points navigate by address text
function actions(b, phone) {
  const out = [];
  if (b) {
    const addr = [b.address, b.city].filter(Boolean).join(", ");
    const exact = b.lat != null && !b.approx;
    const ll = `${b.lat},${b.lng}`;
    if (exact || addr) {
      const waze = exact ? `ll=${ll}` : `q=${encodeURIComponent(addr)}`;
      const gdest = exact ? ll : encodeURIComponent(addr);
      out.push(`<a class="act" href="https://waze.com/ul?${waze}&navigate=yes" target="_blank" rel="noopener">🚗 Waze</a>`);
      out.push(`<a class="act" href="https://www.google.com/maps/dir/?api=1&destination=${gdest}" target="_blank" rel="noopener">🗺 Маршрут</a>`);
    }
  }
  if (phone) out.push(`<a class="act" href="${esc(telHref(phone))}">📞 Позвонить</a>`);
  return out.join("");
}

function starHtml(p) {
  const on = state.favs.has(p.id);
  return `<button class="star${on ? " on" : ""}" data-id="${esc(p.id)}" title="Избранное">${on ? "★" : "☆"}</button>`;
}

function toggleFav(id) {
  if (state.favs.has(id)) state.favs.delete(id); else state.favs.add(id);
  saveSettings();
  document.querySelectorAll(`.star[data-id="${CSS.escape(id)}"]`).forEach((s) => {
    const on = state.favs.has(id);
    s.classList.toggle("on", on);
    s.textContent = on ? "★" : "☆";
  });
  if (state.favOnly) render();
}

function badges(p) {
  const out = [`<span class="badge b-${p.card}">${CARD_NAMES[p.card]}</span>`];
  if (p.online) out.push(`<span class="badge b-online">можно онлайн</span>`);
  if (p.needsBooking) out.push(`<span class="badge b-book">нужна запись</span>`);
  if (p.limit) out.push(`<span class="badge b-limit">до ${esc(p.limit)} ₪</span>`);
  return out.join("");
}

// ---------- data ----------

async function load() {
  let data;
  try {
    const r = await fetch(DATA_URL, { cache: "no-cache" });
    if (!r.ok) throw new Error(r.status);
    data = await r.json();
  } catch (e) {
    $("status").textContent = "Не удалось загрузить данные. Проверьте интернет.";
    return;
  }
  state.groups = data.groups;
  state.updated = data.updated;
  state.places = data.places.map((p) => {
    const terms = p.terms || "";
    const limit = terms.match(LIMIT_RE);
    // Not the broad group labels: "Одежда и обувь" would also match cosmetics shops
    return Object.assign(p, {
      search: norm([p.name, ...(p.keywords || []), p.category, p.description].join(" ")),
      located: p.branches.filter((b) => b.lat != null),
      needsBooking: BOOKING_RE.test(terms) || !!p.reservation_url,
      limit: limit ? limit[1] : null,
    });
  });

  const sel = $("group");
  for (const [key, labels] of Object.entries(state.groups)) {
    if (!state.places.some((p) => p.group === key)) continue;
    sel.insertAdjacentHTML("beforeend", `<option value="${key}">${esc(labels.ru)}</option>`);
  }
  sel.value = state.group;
  if (sel.value !== state.group) state.group = "";  // saved category no longer exists
  $("status").innerHTML = updatedHtml(data.sources || {}) +
    `<div>${state.places.length} мест · адреса: © OpenStreetMap</div>`;
  render();
  if (!state.place) locate(true);  // a chosen place stays until the user returns
}

// Date of the last successful update of each card's list; a warning when it is old
function updatedHtml(src) {
  const part = (key) => {
    const t = src[key] ? new Date(src[key]) : null;
    const old = !t || Date.now() - t > STALE_DAYS * 86400000;
    const text = `${CARD_NAMES[key]} ${t ? t.toLocaleDateString("ru-RU") : "нет данных"}`;
    return old ? `<span class="stale">⚠ ${text}${t ? " (давно)" : ""}</span>` : text;
  };
  return `<div class="upd">Обновлено: ${Object.keys(CARD_NAMES).map(part).join(" · ")}</div>`;
}

// ---------- filtering ----------

function filtered() {
  const q = norm(state.query);
  const words = q ? q.split(" ").map(stem) : [];
  const origin = state.origin || DEFAULT_ORIGIN;
  const out = [];
  for (const p of state.places) {
    if (state.card !== "all" && p.card !== state.card) continue;
    if (state.group && p.group !== state.group) continue;
    if (state.onlineOnly && !p.online) continue;
    if (state.favOnly && !state.favs.has(p.id)) continue;
    if (words.length && !words.every((w) => p.search.includes(w))) continue;
    let best = Infinity, bestBranch = null;
    for (const b of p.located) {
      const d = distanceKm(origin, b);
      if (d < best) { best = d; bestBranch = b; }
    }
    if (state.radius && !(best <= state.radius)) continue;
    out.push({ p, dist: best, branch: bestBranch });
  }
  out.sort((a, b) => a.dist - b.dist || a.p.name.localeCompare(b.p.name, "he"));
  return out;
}

// ---------- rendering ----------

function render() {
  const rows = filtered();
  if (state.view === "list") renderList(rows);
  else renderMap(rows);
}

function renderList(rows) {
  const el = $("list");
  if (!rows.length) {
    el.innerHTML = `<div class="empty">${state.favOnly && !state.favs.size
      ? "В избранном пока пусто. Нажмите ☆ у магазина, чтобы добавить его."
      : "Ничего не найдено" + (state.radius ? ` в радиусе ${state.radius} км` : "")}</div>`;
    return;
  }
  const html = rows.slice(0, state.shown).map(({ p, dist, branch }, i) => {
    const first = branch || p.branches[0];
    let sub;
    if (first) sub = "📍 " + [first.name, first.address, first.city].filter(Boolean).join(", ") +
      (branch ? "" : " (нет на карте)");
    else if (p.online) sub = "🌐 онлайн";
    else sub = "адрес не указан";
    const host = siteHost(p.website);
    return `<div class="item" data-i="${i}">
      ${p.logo ? `<img src="${esc(p.logo)}" alt="" loading="lazy">` : `<div class="nologo"></div>`}
      <div class="main">
        <div class="name" dir="auto">${esc(p.name)}</div>
        ${p.description ? `<div class="desc">${esc(p.description)}</div>` : ""}
        <div class="sub" dir="auto">${esc(sub)}</div>
        ${p.branches.length > 1 ? `<div class="sub">Филиалов: ${p.branches.length} — все в карточке</div>` : ""}
        ${host ? `<a class="site" href="${esc(siteUrl(p.website))}" target="_blank" rel="noopener">${esc(host)}</a>` : ""}
        <div>${badges(p)}</div>
        <div class="acts">${actions(first, (first && first.phone) || p.phone)}</div>
      </div>
      <div class="side">${starHtml(p)}<div class="dist">${state.origin ? fmtDist(dist, branch && branch.approx) : ""}</div></div>
    </div>`;
  }).join("");
  const more = rows.length > state.shown
    ? `<button class="more" id="more">Показать ещё (${rows.length - state.shown})</button>` : "";
  el.innerHTML = html + more;
  el.querySelectorAll(".item").forEach((n) => n.addEventListener("click", (e) => {
    const star = e.target.closest(".star");
    if (star) toggleFav(star.dataset.id);
    else if (!e.target.closest("a")) showDetail(rows[+n.dataset.i].p);  // links do their own thing
  }));
  if (more) $("more").addEventListener("click", () => { state.shown += PAGE; renderList(rows); });
}

function initMap() {
  map = L.map("map", { preferCanvas: true }).setView(
    [(state.origin || DEFAULT_ORIGIN).lat, (state.origin || DEFAULT_ORIGIN).lng], 13);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19, attribution: "© OpenStreetMap",
  }).addTo(map);
  markerLayer = L.layerGroup().addTo(map);
  // Tap on the map: search around that point instead of the current location
  map.on("click", (e) => setPlace(
    { label: "точка на карте", lat: e.latlng.lat, lng: e.latlng.lng }, false));
}

function renderMap(rows) {
  if (!map) initMap();
  map.invalidateSize();
  markerLayer.clearLayers();
  for (const { p } of rows) {
    for (const b of p.located) {
      const m = L.circleMarker([b.lat, b.lng], {
        radius: b.approx ? 5 : 7, color: "#fff", weight: 1.5,
        fillColor: CARD_COLORS[p.card], fillOpacity: b.approx ? 0.45 : 0.9,
      });
      m.bindPopup(() => {
        const div = document.createElement("div");
        div.innerHTML = `<b dir="auto">${esc(p.name)}</b><br><span dir="auto">${esc(
          [b.address, b.city].filter(Boolean).join(", "))}</span>${b.approx ? "<br><i>примерно, центр города</i>" : ""}
          <br>${badges(p)}<br><button class="popup-btn">Подробнее</button>`;
        div.querySelector("button").onclick = () => showDetail(p);
        return div;
      });
      m.addTo(markerLayer);
    }
  }
  drawOrigin();
}

let radiusCircle = null;
function drawOrigin() {
  if (!map || !state.origin) return;
  const ll = [state.origin.lat, state.origin.lng];
  if (radiusCircle) { radiusCircle.remove(); radiusCircle = null; }
  if (state.radius) {
    radiusCircle = L.circle(ll, { radius: state.radius * 1000, color: "#1a73e8", weight: 1, fillOpacity: 0.04, interactive: false }).addTo(map);
  }
  if (!originMarker) {
    originMarker = L.circleMarker(ll, { radius: 9, color: "#1a73e8", weight: 3, fillColor: "#fff", fillOpacity: 1 })
      .addTo(map).bindTooltip("Точка поиска");
  } else originMarker.setLatLng(ll);
}

function showDetail(p) {
  const origin = state.origin;
  const branches = p.branches.map((b) => ({ b, d: origin && b.lat != null ? distanceKm(origin, b) : Infinity }))
    .sort((x, y) => x.d - y.d);
  const link = (url, text) => url ? `<a href="${esc(siteUrl(url))}" target="_blank" rel="noopener">${text}</a>` : "";
  const SHOW = 15;
  const branchHtml = branches.map(({ b, d }, i) => {
    const addr = [b.address, b.city].filter(Boolean).join(", ");
    return `<div class="branch"${i >= SHOW ? " hidden" : ""}>
      <div dir="auto"><b>${esc(b.name || "")}</b> ${esc(addr)}</div>
      <div class="bmeta">${isFinite(d) ? `<b>${fmtDist(d, b.approx)}</b> · ` : ""}${b.approx ? "координаты приблизительные · " : ""}${
        b.phone ? esc(b.phone) : ""}</div>
      ${b.terms ? `<div class="terms" dir="auto">${esc(b.terms)}</div>` : ""}
      <div class="acts">${actions(b, b.phone || p.phone)}</div>
    </div>`;
  }).join("") + (branches.length > SHOW
    ? `<button class="more" id="allbr">Показать все филиалы (${branches.length})</button>` : "");
  const groupLabel = state.groups[p.group] ? state.groups[p.group].ru : "";
  $("detail-body").innerHTML = `
    <div class="head">
      ${p.logo ? `<img src="${esc(p.logo)}" alt="">` : ""}
      <h2 dir="auto">${esc(p.name)}</h2>
      ${starHtml(p)}
    </div>
    ${p.description ? `<p class="about">${esc(p.description)}</p>` : ""}
    <div>${badges(p)}${p.nationwide ? `<span class="badge b-info">по всей стране</span>` : ""}</div>
    <div style="color:#666;margin-top:4px" dir="auto">${esc(groupLabel)} · ${esc(p.category || "")}</div>
    <h3>Условия</h3>
    <div class="terms" dir="auto">${esc(p.terms || "Особых условий не указано.")}</div>
    <div class="links">
      ${link(p.website, "Сайт: " + esc(siteHost(p.website)))}
      ${link(p.reservation_url, "Забронировать")}
      ${link(p.branch_locator_url, "Филиалы на сайте сети")}
      ${p.phone ? `<a href="tel:${esc(p.phone)}">${esc(p.phone)}</a>` : ""}
    </div>
    <h3>Филиалы (${p.branches.length})${origin ? " — от ближайшего" : ""}</h3>
    ${p.branches_from ? `<div style="color:#666;font-size:13px">Список филиалов взят из Swish — у BuyMe он не опубликован.</div>` : ""}
    ${branchHtml || `<div style="color:#666">${p.online ? "Только онлайн." : "Адреса не опубликованы, см. сайт сети."}</div>`}
  `;
  const body = $("detail-body");
  body.querySelectorAll(".star").forEach((s) => s.addEventListener("click", () => toggleFav(s.dataset.id)));
  const all = $("allbr");
  if (all) all.addEventListener("click", () => {
    body.querySelectorAll(".branch[hidden]").forEach((n) => { n.hidden = false; });
    all.remove();
  });
  $("detail").hidden = false;
}

// ---------- location ----------

function setOrigin(o, recenter) {
  state.origin = o;
  state.shown = PAGE;
  saveSettings();
  if (map && recenter) map.setView([o.lat, o.lng], 14);
  render();
}

function locate(quiet) {
  if (!navigator.geolocation) {
    if (!quiet) alert("Этот браузер не умеет определять местоположение.");
    return;
  }
  const before = state.place;
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      if (state.place !== before) return;  // another place was chosen while waiting
      state.place = null;
      state.live = true;
      setOrigin({ lat: pos.coords.latitude, lng: pos.coords.longitude }, true);
      showPlace();
    },
    () => { if (!quiet) alert("Нет доступа к местоположению. Разрешите его в настройках браузера или введите адрес в поле «Рядом с»."); },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
}

// ---------- chosen place ----------

function validPlace(x) {
  return !!x && typeof x.label === "string" && Number.isFinite(x.lat) && Number.isFinite(x.lng);
}

function setPlace(place, recenter) {
  state.place = place;
  setOrigin({ lat: place.lat, lng: place.lng }, recenter);
  showPlace();
  $("list").scrollTop = 0;
}

function showPlace() {
  let label = "Тель-Авив (место не определено)";
  if (state.place) label = state.place.label;
  else if (state.live) label = "моё местоположение";
  else if (state.origin) label = "последнее известное место";
  $("place-label").textContent = label;
  $("tome").hidden = !state.place;
}

// Short label: "street house, city" instead of the full administrative address
function placeLabel(r) {
  const a = r.address || {};
  const city = a.city || a.town || a.village || a.municipality || a.hamlet || "";
  const street = [a.road || a.pedestrian, a.house_number].filter(Boolean).join(" ");
  const parts = street ? [street, city] : [r.name, city];
  const label = [...new Set(parts.filter(Boolean))].join(", ");
  return label || r.display_name;
}

async function geocode(q) {
  // "ps" covers Israeli towns that OpenStreetMap files under the West Bank
  const params = new URLSearchParams({
    q, format: "jsonv2", limit: 8, countrycodes: "il,ps", addressdetails: 1, "accept-language": "ru,he,en",
  });
  const r = await fetch(`${GEOCODE_URL}?${params}`);
  if (!r.ok) throw new Error(r.status);
  const out = [];
  for (const x of await r.json()) {
    const pl = { label: placeLabel(x), lat: +x.lat, lng: +x.lon };
    // The same town or building often comes back several times
    if (validPlace(pl) && !out.some((o) => o.label === pl.label && distanceKm(o, pl) < 5)) out.push(pl);
  }
  return out;
}

function placeButtons(el, places) {
  el.innerHTML = places.map((x, i) =>
    `<button type="button" class="place-opt" data-i="${i}" dir="auto">${esc(x.label)}</button>`).join("");
  el.querySelectorAll("button").forEach((n) => n.addEventListener("click", () => {
    const pl = places[+n.dataset.i];
    state.recents = [pl, ...state.recents.filter((x) => x.label !== pl.label)].slice(0, MAX_RECENTS);
    closePlacePanel();
    setPlace(pl, true);
  }));
}

let placeSearch = 0;  // number of the latest search; older answers are ignored
function openPlacePanel() {
  $("place-q").value = "";
  $("place-msg").textContent = "";
  $("place-results").innerHTML = "";
  $("recents-title").hidden = !state.recents.length;
  placeButtons($("recents"), state.recents);
  $("place-panel").hidden = false;
  $("place-q").focus();
}
function closePlacePanel() { placeSearch++; $("place-panel").hidden = true; }

async function searchPlace(e) {
  e.preventDefault();
  const q = $("place-q").value.trim();
  if (!q) return;
  const id = ++placeSearch;
  $("place-results").innerHTML = "";
  $("place-msg").textContent = "Ищу…";
  $("place-go").disabled = true;
  let found = [], msg = "";
  try {
    found = await geocode(q);
    msg = found.length ? "Выберите подходящий вариант:"
      : "Не нашлось. Попробуйте без номера дома или только город.";
  } catch (err) {
    msg = "Поиск адреса сейчас недоступен. Проверьте интернет.";
  }
  $("place-go").disabled = false;
  if (id !== placeSearch) return;
  $("place-msg").textContent = msg;
  placeButtons($("place-results"), found);
}

// ---------- events ----------

let qTimer;
$("q").addEventListener("input", (e) => {
  clearTimeout(qTimer);
  qTimer = setTimeout(() => { state.query = e.target.value; state.shown = PAGE; render(); }, 200);
});
// Every filter change: back to the first page, remember, redraw
function changed() { state.shown = PAGE; saveSettings(); render(); }
$("group").addEventListener("change", (e) => { state.group = e.target.value; changed(); });
$("online").addEventListener("change", (e) => { state.onlineOnly = e.target.checked; changed(); });
$("radius").addEventListener("change", (e) => { state.radius = +e.target.value; if (map) drawOrigin(); changed(); });
$("favs").addEventListener("click", () => {
  state.favOnly = !state.favOnly;
  $("favs").classList.toggle("on", state.favOnly);
  changed();
});
$("locate").addEventListener("click", () => locate(false));
$("tome").addEventListener("click", () => locate(false));
$("place").addEventListener("click", openPlacePanel);
$("place-form").addEventListener("submit", searchPlace);
$("place-close").addEventListener("click", closePlacePanel);
$("place-panel").addEventListener("click", (e) => { if (e.target.id === "place-panel") closePlacePanel(); });
function setCard(card) {
  state.card = card;
  document.querySelectorAll("#cards button").forEach((x) => x.classList.toggle("on", x.dataset.card === card));
}
function setView(view) {
  state.view = view;
  document.querySelectorAll(".tabs button[data-view]").forEach((x) => x.classList.toggle("on", x.dataset.view === view));
  $("list").hidden = view !== "list";
  $("map").hidden = view !== "map";
}
document.querySelectorAll("#cards button").forEach((b) => b.addEventListener("click", () => {
  setCard(b.dataset.card); changed();
}));
document.querySelectorAll(".tabs button[data-view]").forEach((b) => b.addEventListener("click", () => {
  setView(b.dataset.view); saveSettings(); render();
}));
$("close").addEventListener("click", () => { $("detail").hidden = true; });
$("detail").addEventListener("click", (e) => { if (e.target.id === "detail") $("detail").hidden = true; });

if ("serviceWorker" in navigator) {
  // When a new version takes over an already controlled page, reload once to show it
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadController && !reloaded) { reloaded = true; location.reload(); }
  });
  navigator.serviceWorker.register("sw.js");
}
// Restore the last session's choices before the first render
(function restore() {
  const s = loadSettings();
  setCard(CARD_NAMES[s.card] ? s.card : "all");
  state.group = s.group || "";
  state.onlineOnly = !!s.onlineOnly;
  $("online").checked = state.onlineOnly;
  state.radius = [1, 3, 10, 25].includes(s.radius) ? s.radius : 0;
  $("radius").value = String(state.radius);
  state.favs = new Set(Array.isArray(s.favs) ? s.favs : []);
  state.favOnly = !!s.favOnly;
  $("favs").classList.toggle("on", state.favOnly);
  if (s.origin && isFinite(s.origin.lat) && isFinite(s.origin.lng)) state.origin = s.origin;
  state.recents = Array.isArray(s.recents) ? s.recents.filter(validPlace).slice(0, MAX_RECENTS) : [];
  if (validPlace(s.place)) {
    state.place = s.place;
    state.origin = { lat: s.place.lat, lng: s.place.lng };
  }
  showPlace();
  setView(s.view === "map" ? "map" : "list");
})();
load();
