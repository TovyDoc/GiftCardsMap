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
};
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

function fmtDist(km) {
  if (!isFinite(km)) return "";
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
  const day = (iso) => iso ? new Date(iso).toLocaleDateString("ru-RU") : "—";
  const src = data.sources || {};
  $("status").textContent = `${state.places.length} мест · данные: BuyMe ${day(src.buyme)}, ` +
    `Swish ${day(src.swish)} · 📍 или касание карты — точка поиска`;
  render();
  locate(true);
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
    if (words.length && !words.every((w) => p.search.includes(w))) continue;
    let best = Infinity, bestBranch = null;
    for (const b of p.located) {
      const d = distanceKm(origin, b);
      if (d < best) { best = d; bestBranch = b; }
    }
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
    el.innerHTML = `<div class="empty">Ничего не найдено</div>`;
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
        ${host ? `<a class="site" href="${esc(siteUrl(p.website))}" target="_blank" rel="noopener">${esc(host)}</a>` : ""}
        <div>${badges(p)}</div>
      </div>
      <div class="dist">${state.origin ? fmtDist(dist) : ""}</div>
    </div>`;
  }).join("");
  const more = rows.length > state.shown
    ? `<button class="more" id="more">Показать ещё (${rows.length - state.shown})</button>` : "";
  el.innerHTML = html + more;
  el.querySelectorAll(".item").forEach((n) => n.addEventListener("click", (e) => {
    if (!e.target.closest("a")) showDetail(rows[+n.dataset.i].p);  // links open the site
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
  map.on("click", (e) => setOrigin({ lat: e.latlng.lat, lng: e.latlng.lng }, false));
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

function drawOrigin() {
  if (!map || !state.origin) return;
  const ll = [state.origin.lat, state.origin.lng];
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
  const branchHtml = branches.map(({ b, d }) => {
    const addr = [b.address, b.city].filter(Boolean).join(", ");
    const dest = b.lat != null ? `${b.lat},${b.lng}` : encodeURIComponent(addr);
    const nav = b.lat != null
      ? `<a href="https://www.google.com/maps/dir/?api=1&destination=${dest}" target="_blank">Google Maps</a>
         <a href="https://waze.com/ul?ll=${dest}&navigate=yes" target="_blank">Waze</a>`
      : (addr ? `<a href="https://www.google.com/maps/search/?api=1&query=${dest}" target="_blank">Найти на карте</a>` : "");
    return `<div class="branch">
      <div dir="auto"><b>${esc(b.name || "")}</b> ${esc(addr)}</div>
      <div>${isFinite(d) ? fmtDist(d) + " · " : ""}${b.approx ? "координаты приблизительные · " : ""}${
        b.phone ? `<a href="tel:${esc(b.phone)}">${esc(b.phone)}</a>` : ""}</div>
      ${b.terms ? `<div class="terms" dir="auto">${esc(b.terms)}</div>` : ""}
      <div class="nav">${nav}</div>
    </div>`;
  }).join("");
  const groupLabel = state.groups[p.group] ? state.groups[p.group].ru : "";
  $("detail-body").innerHTML = `
    <div class="head">
      ${p.logo ? `<img src="${esc(p.logo)}" alt="">` : ""}
      <h2 dir="auto">${esc(p.name)}</h2>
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
    <h3>Адреса (${p.branches.length})</h3>
    ${p.branches_from ? `<div style="color:#666;font-size:13px">Список филиалов взят из Swish — у BuyMe он не опубликован.</div>` : ""}
    ${branchHtml || `<div style="color:#666">${p.online ? "Только онлайн." : "Адреса не опубликованы, см. сайт сети."}</div>`}
  `;
  $("detail").hidden = false;
}

// ---------- location ----------

function setOrigin(o, recenter) {
  state.origin = o;
  state.shown = PAGE;
  if (map && recenter) map.setView([o.lat, o.lng], 14);
  render();
}

function locate(quiet) {
  if (!navigator.geolocation) return;
  navigator.geolocation.getCurrentPosition(
    (pos) => setOrigin({ lat: pos.coords.latitude, lng: pos.coords.longitude }, true),
    () => { if (!quiet) alert("Нет доступа к местоположению. Разрешите его в настройках браузера или нажмите точку на карте."); },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
}

// ---------- events ----------

let qTimer;
$("q").addEventListener("input", (e) => {
  clearTimeout(qTimer);
  qTimer = setTimeout(() => { state.query = e.target.value; state.shown = PAGE; render(); }, 200);
});
$("group").addEventListener("change", (e) => { state.group = e.target.value; state.shown = PAGE; render(); });
$("online").addEventListener("change", (e) => { state.onlineOnly = e.target.checked; state.shown = PAGE; render(); });
$("locate").addEventListener("click", () => locate(false));
document.querySelectorAll("#cards button").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll("#cards button").forEach((x) => x.classList.toggle("on", x === b));
  state.card = b.dataset.card; state.shown = PAGE; render();
}));
document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("on", x === b));
  state.view = b.dataset.view;
  $("list").hidden = state.view !== "list";
  $("map").hidden = state.view !== "map";
  render();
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
load();
