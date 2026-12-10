"use strict";

// ============================================================ 기본 도구
const store = {
  get(k, area = localStorage) { try { return area.getItem(k); } catch { return null; } },
  set(k, v, area = localStorage) { try { area.setItem(k, v); return true; } catch { return false; } },
};
const $ = (id) => document.getElementById(id);
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
/** 작은 DOM 도우미: h("div", {class:"x"}, 자식...) */
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k === "style") e.style.cssText = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k.startsWith("--")) e.style.setProperty(k, v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k);
  return e;
}
const fmt = (n) => Math.round(Number(n) || 0).toLocaleString("ko-KR");
const signed = (n) => (n > 0 ? "+" : n < 0 ? "−" : "±") + fmt(Math.abs(n));
const swatch = (color) => h("i", { class: "sw", "--c": color });

function makeToken() {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
}
let token = store.get("pc-token");
if (!token || !/^[a-f0-9]{32}$/.test(token)) {
  token = makeToken();
  store.set("pc-token", token);
}

// 이야기 본문: "대사"는 진하게, *지문*은 기울여서
const STORY_RE = /("[^"\n]{1,400}"|“[^”\n]{1,400}”|「[^」\n]{1,400}」|『[^』\n]{1,400}』|\*[^*\n]{1,400}\*)/g;
function storyNodes(text) {
  const frag = document.createDocumentFragment();
  let last = 0;
  for (const m of text.matchAll(STORY_RE)) {
    if (m.index > last) frag.append(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith("*")) frag.append(el("span", "em", tok.slice(1, -1)));
    else if (tok.startsWith("「")) frag.append(el("b", "nm", tok));
    else frag.append(el("span", "dlg", tok));
    last = m.index + tok.length;
  }
  if (last < text.length) frag.append(text.slice(last));
  return frag;
}

const STAT_KO = { defense: "국방", economy: "경제", technology: "기술", education: "교육", diplomacy: "외교", internal: "내치" };
const REL_KO = { war: "전쟁", alliance: "동맹", peace: "평화 조약", neutral: "중립" };

// ============================================================ 상태
let ws = null;
let joinInfo = null;
let joined = false;
let stopped = false;
let reconnectDelay = 1000;
let state = null;
let log = [];
let roomKey = null;
let pending = null; // { inputs, comp, text, kind, date }
let pendingRestore = null;
let prevDraft = null;
let settingsDirty = false;
let editingN = null;
let sideTab = "nation";
let worldView = null; // 세계 탭에서 보고 있는 나라 id
let builtOptions = false;
let lastHostView = null;
let lastSubmitted = store.get("pc-last") || "";
let worldData = null;
let map = null;
let selectedTerr = null;
let foundTerr = null;
let borders = {};

const me = () => state?.members.find((m) => m.id === state.you);
const isHost = () => Boolean(state && state.hostId === state.you);
const nations = () => state?.world.nations || [];
const nationById = (id) => nations().find((n) => n.id === id);
const myNation = () => nationById(state?.yourNation);
const ownerOf = (tid) => nationById(state?.world.owner[tid]);
const terrName = (tid) => worldData?.territories.find((t) => t.id === tid)?.name || tid;
const firstPart = (s) => String(s).split(" · ")[0].trim();
const modelLabel = (m) => (m === "mock" ? "테스트" : String(m || "").replace("claude-", "").replace(/-(\d+)-(\d+)$/, " $1.$2"));
function relationOf(a, b) {
  const r = state?.world.relations.find(([x, y]) => (x === a && y === b) || (x === b && y === a));
  return r ? r[2] : "neutral";
}

// 지도 데이터는 한 번만 받는다
const worldPromise = fetch("world.json")
  .then((r) => r.json())
  .then((d) => (worldData = d))
  .catch(() => null);

// ============================================================ 테마
function applyTheme(t) {
  if (t) document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
  const light = document.documentElement.dataset.theme === "light";
  $("theme-icon").setAttribute("href", light ? "#i-moon" : "#i-sun");
  document.querySelector('meta[name="theme-color"]').content = light ? "#ffffff" : "#000000";
}
function toggleTheme() {
  const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  store.set("pc-theme", next);
  applyTheme(next);
}
applyTheme(document.documentElement.dataset.theme);
$("theme-btn").onclick = toggleTheme;

// ============================================================ 입장
const WORDS_A = ["달빛", "안개", "모래", "새벽", "구름", "바람", "서리", "등불", "은빛", "들꽃"];
const WORDS_B = ["여우", "수달", "까마귀", "고래", "사슴", "부엉이", "고양이", "늑대", "참새", "두더지"];
const rnd = () => crypto.getRandomValues(new Uint32Array(1))[0];
const pick = (arr) => arr[rnd() % arr.length];
const randomCode = () => `${pick(WORDS_A)}${pick(WORDS_B)}-${(rnd() % 9000) + 1000}`;

const joinForm = $("join-form");
const presetOf = () => joinForm.elements.namedItem("preset").value;
$("j-name").value = store.get("pc-name") || "";
$("j-access").value = store.get("pc-access", sessionStorage) || "";
const savedRoom = store.get("pc-room", sessionStorage);
if (savedRoom) {
  joinForm.elements.namedItem("preset").value = "join";
  $("j-room").value = savedRoom;
}
function syncJoinMode() {
  const joining = presetOf() === "join";
  $("room-label").replaceChildren("방 코드 ", el("small", null, joining ? "친구에게 받은 코드" : "친구에게 알려 줄 코드"));
  $("room-random").hidden = joining;
  $("join-btn").textContent = joining ? "들어가기" : presetOf() === "solo" ? "혼자 시작하기" : "방 만들기";
  $("j-room").placeholder = joining ? "예: 달빛여우-4821" : "";
  if (!joining && !$("j-room").value) $("j-room").value = randomCode();
}
joinForm.addEventListener("change", (e) => {
  if (e.target.name !== "preset") return;
  if (e.target.value === "join") $("j-room").value = savedRoom || "";
  else if (!$("j-room").value || $("j-room").value === savedRoom) $("j-room").value = randomCode();
  syncJoinMode();
});
$("room-random").onclick = () => ($("j-room").value = randomCode());
syncJoinMode();

fetch("config")
  .then((r) => r.json())
  .then((cfg) => {
    $("access-field").hidden = !cfg.needsAccess;
    $("mock-note").hidden = !cfg.mock;
  })
  .catch(() => {});

// 입장 화면 미리보기 지도
worldPromise.then((data) => {
  if (!data || !window.WorldMap) return;
  const sample = [
    { id: "a", name: "세종", color: "#4f7cc9", territories: ["KOR", "CHN-NE", "RUS-AM"], capitalTerritory: "KOR", alive: true },
    { id: "b", name: "북방 칸국", color: "#c9644f", territories: ["MNG", "RUS-BK", "CHN-N", "KAZ-E"], capitalTerritory: "MNG", alive: true },
    { id: "c", name: "벨라 공화국", color: "#4fa37a", territories: ["ITA", "FRA", "ESP"], capitalTerritory: "ITA", alive: true },
    { id: "d", name: "성도 아르텐", color: "#c9a24f", territories: ["EGY", "SAU", "IRQ"], capitalTerritory: "EGY", alive: true },
  ];
  const owner = {};
  for (const n of sample) for (const t of n.territories) owner[t] = n.id;
  const pm = new WorldMap($("preview-map"), data);
  pm.setWorld(owner, sample, "a");
  Promise.all(sample.map((n) => fetch(`border?ids=${n.territories.join(",")}`).then((r) => r.json()).then((j) => [n.id, j.d])))
    .then((pairs) => pm.setBorders(Object.fromEntries(pairs)))
    .catch(() => {});
});

joinForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const preset = presetOf();
  joinInfo = {
    access: $("j-access").value,
    room: $("j-room").value.trim(),
    name: $("j-name").value.trim(),
    preset: preset === "join" ? undefined : preset,
  };
  $("join-error").textContent = "";
  $("join-btn").disabled = true;
  store.set("pc-name", joinInfo.name);
  stopped = false;
  connect();
});

function connect() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const base = location.pathname.replace(/[^/]*$/, "");
  ws = new WebSocket(`${proto}//${location.host}${base}ws`);
  ws.onopen = () => {
    reconnectDelay = 1000;
    ws.send(JSON.stringify({ t: "join", token, ...joinInfo }));
  };
  ws.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    handle(msg);
  };
  ws.onclose = () => {
    if (stopped || !joined) {
      $("join-btn").disabled = false;
      return;
    }
    setStatus("연결이 끊겼어요. 다시 잇는 중…");
    setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 15000);
  };
}
function sendMsg(msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
  else toast("연결이 끊겨 있어요. 잠시 후 다시 해 주세요.", true);
}
function leave(message) {
  stopped = true;
  joined = false;
  ws?.close();
  $("app").hidden = true;
  $("join-screen").hidden = false;
  state = null;
  log = [];
  pending = null;
  builtOptions = false;
  lastHostView = null;
  if (message) $("join-error").textContent = message;
}

// ============================================================ 서버 메시지
function handle(msg) {
  switch (msg.t) {
    case "join_error":
      if (joined) leave(msg.text);
      else {
        $("join-error").textContent = msg.text;
        $("join-btn").disabled = false;
        stopped = true;
        ws.close();
      }
      break;
    case "joined":
      if (!joined && joinInfo.preset && !msg.created) toast("이미 있는 방 코드라서 그 방으로 들어갔어요.");
      joined = true;
      roomKey = msg.roomKey;
      joinInfo.preset = undefined;
      store.set("pc-room", joinInfo.room, sessionStorage);
      store.set("pc-access", joinInfo.access, sessionStorage);
      $("invite-code").textContent = joinInfo.room;
      $("join-screen").hidden = true;
      $("app").hidden = false;
      $("join-btn").disabled = false;
      initMap();
      if (msg.isNewRoom) {
        const backup = readBackup();
        pendingRestore = backup?.log?.some((e) => e.type === "turn") ? backup : null;
      }
      break;
    case "state":
      state = msg;
      renderState();
      break;
    case "log": {
      const grew = msg.log?.length > log.length;
      log = msg.log || [];
      if (log.some((e) => e.type === "turn")) {
        pendingRestore = null;
        if (grew) sendMsg({ t: "export", purpose: "backup" });
      }
      renderFeed();
      renderState();
      break;
    }
    case "gen_start":
      pending = { inputs: (msg.inputs || []).slice(), comp: null, text: "", kind: msg.kind, date: msg.date, turn: msg.turn, resumed: msg.resumed };
      renderFeed(true);
      renderLive();
      break;
    case "comp_start":
      if (!pending) break;
      pending.comp = { id: msg.id, name: msg.name, text: "" };
      renderFeed();
      renderLive();
      break;
    case "comp_delta":
      if (!pending?.comp) break;
      pending.comp.text += msg.text;
      updateLive("live-comp", pending.comp.text, false);
      break;
    case "comp_end":
      if (!pending) break;
      pending.inputs.push({ name: msg.name, nation: msg.nation, nationName: msg.nationName, text: msg.text, ai: true });
      pending.comp = null;
      renderFeed();
      renderLive();
      break;
    case "delta":
      if (!pending) break;
      pending.text += msg.text;
      updateLive("live-story", pending.text, true);
      break;
    case "gen_end":
      pending = null;
      renderFeed();
      renderLive();
      break;
    case "notice":
      toast(msg.text, msg.kind === "error");
      addOoc({ system: true, text: msg.text, kind: msg.kind, at: Date.now() }, true);
      break;
    case "error":
      toast(msg.text, true);
      break;
    case "ooc":
      addOoc(msg.entry);
      break;
    case "ooc_history":
      $("ooc-list").replaceChildren();
      (msg.entries || []).forEach((e) => addOoc(e, true));
      if (!msg.entries?.length) $("ooc-list").append(el("p", "ooc-empty", "진행자는 못 보는 우리끼리 대화방이에요."));
      break;
    case "roll_result":
      attachToInput(msg.text);
      toast(`주사위 ${msg.total} — 명령 끝에 붙여 뒀어요.`);
      break;
    case "borders":
      borders = msg.borders || {};
      map?.setBorders(borders);
      break;
    case "export_data":
      if (msg.purpose === "download") {
        const title = (state?.settings.title || "파티챗").replace(/[\\/:*?"<>|]/g, "_");
        download(`${title}-${fileStamp()}.json`, JSON.stringify(msg.data, null, 2), "application/json");
      } else writeBackup(msg.data);
      break;
    case "kicked":
      leave("방장이 방에서 내보냈어요.");
      break;
    case "replaced":
      leave("다른 탭에서 같은 방에 들어가서 이 탭은 연결을 끊었어요.");
      break;
  }
}

// ============================================================ 지도
async function initMap() {
  if (map) return;
  const data = await worldPromise;
  if (!data) return toast("지도를 불러오지 못했어요. 새로고침해 주세요.", true);
  map = new WorldMap($("map"), data, { onSelect: onTerrSelect, onHover: onTerrHover });
  map.setBorders(borders);
  if (state) {
    syncMap();
    const mine = myNation();
    if (mine?.territories.length) map.focusOn(mine.territories);
  }
}

function syncMap() {
  if (!map || !state) return;
  map.setWorld(state.world.owner, nations(), state.yourNation);
  const picking = !myNation()?.alive;
  map.setPickMode(picking);
  $("found-banner").hidden = !picking;
  // 범례: 살아 있는 나라들
  const legend = $("map-legend");
  legend.replaceChildren(...nations().filter((n) => n.alive && n.territories.length).map((n) => h("span", {}, swatch(n.color), n.name)));
  if (selectedTerr) renderTerrCard(selectedTerr);
}

function onTerrHover(id, x, y) {
  const tip = $("map-tip");
  if (!id) return (tip.hidden = true);
  const n = ownerOf(id);
  tip.replaceChildren(terrName(id), el("small", null, n ? `「${n.name}」` : "주인 없음"));
  const r = $("map-wrap").getBoundingClientRect();
  tip.style.left = `${Math.min(x - r.left + 14, r.width - 160)}px`;
  tip.style.top = `${y - r.top + 14}px`;
  tip.hidden = false;
}

function onTerrSelect(id) {
  selectedTerr = id;
  $("map-tip").hidden = true;
  if (!id) return ($("terr-card").hidden = true);
  // 나라가 없으면 빈 땅을 누르는 즉시 건국 창
  if (state && !myNation()?.alive && !ownerOf(id)) {
    openFound(id);
  }
  renderTerrCard(id);
}

function orderText(kind, tid, n) {
  const place = `${terrName(tid)}(${tid})`;
  switch (kind) {
    case "develop": return `[내정] ${place}의 개간과 도로 건설에 투자한다.`;
    case "settle": return `[개척] ${place}에 정착민과 수비대를 보내 개척한다.`;
    case "march": return n ? `[군사] 「${n.name}」의 ${place}로 진군한다.` : `[군사] ${place}로 군대를 보내 점령한다.`;
    case "envoy": return `[외교] 「${n.name}」에 사절을 보내 우호 조약을 제안한다.`;
    case "war": return `[군사] 「${n.name}」에 선전포고한다.`;
    case "trade": return `[외교] 「${n.name}」과(와) 교역 협정을 맺자고 제안한다.`;
    default: return "";
  }
}

function renderTerrCard(id) {
  const card = $("terr-card");
  const t = worldData?.territories.find((x) => x.id === id);
  if (!t || !state) return (card.hidden = true);
  const owner = ownerOf(id);
  const mine = myNation();
  const hasNation = mine?.alive;
  const act = (label, kind, primary) =>
    h("button", { class: "btn sm" + (primary ? " primary" : ""), type: "button", onclick: () => insertOrder(orderText(kind, id, owner)) }, label);

  const actions = [];
  if (!hasNation) {
    if (!owner) actions.push(h("button", { class: "btn sm primary", type: "button", onclick: () => openFound(id) }, "여기에 나라 세우기"));
  } else if (owner?.id === mine.id) {
    actions.push(act("개발하기", "develop", true));
  } else if (!owner) {
    actions.push(act("개척하기", "settle", true), act("진군", "march"));
  } else {
    actions.push(act("사절 보내기", "envoy"), act("교역 제안", "trade"), act("진군", "march"), act("선전포고", "war"));
  }

  const meta = h(
    "div",
    { class: "meta" },
    h("div", { class: "owner" }, owner ? [swatch(owner.color), `「${owner.name}」`, owner.player ? el("small", "hint", owner.player) : owner.ai ? el("small", "hint", "AI") : null] : el("span", "hint", "주인 없는 땅")),
    h("div", {}, `면적 약 ${fmt(t.area)}㎢`),
    owner && owner.capitalTerritory === id ? h("div", {}, `수도 ${owner.capital}`) : null,
  );

  const parts = [
    h("div", { class: "head" }, h("b", {}, t.name), h("code", {}, t.id), h("button", { class: "btn quiet sm", type: "button", onclick: () => { map.select(null); onTerrSelect(null); } }, "닫기")),
    meta,
    actions.length ? h("div", { class: "acts-row" }, actions) : null,
  ];
  if (owner && !owner.ai && !owner.player && hasNation === false) {
    parts.push(h("button", { class: "btn sm", type: "button", onclick: () => sendMsg({ t: "claim", id: owner.id }) }, "이 나라 맡기"));
  }
  if (isHost()) {
    const sel = h("select", { onchange: (e) => sendMsg({ t: "territory_set", territory: id, owner: e.target.value || null }) },
      h("option", { value: "" }, "주인 없음"),
      nations().filter((n) => n.alive).map((n) => h("option", { value: n.id, selected: owner?.id === n.id }, n.name)));
    parts.push(h("div", { class: "gm" }, "방장 권한 · 주인", sel));
  }
  card.replaceChildren(...parts.filter(Boolean));
  card.hidden = false;
}

function insertOrder(text) {
  if (!text) return;
  const i = $("action-input");
  setKind("act");
  i.value = i.value.trim() ? `${i.value.trim()}\n${text}` : text;
  i.focus();
  i.setSelectionRange(i.value.length, i.value.length);
  if (window.innerWidth <= 640) {
    map?.select(null);
    $("terr-card").hidden = true;
  }
  toast("명령을 입력창에 넣었어요. 고쳐서 내도 돼요.");
}

$("zoom-in").onclick = () => map?.zoomBy(0.7);
$("zoom-out").onclick = () => map?.zoomBy(1.4);
$("zoom-fit").onclick = () => map?.fit();
$("zoom-mine").onclick = () => {
  const n = myNation();
  if (n?.territories.length) map?.focusOn(n.territories);
  else toast("아직 나라가 없어요. 빈 땅을 골라 세워 보세요.");
};

// 지도 크기 조절
const center = $("center");
const savedMapH = Number(store.get("pc-map-h"));
if (savedMapH > 80) center.style.setProperty("--map-h", `${savedMapH}px`);
if (store.get("pc-map-hidden") === "1") center.classList.add("map-hidden");
function toggleMap(force) {
  const hidden = force ?? !center.classList.contains("map-hidden");
  center.classList.toggle("map-hidden", hidden);
  store.set("pc-map-hidden", hidden ? "1" : "0");
  if (!hidden) setTimeout(() => map?.resize(), 0);
}
$("map-toggle").onclick = () => toggleMap();
(() => {
  const sp = $("splitter");
  let startY = 0;
  let startH = 0;
  sp.addEventListener("pointerdown", (e) => {
    sp.setPointerCapture(e.pointerId);
    startY = e.clientY;
    startH = $("map-wrap").getBoundingClientRect().height;
    const move = (ev) => {
      const max = center.getBoundingClientRect().height - 160;
      const hgt = Math.max(120, Math.min(max, startH + ev.clientY - startY));
      center.style.setProperty("--map-h", `${hgt}px`);
    };
    const up = () => {
      sp.removeEventListener("pointermove", move);
      sp.removeEventListener("pointerup", up);
      store.set("pc-map-h", String(Math.round($("map-wrap").getBoundingClientRect().height)));
    };
    sp.addEventListener("pointermove", move);
    sp.addEventListener("pointerup", up);
  });
  sp.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const cur = $("map-wrap").getBoundingClientRect().height;
    center.style.setProperty("--map-h", `${Math.max(120, cur + (e.key === "ArrowDown" ? 40 : -40))}px`);
  });
})();

// ============================================================ 건국
const FOCUS_DESC = { balanced: "균형", military: "군사", commerce: "상업", scholar: "학술", diplomacy: "외교", internal: "내정" };
function colorChoices(box, name, current, taken) {
  box.replaceChildren(
    ...(state?.options.colors || []).map((c) =>
      h("label", { title: c }, h("input", { type: "radio", name, value: c, checked: c === current, disabled: taken.has(c) && c !== current }), h("span", { "--c": c })),
    ),
  );
}
function openFound(tid) {
  if (!state) return;
  foundTerr = tid;
  const f = $("found-form");
  const t = worldData?.territories.find((x) => x.id === tid);
  $("found-where").replaceChildren(
    h("span", {}, "건국할 땅"),
    h("b", {}, t?.name || tid),
    h("small", {}, `${tid} · 약 ${fmt(t?.area)}㎢`),
    h("button", { class: "link", type: "button", onclick: () => { $("found-modal").close(); toast("지도에서 다른 빈 땅을 눌러 주세요."); } }, "다른 땅 고르기"),
  );
  if (!f.elements.namedItem("ruler").value) f.elements.namedItem("ruler").value = me()?.name || "";
  $("found-focus").replaceChildren(
    ...Object.entries(state.options.focus).map(([k, label]) => h("label", {}, h("input", { type: "radio", name: "focus", value: k, checked: k === "balanced" }), h("span", {}, label))),
  );
  const taken = new Set(nations().map((n) => n.color));
  const free = state.options.colors.find((c) => !taken.has(c)) || state.options.colors[0];
  colorChoices($("found-colors"), "color", free, taken);
  if (!$("found-modal").open) $("found-modal").showModal();
  setTimeout(() => f.elements.namedItem("name").focus(), 30);
}
$("found-form").addEventListener("submit", (e) => {
  const f = e.target;
  const val = (n) => f.elements.namedItem(n)?.value || "";
  if (!val("name").trim()) {
    e.preventDefault();
    return toast("나라 이름을 적어 주세요.", true);
  }
  sendMsg({ t: "nation_found", territory: foundTerr, name: val("name"), capital: val("capital"), ruler: val("ruler"), race: val("race"), government: val("government"), focus: val("focus"), color: val("color") });
  setTimeout(() => { const n = myNation(); if (n) map?.focusOn(n.territories); }, 400);
});

// 나라 고치기 (내 나라: 기본 정보 / 방장: 모든 나라의 수치까지)
let editingNation = null;
function openNationEdit(id) {
  const n = nationById(id);
  if (!n) return;
  editingNation = id;
  const f = $("nation-form");
  $("nation-modal-title").textContent = `「${n.name}」 고치기`;
  for (const k of ["name", "capital", "ruler", "race", "government"]) f.elements.namedItem(k).value = n[k] || "";
  const taken = new Set(nations().filter((x) => x.id !== id).map((x) => x.color));
  colorChoices($("nation-colors"), "ncolor", n.color, taken);
  const box = $("nation-numbers");
  box.replaceChildren();
  if (isHost()) {
    box.append(h("h4", {}, "수치 (방장만)"));
    for (const [k, label] of Object.entries(STAT_KO)) box.append(h("label", { class: "field" }, h("span", {}, label), h("input", { type: "text", inputmode: "numeric", "data-stat": k, value: n.stats[k] })));
    for (const [k, label] of [["population", "인구"], ["treasury", "국고"], ["military", "전력"], ["influence", "영향력"]]) box.append(h("label", { class: "field" }, h("span", {}, label), h("input", { type: "text", inputmode: "numeric", "data-num": k, value: n[k] })));
  }
  box.hidden = !isHost();
  $("nation-modal").showModal();
}
$("nation-form").addEventListener("submit", (e) => {
  const f = e.target;
  const nation = {};
  for (const k of ["name", "capital", "ruler", "race", "government"]) nation[k] = f.elements.namedItem(k).value;
  nation.color = f.elements.namedItem("ncolor")?.value;
  if (isHost()) {
    nation.stats = {};
    f.querySelectorAll("[data-stat]").forEach((i) => (nation.stats[i.dataset.stat] = Number(i.value.replace(/[^\d-]/g, ""))));
    f.querySelectorAll("[data-num]").forEach((i) => (nation[i.dataset.num] = Number(i.value.replace(/[^\d-]/g, ""))));
  }
  sendMsg({ t: "nation_edit", id: editingNation, nation });
});

// ============================================================ 상단 · 상태
function statusOf(m) {
  if (!m.connected) return { cls: "off", label: "자리 비움" };
  if (!m.nationId) return { cls: "", label: "건국 전" };
  if (m.submitted) return m.passed ? { cls: "passed", label: "지켜봄" } : { cls: "done", label: "냈음" };
  return { cls: "", label: "쓰는 중" };
}

function renderState() {
  if (!state) return;
  const s = state.settings;
  const host = isHost();
  const gen = Boolean(state.generating);
  const mine = myNation();
  const hasNation = Boolean(mine?.alive);
  const players = state.members.filter((m) => m.connected && m.nationId && nationById(m.nationId)?.alive);
  const done = players.filter((m) => m.submitted).length;
  const hasTurn = log.some((e) => e.type === "turn");
  const viewKey = `${host}|${hasNation}`;
  if (lastHostView !== viewKey) {
    lastHostView = viewKey;
    renderFeed();
  }

  document.title = `${s.title} · 파티챗`;
  $("room-title").textContent = s.title;
  $("room-date").textContent = state.date;
  $("room-sub").textContent = `${state.turn}턴 · ${state.options.eras[s.era]} · 한 턴 ${state.options.units[s.unit]}`;
  renderLive();
  syncMap();

  // 입력창 위 현황
  const roster = $("roster");
  roster.replaceChildren();
  for (const m of state.members) {
    const st = statusOf(m);
    const n = nationById(m.nationId);
    const span = el("span", st.cls, n ? n.name : m.name);
    span.append(el("em", null, n ? ` ${m.name}${m.id === state.you ? " · 나" : ""}` : m.id === state.you ? " (나)" : ""));
    span.title = st.label;
    roster.append(span);
  }
  for (const n of nations().filter((x) => x.ai && x.alive)) roster.append(el("span", "ai", `${n.name} · AI`));

  // 방장 도구
  $("host-line").hidden = !host;
  $("advance-btn").disabled = gen;
  $("regen-btn").disabled = gen || !hasTurn;
  $("undo-btn").disabled = gen || !hasTurn;
  $("stop-btn").hidden = !gen;
  $("advance-btn").hidden = gen;
  $("advance-btn").textContent = s.mode === "host" ? "다음 턴으로" : "기다리지 않고 진행";

  // 내 입력
  const asBox = $("as-nation");
  asBox.replaceChildren(...(hasNation ? [swatch(mine.color), mine.name] : []));
  const draft = state.yourDraft;
  const input = $("action-input");
  if (draft !== prevDraft) {
    if (draft === null && prevDraft !== null && !input.value.startsWith("/")) input.value = "";
    else if (draft && document.activeElement !== input) input.value = draft;
    prevDraft = draft;
  }
  const locked = gen || !hasNation;
  input.disabled = gen;
  input.placeholder = hasNation ? (kindOf() === "say" ? "백성이나 다른 나라에게 할 말을 적어요. 따옴표는 알아서 붙어요." : "이번 턴 우리 나라는 무엇을 할까요?") : "먼저 지도에서 빈 땅을 골라 나라를 세워 주세요.";
  $("action-form").classList.toggle("locked", locked);
  $("submit-btn").disabled = locked;
  $("pass-btn").disabled = locked;
  $("submit-btn").textContent = draft ? "고쳐 내기" : "내기";
  $("unsubmit-btn").hidden = draft === null || gen;

  if (gen) setStatus(liveText());
  else if (!hasNation) setStatus("지도에서 색이 없는 땅을 눌러 나라를 세우면 시작할 수 있어요.");
  else if (draft !== null) {
    const waiting = s.mode === "all" ? `다른 나라를 기다리는 중 · ${done}/${players.length}` : `방장이 넘기면 이어져요 · ${done}/${players.length}`;
    setStatus(`${draft ? "냈어요" : "이번 턴은 지켜봐요"}. ${waiting}`);
  } else {
    const ai = nations().filter((n) => n.ai && n.alive).length;
    setStatus(s.mode === "all" ? `모두 내면 ${ai ? `AI 국가 ${ai}곳이 움직인 뒤 ` : ""}연대기가 이어져요 · ${done}/${players.length}` : `방장이 넘기면 다음 턴이 와요 · ${done}/${players.length}`);
  }

  $("restore-banner").hidden = !(host && pendingRestore && !hasTurn);
  document.querySelectorAll(".host-only").forEach((n) => (n.hidden = !host));
  renderNationPane();
  renderWorldPane();
  renderPeople();
  renderSnips();
  renderSettings();
  syncDockHeight();
}

function liveText() {
  if (!pending && !state?.generating) return "";
  if (pending?.comp) return `「${pending.comp.name}」이(가) 명령을 정하는 중`;
  return pending?.kind === "regen" ? "진행자가 다시 쓰는 중" : "진행자가 연대기를 쓰는 중";
}
function renderLive() {
  const on = Boolean(state?.generating || pending);
  $("live").classList.toggle("on", on);
  $("live-text").textContent = on ? liveText() : "대기 중";
  if (on) setStatus(liveText() + "…");
}
function setStatus(text) {
  $("status").textContent = text;
}
function syncDockHeight() {
  document.documentElement.style.setProperty("--dock-h", $("dock").offsetHeight + "px");
}
new ResizeObserver(syncDockHeight).observe($("dock"));

// ============================================================ 나라 카드
function statMax() {
  let m = 200;
  for (const n of nations()) for (const v of Object.values(n.stats)) m = Math.max(m, v);
  return Math.ceil(m / 50) * 50;
}

function nationCard(n, { mine }) {
  const max = statMax();
  const head = h(
    "div",
    { class: "eyebrow" },
    mine ? "우리나라" : n.ai ? "AI 국가" : n.player ? `${n.player}의 나라` : "주인 없는 나라",
    !n.alive ? h("span", { class: "dead" }, "· 멸망") : null,
    mine || isHost() ? h("button", { class: "btn quiet sm", type: "button", onclick: () => openNationEdit(n.id) }, "고치기") : null,
  );
  const facts = h(
    "div",
    { class: "facts" },
    [["통치자", n.ruler], ["종족", n.race], ["체제", n.government], ["수도", n.capital]].map(([k, v]) => h("div", {}, h("small", {}, k), h("b", { title: v || "" }, v || "—"))),
  );
  const stats = h(
    "div",
    { class: "stats" },
    Object.entries(STAT_KO).map(([k, label]) =>
      h("div", { class: "stat" }, h("div", { class: "top" }, h("small", {}, label), h("b", {}, n.stats[k])), h("div", { class: "bar" }, h("i", { style: `width:${Math.min(100, (n.stats[k] / max) * 100)}%` }))),
    ),
  );
  const incomeCls = n.income > 0 ? "up" : n.income < 0 ? "down" : "";
  const nums = h(
    "div",
    { class: "nums" },
    h("div", {}, h("small", {}, "인구"), h("b", {}, fmt(n.population)), h("em", { class: "up" }, `연 +${n.growth}%`)),
    h("div", {}, h("small", {}, "영토"), h("b", {}, n.territories.length)),
    h("div", {}, h("small", {}, "국고"), h("b", {}, fmt(n.treasury)), h("em", { class: incomeCls }, `${signed(n.income)}/턴`)),
    h("div", {}, h("small", {}, "영향력"), h("b", {}, fmt(n.influence))),
    h("div", {}, h("small", {}, "전력"), h("b", {}, fmt(n.military))),
    h("div", {}, h("small", {}, "성향"), h("b", {}, FOCUS_DESC[n.focus] || "균형")),
  );
  const holdings = h(
    "div",
    { class: "holdings" },
    n.territories.length
      ? n.territories.map((tid) => h("button", { type: "button", class: tid === n.capitalTerritory ? "cap" : "", title: tid, onclick: () => { map?.focusOn([tid]); map?.select(tid); onTerrSelect(tid); if (window.innerWidth <= 960) closeSide(); } }, terrName(tid)))
      : el("span", "hint", "영토 없음"),
  );
  const rels = nations()
    .filter((x) => x.id !== n.id && x.alive)
    .map((x) => [x, relationOf(n.id, x.id)])
    .filter(([, r]) => r !== "neutral");
  const relBox = h(
    "div",
    { class: "rels" },
    rels.length ? rels.map(([x, r]) => h("div", {}, swatch(x.color), x.name, h("span", { class: `st ${r}` }, REL_KO[r]))) : el("span", "hint", "특별한 외교 관계가 없어요."),
  );
  return h(
    "div",
    { class: "ncard" },
    head,
    h("h2", {}, swatch(n.color), n.name),
    facts,
    stats,
    nums,
    h("h3", {}, `보유 영토 ${n.territories.length}`),
    holdings,
    h("h3", {}, "외교"),
    relBox,
    n.ai && n.persona ? [h("h3", {}, "성향"), h("p", { class: "persona-text" }, n.persona)] : null,
  );
}

function renderNationPane() {
  const pane = $("pane-nation");
  const n = myNation();
  if (n) {
    pane.replaceChildren(nationCard(n, { mine: true }));
    return;
  }
  const orphans = nations().filter((x) => !x.ai && x.alive && !x.player);
  pane.replaceChildren(
    h(
      "div",
      { class: "empty-nation" },
      h("h2", {}, "아직 다스리는 나라가 없어요"),
      h("p", {}, "지도에서 색이 칠해지지 않은 빈 땅을 누르면 그곳에 나라를 세울 수 있어요. 큰 땅은 넓지만 지키기 어렵고, 작은 땅은 단단하게 시작할 수 있어요."),
      h("button", { class: "btn primary", type: "button", onclick: () => { toggleMap(false); closeSide(); map?.fit(); } }, "지도에서 땅 고르기"),
      orphans.length ? [h("h3", {}, "주인 없는 나라 맡기"), ...orphans.map((x) => h("button", { class: "btn sm", type: "button", onclick: () => sendMsg({ t: "claim", id: x.id }) }, swatch(x.color), x.name))] : null,
    ),
  );
}

function renderWorldPane() {
  const pane = $("pane-world");
  if (worldView && nationById(worldView)) {
    const n = nationById(worldView);
    pane.replaceChildren(
      h("button", { class: "link back", type: "button", onclick: () => { worldView = null; renderWorldPane(); } }, "← 세계 순위"),
      nationCard(n, { mine: n.id === state.yourNation }),
      h("button", { class: "btn sm", type: "button", onclick: () => { if (n.territories.length) map?.focusOn(n.territories); if (window.innerWidth <= 960) closeSide(); } }, "지도에서 보기"),
    );
    return;
  }
  const list = [...nations()].sort((a, b) => b.alive - a.alive || b.territories.length - a.territories.length || b.population - a.population);
  const rows = list.map((n) =>
    h(
      "tr",
      { class: n.alive ? "" : "dead", onclick: () => { worldView = n.id; renderWorldPane(); } },
      h("td", {}, h("div", { class: "nm" }, swatch(n.color), n.name, h("small", {}, n.ai ? "AI" : n.player || ""))),
      h("td", {}, n.territories.length),
      h("td", {}, fmt(n.population)),
      h("td", {}, fmt(n.treasury)),
      h("td", {}, fmt(n.military)),
    ),
  );
  const wars = state.world.relations.filter(([, , r]) => r === "war");
  pane.replaceChildren(
    ...[
    h("h3", {}, `${state.date} · 나라 ${list.filter((n) => n.alive).length}곳`),
    list.length
      ? h("table", { class: "ranks" }, h("thead", {}, h("tr", {}, h("th", {}, "나라"), h("th", {}, "영토"), h("th", {}, "인구"), h("th", {}, "국고"), h("th", {}, "전력"))), h("tbody", {}, rows))
      : el("p", "hint", "아직 세워진 나라가 없어요."),
    ...(wars.length ? [h("h3", {}, "전쟁 중"), h("div", { class: "rels" }, wars.map(([a, b]) => h("div", {}, swatch(nationById(a)?.color), nationById(a)?.name, " ↔ ", swatch(nationById(b)?.color), nationById(b)?.name, h("span", { class: "st war" }, "전쟁"))))] : []),
    ].filter(Boolean),
  );
}

function renderPeople() {
  const list = $("people");
  list.replaceChildren();
  const host = isHost();
  for (const m of state.members) {
    const st = statusOf(m);
    const n = nationById(m.nationId);
    const li = h(
      "li",
      { class: "person" + (m.connected ? "" : " off") },
      h("span", { class: "initial", "--c": n?.color || "var(--muted)" }, [...m.name][0]),
      h(
        "div",
        { class: "body" },
        h("div", { class: "top" }, h("span", { class: "name" }, m.name), m.id === state.hostId ? h("span", { class: "tag" }, "방장") : null, m.id === state.you ? h("span", { class: "tag" }, "나") : null, h("span", { class: "state " + st.cls }, st.label)),
        h("div", { class: "persona" }, n ? `「${n.name}」 통치` : "아직 나라 없음"),
        host && m.id !== state.you
          ? h(
              "div",
              { class: "tools" },
              h("button", { class: "link", type: "button", disabled: !m.connected, onclick: () => confirm(`${m.name}님에게 방장을 넘길까요?`) && sendMsg({ t: "transfer", id: m.id }) }, "방장 넘기기"),
              h("button", { class: "link danger", type: "button", onclick: () => confirm(`${m.name}님을 내보낼까요? 이 방에 다시 들어올 수 없어요.`) && sendMsg({ t: "kick", id: m.id }) }, "내보내기"),
            )
          : null,
      ),
    );
    list.append(li);
  }
  for (let i = state.members.length; i < state.settings.maxPlayers; i++) list.append(el("li", "slot", "빈자리 · 방 코드로 초대할 수 있어요"));
}

$("copy-invite").onclick = async () => {
  const text = `파티챗에서 같이 나라 세워요!\n주소: ${location.origin}${location.pathname}\n방 코드: ${joinInfo?.room}\n"친구 방에 들어가기"를 고르고 방 코드를 넣으면 돼요.`;
  try {
    await navigator.clipboard.writeText(text);
    toast("초대 문구를 복사했어요.");
  } catch {
    prompt("아래 문구를 복사해서 보내 주세요.", text);
  }
};

// ============================================================ 연대기
const feed = $("feed");
const nearBottom = () => feed.scrollHeight - feed.scrollTop - feed.clientHeight < 160;
function scrollToBottom() {
  feed.scrollTop = feed.scrollHeight;
  $("jump-btn").hidden = true;
}
feed.addEventListener("scroll", () => nearBottom() && ($("jump-btn").hidden = true));
$("jump-btn").onclick = scrollToBottom;

function actsBlock(inputs, liveComp) {
  const wrap = el("div", "acts");
  const add = (i, live) => {
    const n = nationById(i.nation);
    const color = n?.color || "var(--muted)";
    const who = h(
      "div",
      { class: "who" },
      swatch(color),
      i.nationName || n?.name || i.name,
      h("span", { class: "ruler" }, i.ai ? "AI" : i.name),
      !i.ai && i.nation === state?.yourNation ? h("span", { class: "me" }, "· 나") : null,
    );
    const said = el("div", "said" + (live ? " caret" : ""), live ? i.text : i.text || "이번 턴은 지켜봤다");
    if (live) said.id = "live-comp";
    wrap.append(h("div", { class: "act" + (i.text || live ? "" : " passed") + (live ? " streaming" : ""), "--c": color }, who, said));
  };
  inputs.forEach((i) => add(i, false));
  if (liveComp) add({ name: liveComp.name, nation: liveComp.id, nationName: liveComp.name, text: liveComp.text, ai: true }, true);
  return wrap;
}

function ledger(changes) {
  if (!changes?.length) return null;
  const KIND = { nation: "국력", territory: "영토", relation: "외교", event: "사건" };
  return h(
    "div",
    { class: "ledger" },
    changes.map((c) => {
      const n = c.nation ? nationById(c.nation) : null;
      let v;
      if (c.kind === "nation") v = h("div", { class: "v" }, n ? h("b", {}, `「${n.name}」 `) : null, c.text, c.reason ? h("small", {}, c.reason) : null);
      else if (c.kind === "relation") v = h("div", { class: "v" + (c.status === "war" ? " war" : "") }, c.text);
      else v = h("div", { class: "v" }, c.text);
      return h("div", {}, h("span", { class: "k" }, KIND[c.kind] || ""), v);
    }),
  );
}

function sceneBlock({ text, model, n, live, isLast, changes }) {
  const art = el("article", "scene");
  if (!live && editingN === n) {
    const ta = el("textarea", "story-edit");
    ta.value = text;
    const cancel = h("button", { class: "btn sm", onclick: () => { editingN = null; renderFeed(); } }, "취소");
    const save = h("button", { class: "btn sm primary", onclick: () => { sendMsg({ t: "editStory", n, text: ta.value }); editingN = null; } }, "저장");
    art.append(ta, h("div", { class: "edit-actions" }, cancel, save));
    return art;
  }
  if (live && !text) {
    art.append(el("p", "writing", pending?.comp ? "AI 국가들이 명령을 정하는 중" : "진행자가 연대기를 쓰는 중"));
    return art;
  }
  const story = el("div", "story" + (live ? " caret" : ""));
  if (live) story.id = "live-story";
  story.append(storyNodes(text));
  art.append(story);
  if (!live) {
    const l = ledger(changes);
    if (l) art.append(l);
    const foot = el("div", "scene-foot");
    if (model) foot.append(el("span", null, modelLabel(model)));
    if (isHost() && !pending) {
      foot.append(h("button", { class: "link", onclick: () => { editingN = n; renderFeed(); } }, "글 고치기"));
      if (isLast) foot.append(h("button", { class: "link", onclick: () => confirm("이 턴을 같은 명령으로 다시 쓸까요? 수치 변화도 다시 정해져요.") && sendMsg({ t: "regen" }) }, "다시 쓰기"));
    }
    if (foot.childElementCount) art.append(foot);
  }
  return art;
}

function blankState() {
  const box = el("div", "blank");
  const mine = myNation();
  if (!mine) {
    box.append(el("h2", null, "먼저 나라를 세워 주세요."));
    box.append(el("p", null, "위 지도에서 색이 없는 빈 땅을 누르면 건국 창이 열려요. 나라 이름, 통치자, 체제, 성향을 정하면 그 땅이 첫 영토가 돼요."));
  } else if (isHost()) {
    box.append(el("h2", null, `「${mine.name}」의 역사가 시작돼요.`));
    box.append(el("p", null, "이번 턴에 할 일을 아래에 적어 내세요. 지도에서 땅을 누르면 개척·진군·외교 명령을 바로 넣을 수 있어요. 세계관이나 시대는 설정 탭에서 바꿀 수 있어요."));
  } else {
    box.append(el("h2", null, `「${mine.name}」을(를) 세웠어요.`));
    box.append(el("p", null, "이번 턴 명령을 적어 내세요. 모두 내면 진행자가 첫 연대기를 써요."));
  }
  return box;
}

function renderFeed(forceStick) {
  const inner = $("feed-inner");
  const stick = forceStick || nearBottom() || !inner.childElementCount;
  inner.replaceChildren();
  if (!log.length && !pending) inner.append(blankState());
  const lastTurn = log.filter((e) => e.type === "turn").at(-1);

  for (const e of log) {
    if (e.type === "opening") {
      inner.append(h("section", { class: "prologue" }, el("div", "label", "첫 장면"), sceneBlock({ text: e.text, n: 0 })));
    } else if (e.type === "turn") {
      inner.append(el("div", "turn", `${e.date || ""} · ${e.n}턴`));
      if (e.inputs?.length) inner.append(actsBlock(e.inputs));
      inner.append(sceneBlock({ text: e.story, model: e.model, n: e.n, isLast: e === lastTurn, changes: e.changes }));
    }
  }
  if (pending) {
    inner.append(el("div", "turn", `${pending.date || state?.date || ""} · ${pending.turn || ""}턴`));
    if (pending.inputs.length || pending.comp) inner.append(actsBlock(pending.inputs, pending.comp));
    inner.append(sceneBlock({ text: pending.text, live: true }));
  }
  if (stick) scrollToBottom();
  else if (pending) $("jump-btn").hidden = false;
}

function updateLive(id, text, isStory) {
  let node = $(id);
  if (!node) {
    renderFeed();
    node = $(id);
    if (!node) return;
  }
  const stick = nearBottom();
  if (isStory) node.replaceChildren(storyNodes(text));
  else node.textContent = text;
  if (stick) scrollToBottom();
  else $("jump-btn").hidden = false;
}

// ============================================================ 옆 칸
const app = $("app");
function openSide(tab) {
  if (tab) selectTab(tab);
  app.classList.add("show-side");
  $("menu-dot").hidden = true;
}
const closeSide = () => app.classList.remove("show-side");
$("menu-btn").onclick = () => (app.classList.contains("show-side") ? closeSide() : openSide());
$("side-close").onclick = closeSide;
$("scrim").onclick = closeSide;
document.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => selectTab(b.dataset.tab)));
function selectTab(tab) {
  sideTab = tab;
  document.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
  document.querySelectorAll("[data-pane]").forEach((p) => p.classList.toggle("on", p.dataset.pane === tab));
  if (tab === "chat") {
    $("chat-dot").hidden = true;
    const list = $("ooc-list");
    list.scrollTop = list.scrollHeight;
  }
  if (tab === "settings") {
    settingsDirty = false;
    renderSettings();
  }
}
const sideVisible = () => window.innerWidth > 960 || app.classList.contains("show-side");

// ============================================================ 설정
const sf = (n) => $("settings-form").elements.namedItem(n);
const FOCUS_LIST = () => Object.entries(state?.options.focus || {});

function buildOptions() {
  if (builtOptions || !state) return;
  builtOptions = true;
  const models = $("model-list");
  models.replaceChildren(
    ...Object.entries(state.options.models).map(([value, label]) => {
      const [name, desc] = label.split(" · ");
      return h("label", {}, h("input", { type: "radio", name: "model", value }), h("span", {}, h("b", {}, name), h("small", {}, desc || "")));
    }),
  );
  const choice = (id, name, opts) =>
    $(id).replaceChildren(...Object.entries(opts).map(([value, label]) => h("label", { title: label }, h("input", { type: "radio", name, value }), h("span", {}, firstPart(label)))));
  choice("choice-length", "length", state.options.lengths);
  choice("choice-effort", "effort", state.options.efforts);
  choice("choice-era", "era", state.options.eras);
  choice("choice-unit", "unit", state.options.units);
  sf("maxPlayers").replaceChildren(...Array.from({ length: state.options.maxPlayers }, (_, i) => h("option", { value: i + 1 }, `${i + 1}명`)));
}

function terrOptions(selected) {
  const sorted = [...(worldData?.territories || [])].sort((a, b) => a.name.localeCompare(b.name, "ko"));
  return [h("option", { value: "" }, "빈 땅 중 무작위"), ...sorted.map((t) => h("option", { value: t.id, selected: t.id === selected }, `${t.name} (${t.id})`))];
}

function aiRow(a, disabled) {
  const row = h("div", { class: "comp", "data-id": a.id || "" });
  const name = h("input", { type: "text", class: "a-name", value: a.name || "", maxlength: 24, placeholder: "나라 이름", disabled });
  const del = h("button", { type: "button", class: "link danger", disabled, onclick: () => { row.remove(); settingsDirty = true; syncAiAdd(); } }, "빼기");
  const ruler = h("input", { type: "text", class: "a-ruler", value: a.ruler || "", maxlength: 30, placeholder: "통치자", disabled });
  const race = h("input", { type: "text", class: "a-race", value: a.race || "", maxlength: 30, placeholder: "종족", list: "races", disabled });
  const gov = h("input", { type: "text", class: "a-gov", value: a.government || "", maxlength: 30, placeholder: "체제", list: "governments", disabled });
  const focus = h("select", { class: "a-focus", disabled }, FOCUS_LIST().map(([k, l]) => h("option", { value: k, selected: k === a.focus }, `${l} 성향`)));
  const persona = h("textarea", { class: "a-persona", maxlength: 600, rows: 2, placeholder: "성격, 외교 태도, 목표", disabled });
  persona.value = a.persona || "";
  const start = h("select", { class: "a-start", disabled }, terrOptions(a.start));
  row.append(
    h("div", { class: "row" }, name, del),
    h("div", { class: "row3" }, ruler, race, gov),
    h("div", { class: "row2" }, focus, h("div", { class: "ai-start" }, start)),
    persona,
  );
  return row;
}
function syncAiAdd() {
  $("ai-add").hidden = !isHost() || $("ai-list").childElementCount >= (state?.options.maxAi || 6);
}
const AI_SUGGEST = [
  { name: "북방 칸국", ruler: "테무르 칸", race: "인간", government: "부족 연맹", focus: "military", persona: "초원의 기마 민족. 확장 욕심이 크고 약한 이웃을 먼저 노린다." },
  { name: "벨라 해양 공화국", ruler: "총독 마르코 벨라", race: "인간", government: "상인 공화정", focus: "commerce", persona: "바다 무역으로 부를 쌓은 상업국. 전쟁보다 거래와 동맹을 좋아한다." },
  { name: "성도 아르텐", ruler: "대사제 세레나", race: "인간", government: "신정", focus: "scholar", persona: "신앙과 학문을 함께 중시한다. 신중하지만 침략자에게는 단호하다." },
  { name: "철의 연방", ruler: "원수 그라츠", race: "드워프", government: "군사 정권", focus: "military", persona: "광산과 제철로 일어선 연방. 군비 증강에 집착한다." },
  { name: "남해 왕국", ruler: "여왕 아밀라", race: "인간", government: "왕정", focus: "diplomacy", persona: "혼인 동맹과 중재로 세력을 넓히는 섬나라." },
  { name: "숲의 원로회", ruler: "장로 엘딘", race: "엘프", government: "원로회", focus: "internal", persona: "느리지만 한번 정한 일은 끝까지 하는 숲의 종족." },
];
$("ai-add").onclick = () => {
  const used = new Set([...document.querySelectorAll(".a-name")].map((i) => i.value));
  const next = AI_SUGGEST.find((a) => !used.has(a.name)) || { name: `새 나라 ${$("ai-list").childElementCount + 1}`, focus: "balanced" };
  $("ai-list").append(aiRow(next, false));
  settingsDirty = true;
  syncAiAdd();
};
const readAiNations = () =>
  [...document.querySelectorAll("#ai-list .comp")].map((row) => {
    const prev = state.settings.aiNations.find((a) => a.id === row.dataset.id);
    return {
      id: row.dataset.id || undefined,
      name: row.querySelector(".a-name").value,
      ruler: row.querySelector(".a-ruler").value,
      race: row.querySelector(".a-race").value,
      government: row.querySelector(".a-gov").value,
      focus: row.querySelector(".a-focus").value,
      persona: row.querySelector(".a-persona").value,
      start: row.querySelector(".a-start").value,
      color: prev?.color || "",
    };
  });

function renderSettings() {
  if (!state) return;
  buildOptions();
  const host = isHost();
  $("settings-readonly").hidden = host;
  $("save-bar").hidden = !host;
  for (const field of $("settings-form").elements) if (field.name) field.disabled = !host;
  if (settingsDirty && host) return;
  const s = state.settings;
  for (const key of ["title", "systemPrompt", "opening", "memo", "model", "length", "effort", "mode", "era", "unit"]) {
    const f = sf(key);
    if (f) f.value = s[key];
  }
  sf("startYear").value = String(s.startYear);
  sf("maxPlayers").value = String(s.maxPlayers);
  const ht = sf("historyTurns");
  if (![...ht.options].some((o) => o.value === String(s.historyTurns))) ht.append(h("option", { value: s.historyTurns }, `최근 ${s.historyTurns}턴`));
  ht.value = String(s.historyTurns);
  $("ai-list").replaceChildren(...s.aiNations.map((a) => aiRow(a, !host)));
  syncAiAdd();
}
$("settings-form").addEventListener("input", () => (settingsDirty = true));
$("settings-form").addEventListener("change", () => (settingsDirty = true));
$("settings-form").addEventListener("submit", (e) => {
  e.preventDefault();
  sendMsg({
    t: "settings",
    settings: {
      title: sf("title").value,
      systemPrompt: sf("systemPrompt").value,
      opening: sf("opening").value,
      memo: sf("memo").value,
      era: sf("era").value,
      unit: sf("unit").value,
      startYear: Number(String(sf("startYear").value).replace(/[^\d-]/g, "")),
      model: sf("model").value,
      length: sf("length").value,
      effort: sf("effort").value,
      mode: sf("mode").value,
      maxPlayers: Number(sf("maxPlayers").value),
      historyTurns: Number(sf("historyTurns").value),
      aiNations: readAiNations(),
    },
  });
  settingsDirty = false;
  toast("저장했어요.");
});

// ============================================================ 모달
document.querySelectorAll("dialog [data-close]").forEach((b) => (b.onclick = () => b.closest("dialog").close()));
$("profile-btn").onclick = () => {
  const m = me();
  if (!m) return;
  $("p-name").value = m.name;
  $("profile-modal").showModal();
};
$("profile-form").addEventListener("submit", (e) => {
  const name = $("p-name").value.trim();
  if (!name) {
    e.preventDefault();
    return toast("닉네임을 적어 주세요.", true);
  }
  sendMsg({ t: "profile", name });
  if (joinInfo) joinInfo.name = name;
  store.set("pc-name", name);
});

// ============================================================ 잡담
function addOoc(entry, silent) {
  const list = $("ooc-list");
  list.querySelector(".ooc-empty")?.remove();
  const stick = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  let row;
  if (entry.system) row = el("div", "c-sys" + (entry.kind === "error" ? " error" : ""), entry.text);
  else {
    const n = state && nationById(state.members.find((m) => m.name === entry.name)?.nationId);
    row = h("div", { class: "c-msg" }, h("span", { class: "nick", "--c": n?.color || "var(--accent)" }, entry.name), entry.text, el("time", null, new Date(entry.at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })));
  }
  list.append(row);
  while (list.childElementCount > 300) list.firstChild.remove();
  if (stick || silent) list.scrollTop = list.scrollHeight;
  if (!silent && !entry.system && !(sideTab === "chat" && sideVisible())) {
    $("chat-dot").hidden = false;
    if (window.innerWidth <= 960) $("menu-dot").hidden = false;
  }
}
function sendOoc(text) {
  text = text.trim();
  if (text) sendMsg({ t: "ooc", text });
}
$("ooc-form").addEventListener("submit", (e) => {
  e.preventDefault();
  sendOoc($("ooc-input").value);
  $("ooc-input").value = "";
});

// ============================================================ 내 단축어
const DEFAULT_SNIPS = [
  { key: "징병", text: "국경 마을에서 징병을 실시해 병력을 늘린다." },
  { key: "증세", text: "상인과 귀족에게 세금을 올려 국고를 채운다." },
  { key: "연구", text: "학자들을 모아 학당을 세우고 새 기술 연구에 투자한다." },
  { key: "개간", text: "황무지를 개간하고 수로를 놓아 식량 생산을 늘린다." },
  { key: "첩보", text: "이웃 나라에 첩자를 보내 군사와 정세를 살핀다." },
];
let snips;
try { snips = JSON.parse(store.get("pc-snips2") || "null"); } catch { snips = null; }
if (!Array.isArray(snips)) snips = DEFAULT_SNIPS;

function renderSnips() {
  const box = $("snips");
  box.replaceChildren(
    h("button", { type: "button", class: "snip solid", title: "d20을 굴려 결과를 명령 끝에 붙여요", onclick: () => sendMsg({ t: "roll", expr: "d20" }) }, "주사위 d20"),
    ...snips.map((s) => h("button", { type: "button", class: "snip", title: s.text, onclick: () => insertAtCaret(s.text) }, ";" + s.key)),
    h("button", { type: "button", class: "snip", onclick: openSnipModal }, "단축어 편집"),
  );
}
function snipRow(s = { key: "", text: "" }) {
  const row = el("div", "snip-row");
  const k = h("input", { type: "text", value: s.key, maxlength: 12, placeholder: "이름" });
  const t = h("input", { type: "text", value: s.text, maxlength: 300, placeholder: "바뀔 문장" });
  row.append(k, t, h("button", { type: "button", class: "link danger", onclick: () => row.remove() }, "삭제"));
  return row;
}
function openSnipModal() {
  $("snip-rows").replaceChildren(...snips.map((s) => snipRow(s)));
  $("snip-modal").showModal();
}
$("snip-add").onclick = () => $("snip-rows").append(snipRow());
$("snip-form").addEventListener("submit", () => {
  snips = [...$("snip-rows").children]
    .map((r) => {
      const [k, t] = r.querySelectorAll("input");
      return { key: k.value.trim().replace(/^;/, "").replace(/\s+/g, ""), text: t.value.trim() };
    })
    .filter((s) => s.key && s.text);
  store.set("pc-snips2", JSON.stringify(snips));
  renderSnips();
  toast("단축어를 저장했어요.");
});
function expandSnips(text) {
  return text.replace(/(^|\s);([^\s;]{1,12})(?=\s|$)/g, (all, pre, key) => {
    const s = snips.find((x) => x.key === key);
    return s ? pre + s.text : all;
  });
}

// ============================================================ 명령어
const COMMANDS = [
  { name: "주사위", alias: ["roll", "굴림"], arg: "d20", desc: "주사위를 굴려 결과를 명령에 붙여요", run: (a) => sendMsg({ t: "roll", expr: a || "d20" }) },
  { name: "지켜보기", alias: ["스킵", "skip"], desc: "이번 턴은 명령 없이 넘겨요", run: () => sendMsg({ t: "pass" }) },
  { name: "연설", alias: ["say", "대사"], arg: "할 말", need: true, desc: "따옴표를 붙여 연설로 내요", run: (a) => submitAction(a, "say") },
  { name: "잡담", alias: ["ooc"], arg: "내용", need: true, desc: "진행자 몰래 잡담방에 보내요", run: (a) => sendOoc(a) },
  { name: "지도", alias: ["map"], desc: "지도를 접거나 펴요", run: () => toggleMap() },
  { name: "나라", alias: ["nation", "국가"], desc: "우리나라 정보를 열어요", run: () => openSide("nation") },
  { name: "세계", alias: ["world", "순위"], desc: "세계 순위를 열어요", run: () => openSide("world") },
  { name: "진행", alias: ["go"], host: true, desc: "지금 낸 명령만으로 턴을 진행해요", run: () => sendMsg({ t: "advance" }) },
  { name: "다시", alias: ["re", "재생성"], host: true, desc: "마지막 턴을 다시 써요", run: () => sendMsg({ t: "regen" }) },
  { name: "되돌리기", alias: ["undo"], host: true, desc: "마지막 턴과 그 변화를 지워요", run: () => confirm("마지막 턴을 지우고 세계를 그 전으로 돌릴까요?") && sendMsg({ t: "undo" }) },
  { name: "멈춤", alias: ["stop"], host: true, desc: "쓰고 있는 턴을 멈춰요", run: () => sendMsg({ t: "stop" }) },
  { name: "메모", alias: ["memo"], host: true, arg: "기억할 내용", need: true, desc: "기억 메모에 한 줄 더해요", run: (a) => sendMsg({ t: "memoAdd", text: a }) },
  { name: "단축어", alias: ["snip"], desc: "내 단축어를 고쳐요", run: () => openSnipModal() },
  { name: "테마", alias: ["theme"], desc: "밤과 낮을 바꿔요", run: () => toggleTheme() },
  { name: "도움", alias: ["help", "?"], desc: "단축키와 명령어를 봐요", run: () => openHelp() },
];
const DICE_RE = /^\d{0,2}d\d{1,4}([+-]\d{1,4})?$/i;
const findCommand = (name) => {
  const n = name.toLowerCase();
  return COMMANDS.find((c) => c.name === n || c.alias.includes(n));
};
function runCommandLine(line) {
  const input = $("action-input");
  if (line.startsWith("//")) {
    sendOoc(line.slice(2));
    input.value = "";
    return;
  }
  const m = /^\/(\S+)\s*([\s\S]*)$/.exec(line);
  if (!m) return;
  const [, name, rawArg] = m;
  const arg = rawArg.trim();
  if (DICE_RE.test(name)) {
    input.value = "";
    sendMsg({ t: "roll", expr: name });
    return;
  }
  const cmd = findCommand(name);
  if (!cmd) return toast("모르는 명령어예요. /도움 을 쳐 보세요.", true);
  if (cmd.host && !isHost()) return toast("방장만 쓸 수 있는 명령어예요.", true);
  if (cmd.need && !arg) {
    input.value = `/${cmd.name} `;
    return;
  }
  input.value = "";
  hidePalette();
  cmd.run(arg);
}

let paletteItems = [];
let paletteSel = 0;
function updatePalette() {
  const v = $("action-input").value;
  if (!v.startsWith("/") || v.startsWith("//") || /\s/.test(v)) return hidePalette();
  const q = v.slice(1).toLowerCase();
  paletteItems = COMMANDS.filter((c) => (!c.host || isHost()) && (c.name.startsWith(q) || c.alias.some((a) => a.startsWith(q))));
  if (DICE_RE.test(q)) paletteItems.unshift({ name: q, desc: `${q} 굴리기`, dice: true });
  if (!paletteItems.length) return hidePalette();
  paletteSel = Math.min(paletteSel, paletteItems.length - 1);
  const pal = $("palette");
  pal.replaceChildren(
    ...paletteItems.map((c, i) => {
      const b = h("button", { type: "button", role: "option", class: i === paletteSel ? "on" : "" }, h("b", {}, "/" + c.name + (c.arg ? " " : "")), h("span", {}, c.desc), h("em", {}, c.host ? "방장" : c.arg || ""));
      b.onmousedown = (e) => {
        e.preventDefault();
        choosePalette(i);
      };
      return b;
    }),
  );
  pal.hidden = false;
}
function hidePalette() {
  $("palette").hidden = true;
  paletteItems = [];
  paletteSel = 0;
}
function choosePalette(i, viaTab = false) {
  const c = paletteItems[i];
  if (!c) return;
  if (c.dice) return runCommandLine("/" + c.name);
  if (c.need || (c.arg && viaTab)) {
    $("action-input").value = `/${c.name} `;
    hidePalette();
    $("action-input").focus();
    return;
  }
  runCommandLine("/" + c.name);
}

// ============================================================ 명령 입력
const actionInput = $("action-input");
const kindOf = () => $("action-form").elements.namedItem("kind").value;
function setKind(k) {
  $("action-form").elements.namedItem("kind").value = k;
  if (myNation()?.alive) actionInput.placeholder = k === "say" ? "백성이나 다른 나라에게 할 말을 적어요. 따옴표는 알아서 붙어요." : "이번 턴 우리 나라는 무엇을 할까요?";
}
$("action-form").addEventListener("change", (e) => {
  if (e.target.name === "kind") {
    setKind(kindOf());
    actionInput.focus();
  }
});
function insertAtCaret(text) {
  const i = actionInput;
  const start = i.selectionStart ?? i.value.length;
  const end = i.selectionEnd ?? i.value.length;
  const before = i.value.slice(0, start);
  const sep = before && !/\s$/.test(before) ? " " : "";
  i.value = before + sep + text + i.value.slice(end);
  const pos = (before + sep + text).length;
  i.focus();
  i.setSelectionRange(pos, pos);
}
function attachToInput(text) {
  const i = actionInput;
  i.value = i.value.trim() ? `${i.value.trim()} ${text}` : `${text} `;
  i.focus();
  i.setSelectionRange(i.value.length, i.value.length);
}
actionInput.addEventListener("input", (e) => {
  if (e.data === " " || e.inputType === "insertLineBreak") {
    const pos = actionInput.selectionStart;
    const before = actionInput.value.slice(0, pos);
    const expanded = expandSnips(before);
    if (expanded !== before) {
      actionInput.value = expanded + actionInput.value.slice(pos);
      actionInput.setSelectionRange(expanded.length, expanded.length);
    }
  }
  updatePalette();
});
const coarse = window.matchMedia("(pointer: coarse)").matches;
actionInput.addEventListener("keydown", (e) => {
  if (!$("palette").hidden) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      paletteSel = (paletteSel + (e.key === "ArrowDown" ? 1 : -1) + paletteItems.length) % paletteItems.length;
      updatePalette();
      return;
    }
    if ((e.key === "Enter" && !e.isComposing && e.keyCode !== 229) || e.key === "Tab") {
      e.preventDefault();
      choosePalette(paletteSel, e.key === "Tab");
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      hidePalette();
      return;
    }
  }
  if (e.key === "ArrowUp" && !actionInput.value && lastSubmitted) {
    e.preventDefault();
    actionInput.value = lastSubmitted;
    return;
  }
  if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
  if (e.ctrlKey || e.metaKey) return;
  if (coarse || e.shiftKey) return;
  e.preventDefault();
  $("action-form").requestSubmit();
});
actionInput.addEventListener("blur", () => setTimeout(hidePalette, 120));

function submitAction(text, kind = kindOf()) {
  text = expandSnips(text.trim());
  if (!text) return;
  if (!myNation()?.alive) return toast("먼저 지도에서 땅을 골라 나라를 세워 주세요.", true);
  if (kind === "say" && !/^["“「『]/.test(text)) text = `“${text}”`;
  lastSubmitted = text;
  store.set("pc-last", text);
  actionInput.value = text;
  sendMsg({ t: "submit", text });
  actionInput.blur();
}
$("action-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = actionInput.value.trim();
  if (text.startsWith("/")) return runCommandLine(text);
  if (!text) return toast("명령을 적어 주세요. 넘기려면 '이번엔 지켜보기'를 눌러요.");
  submitAction(text);
});
$("pass-btn").onclick = () => sendMsg({ t: "pass" });
$("unsubmit-btn").onclick = () => {
  sendMsg({ t: "unsubmit" });
  actionInput.focus();
};
$("advance-btn").onclick = () => sendMsg({ t: "advance" });
$("regen-btn").onclick = () => confirm("마지막 턴을 같은 명령으로 다시 쓸까요? 수치 변화도 다시 정해져요.") && sendMsg({ t: "regen" });
$("undo-btn").onclick = () => confirm("마지막 턴을 지우고 세계를 그 전으로 돌릴까요?") && sendMsg({ t: "undo" });
$("stop-btn").onclick = () => sendMsg({ t: "stop" });

// ============================================================ 단축키
const KEYS = [
  [[["Enter"]], "내기 (PC)"],
  [[["Shift", "Enter"]], "줄 바꾸기"],
  [[["↑"]], "빈 입력창에서 마지막에 낸 명령 다시 불러오기"],
  [[["Alt", "1"], ["Alt", "2"]], "명령 / 연설 바꾸기"],
  [[["Ctrl", "Enter"]], "기다리지 않고 진행 (방장)"],
  [[["Ctrl", "/"]], "이 도움말"],
  [[["Esc"]], "목록, 메뉴, 영토 카드 닫기"],
];
function openHelp() {
  const table = $("help-table");
  table.replaceChildren();
  const addRow = (a, b) => table.append(h("tr", {}, h("td", {}, a), h("td", {}, b)));
  for (const [combos, d] of KEYS) {
    const frag = document.createDocumentFragment();
    combos.forEach((combo, ci) => {
      if (ci) frag.append(" / ");
      combo.forEach((k, ki) => {
        if (ki) frag.append(" + ");
        frag.append(el("kbd", null, k));
      });
    });
    addRow(frag, d);
  }
  addRow(el("span", null, "지도에서 땅 누르기"), "개척·진군·사절·선전포고 명령을 입력창에 넣어요");
  for (const c of COMMANDS) addRow(el("code", null, `/${c.name}${c.arg ? ` [${c.arg}]` : ""}`), c.desc + (c.host ? " (방장)" : ""));
  addRow(el("code", null, "/2d6, /d100+5"), "원하는 주사위를 바로 굴려요");
  addRow(el("code", null, "//할 말"), "잡담방에 바로 보내요");
  addRow(el("code", null, ";단축어"), "내 단축어 문장으로 바꿔요 (띄어쓰면)");
  $("help-modal").showModal();
}
$("help-btn").onclick = openHelp;
document.addEventListener("keydown", (e) => {
  if (!joined) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key === "/") {
    e.preventDefault();
    openHelp();
  } else if (mod && e.key === "Enter" && isHost() && !state?.generating) {
    e.preventDefault();
    sendMsg({ t: "advance" });
  } else if (e.altKey && (e.code === "Digit1" || e.code === "Digit2")) {
    e.preventDefault();
    setKind(e.code === "Digit1" ? "act" : "say");
    actionInput.focus();
  } else if (e.key === "Escape" && !document.querySelector("dialog[open]")) {
    if (app.classList.contains("show-side")) closeSide();
    else if (!$("terr-card").hidden) {
      map?.select(null);
      onTerrSelect(null);
    }
  }
});

// ============================================================ 기록 · 백업
function download(name, content, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function fileStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}
$("export-json").onclick = () => sendMsg({ t: "export", purpose: "download" });
$("export-txt").onclick = () => {
  const lines = [state?.settings.title || "파티챗", ""];
  for (const e of log) {
    if (e.type === "opening") lines.push("— 첫 장면 —", "", e.text, "");
    else {
      lines.push(`— ${e.date} · ${e.n}턴 —`, "");
      for (const i of e.inputs) lines.push(`「${i.nationName}」(${i.ai ? "AI" : i.name}): ${i.text || "(지켜봄)"}`);
      lines.push("", e.story, "");
      for (const c of e.changes || []) lines.push(`  · ${c.text}`);
      lines.push("");
    }
  }
  const title = (state?.settings.title || "파티챗").replace(/[\\/:*?"<>|]/g, "_");
  download(`${title}-${fileStamp()}.txt`, lines.join("\n"), "text/plain;charset=utf-8");
};
$("import-file").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data.log)) throw new Error("bad");
    if (!confirm("지금 세계를 지우고 이 파일의 세계와 연대기로 바꿀까요?")) return;
    sendMsg({ t: "import", data });
  } catch {
    toast("파티챗에서 저장한 .json 파일이 아니에요.", true);
  }
});
$("reset-btn").onclick = () => confirm("연대기를 모두 지우고 나라들을 건국 당시로 돌릴까요? 설정은 그대로예요.") && sendMsg({ t: "reset" });

const backupKey = () => (roomKey ? `pc-world:${roomKey}` : null);
function readBackup() {
  const k = backupKey();
  if (!k) return null;
  try { return JSON.parse(store.get(k) || "null"); } catch { return null; }
}
function writeBackup(data) {
  const k = backupKey();
  if (k && data) store.set(k, JSON.stringify(data));
}
$("restore-yes").onclick = () => {
  if (pendingRestore) sendMsg({ t: "import", data: pendingRestore });
  pendingRestore = null;
  $("restore-banner").hidden = true;
};
$("restore-no").onclick = () => {
  pendingRestore = null;
  $("restore-banner").hidden = true;
};

// ============================================================ 토스트 · 연결 유지
let toastTimer = null;
function toast(text, bad = false) {
  const t = $("toast");
  t.textContent = text;
  t.className = "toast show" + (bad ? " bad" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = "toast"), 3000);
}
setInterval(() => {
  if (ws && ws.readyState === 1 && joined) ws.send(JSON.stringify({ t: "ping" }));
}, 25000);
