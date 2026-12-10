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
/** 나라 국기 (없거나 그리는 중이면 색 칸) */
function flagOf(n, cls = "") {
  const box = h("span", { class: `flag ${cls}${n?.flagPending ? " pending" : ""}`, "--c": n?.color || "var(--muted)", title: n?.flagPending ? "국기를 그리는 중" : "" });
  const svg = n?.flag && window.buildFlag ? window.buildFlag(n.flag) : null;
  if (svg) box.append(svg);
  return box;
}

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
const REL_KO = { war: "전쟁", alliance: "동맹", nonaggression: "불가침 조약", trade: "교역 협정", peace: "평화 조약", neutral: "중립" };
const TREATY_KO = { alliance: "동맹", nonaggression: "불가침 조약", trade: "교역 협정", peace: "평화 조약" };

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
let letters = [];
let diploView = null; // 외교 탭에서 열어 본 상대 나라
let advice = []; // 재상과 나눈 문답 [{ id, q, a, error, pending }]
const hist = { on: false, idx: 0, playing: false, timer: null };
let chartMetric = 0; // 0 영토, 1 인구, 2 국고, 3 전력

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
    window.__storage = cfg.storage || null;
    renderStorageNote();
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
    case "letters": {
      letters = msg.letters || [];
      renderDiploPane();
      updateDiploDot();
      break;
    }
    case "letter_in":
      toast(msg.treaty ? `「${msg.from}」이(가) ${msg.treaty}을(를) 제안했어요. 외교 탭에서 답할 수 있어요.` : `「${msg.from}」에서 서신이 왔어요.`);
      break;
    case "advice_start":
      advice.push({ id: msg.id, q: msg.question, a: "", pending: true });
      renderAdvice();
      break;
    case "advice_delta": {
      const a = advice.find((x) => x.id === msg.id);
      if (a) {
        a.a += msg.text;
        renderAdvice();
      }
      break;
    }
    case "advice_end": {
      const a = advice.find((x) => x.id === msg.id);
      if (a) {
        a.pending = false;
        if (msg.text) a.a = msg.text;
        a.error = msg.error;
        renderAdvice();
      }
      break;
    }
    case "borders":
      borders = msg.borders || {};
      if (!hist.on) map?.setBorders(borders);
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
  if (hist.on) return renderHistory();
  map.setWorld(state.world.owner, nations(), state.yourNation);
  map.setNear(myFreeFrontier());
  map.setOccupied(state.world.occupied, nations());
  map.setBattles(lastBattles());
  const picking = !myNation()?.alive;
  map.setPickMode(picking);
  $("found-banner").hidden = !picking;
  // 범례: 살아 있는 나라들
  const legend = $("map-legend");
  legend.replaceChildren(...nations().filter((n) => n.alive && n.territories.length).map((n) => h("span", {}, flagOf(n, "tiny"), n.name)));
  if (selectedTerr) renderTerrCard(selectedTerr);
}

/** 가장 최근 턴의 전투 */
function lastBattles() {
  const t = log.filter((e) => e.type === "turn").at(-1);
  return (t?.changes || []).filter((c) => c.kind === "battle" && c.territory);
}

/** 내 나라와 맞닿은 주인 없는 땅 */
function myFreeFrontier() {
  const n = myNation();
  if (!n?.alive || !worldData) return [];
  const mine = new Set(n.territories);
  const out = new Set();
  for (const t of n.territories) for (const x of terrInfo(t)?.nb || []) if (!mine.has(x) && !state.world.owner[x]) out.add(x);
  return [...out];
}
const terrInfo = (tid) => worldData?.territories.find((t) => t.id === tid);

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
    state.world.occupied[id] ? h("div", { class: "occ-note" }, `「${nationById(state.world.occupied[id])?.name}」 점령 중`) : null,
  );
  const feat = state.world.terr[id];
  const featBox =
    feat && (feat.goods.length || feat.buildings.length || feat.dev)
      ? h(
          "div",
          { class: "feat" },
          feat.goods.length ? h("div", {}, h("small", {}, "특산물"), h("div", { class: "tags" }, feat.goods.map((g) => h("span", { class: "good" }, g)))) : null,
          feat.buildings.length ? h("div", {}, h("small", {}, "건물"), h("div", { class: "tags" }, feat.buildings.map((g) => h("span", { class: "bld" }, g)))) : null,
          h("div", { class: "devrow" }, h("small", {}, "개발"), h("span", { class: "pips" }, Array.from({ length: 10 }, (_, i) => h("i", { class: i < feat.dev ? "on" : "" }))), h("b", {}, feat.dev)),
        )
      : null;
  const near = (t.nb || []).map((x) => {
    const o = ownerOf(x);
    return h("button", { type: "button", title: o ? `「${o.name}」` : "주인 없음", onclick: () => { map.select(x); onTerrSelect(x); } }, o ? swatch(o.color) : null, terrName(x));
  });
  const reach = mine?.alive && owner?.id !== mine.id ? (t.nb || []).some((x) => state.world.owner[x] === mine.id) : null;

  const parts = [
    h("div", { class: "head" }, h("b", {}, t.name), h("code", {}, t.id), h("button", { class: "btn quiet sm", type: "button", onclick: () => { map.select(null); onTerrSelect(null); } }, "닫기")),
    meta,
    featBox,
    reach === false ? h("p", { class: "reach" }, "우리 영토와 맞닿지 않은 먼 땅이에요. 원정은 어렵고 비싸요.") : null,
    actions.length ? h("div", { class: "acts-row" }, actions) : null,
    near.length ? h("div", { class: "near-list" }, h("small", {}, "맞닿은 땅"), h("div", { class: "holdings tiny" }, near)) : null,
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
  sendMsg({ t: "nation_found", territory: foundTerr, name: val("name"), capital: val("capital"), ruler: val("ruler"), race: val("race"), government: val("government"), focus: val("focus"), color: val("color"), flag: val("flag") });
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
  $("nation-flag-preview").replaceChildren(flagOf(n, "big"));
  $("nation-flag-desc").value = "";
  $("nation-modal").showModal();
}
$("nation-flag-btn").onclick = () => {
  if (!editingNation) return;
  sendMsg({ t: "flag_make", id: editingNation, description: $("nation-flag-desc").value });
  toast("AI가 국기를 그리는 중이에요. 잠시 뒤 바뀌어요.");
  $("nation-modal").close();
};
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
  renderDiploPane();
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
  const goods = {};
  for (const t of n.territories) for (const g of state.world.terr[t]?.goods || []) goods[g] = (goods[g] || 0) + 1;
  const goodsBox = Object.keys(goods).length
    ? h("div", { class: "tags" }, Object.entries(goods).map(([g, c]) => h("span", { class: "good" }, c > 1 ? `${g} ×${c}` : g)))
    : el("span", "hint", "아직 알려진 특산물이 없어요. 개척하거나 개발하면 생겨요.");
  const myWars = (state.world.wars || []).filter((w) => w.a === n.id || w.b === n.id);
  return h(
    "div",
    { class: "ncard" },
    head,
    h("h2", {}, flagOf(n, "big"), h("span", {}, n.name)),
    facts,
    stats,
    nums,
    h("h3", {}, `보유 영토 ${n.territories.length}`),
    holdings,
    h("h3", {}, "특산물"),
    goodsBox,
    myWars.length ? [h("h3", {}, "전쟁"), ...myWars.map((w) => warRow(w))] : null,
    h("h3", {}, "외교"),
    relBox,
    n.ai && n.persona ? [h("h3", {}, "성향"), h("p", { class: "persona-text" }, n.persona)] : null,
    !mine && n.alive && myNation()?.alive ? h("button", { class: "btn sm", type: "button", onclick: () => openDiplo(n.id) }, "서신 보내기") : null,
  );
}

let nationSlot = null;
let advisorEl = null;
function renderNationPane() {
  const pane = $("pane-nation");
  const n = myNation();
  if (n) {
    if (!nationSlot || !pane.contains(nationSlot)) {
      nationSlot = h("div", {});
      advisorEl = advisorEl || advisorBox();
      pane.replaceChildren(nationSlot, advisorEl);
      renderAdvice();
    }
    nationSlot.replaceChildren(nationCard(n, { mine: true }));
    return;
  }
  nationSlot = null;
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
      h("td", {}, h("div", { class: "nm" }, flagOf(n, "tiny"), n.name, h("small", {}, n.ai ? "AI" : n.player || ""))),
      h("td", {}, n.territories.length),
      h("td", {}, fmt(n.population)),
      h("td", {}, fmt(n.treasury)),
      h("td", {}, fmt(n.military)),
    ),
  );
  const wars = state.world.wars || [];
  pane.replaceChildren(
    ...[
    powerChart(),
    h("h3", {}, `${state.date} · 나라 ${list.filter((n) => n.alive).length}곳`),
    list.length
      ? h("table", { class: "ranks" }, h("thead", {}, h("tr", {}, h("th", {}, "나라"), h("th", {}, "영토"), h("th", {}, "인구"), h("th", {}, "국고"), h("th", {}, "전력"))), h("tbody", {}, rows))
      : el("p", "hint", "아직 세워진 나라가 없어요."),
    ...(wars.length ? [h("h3", {}, "전쟁 중"), ...wars.map((w) => warRow(w))] : []),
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

/** 전쟁 한 줄: 양쪽 국기와 전쟁 점수 막대 (가운데 0, 왼쪽이 선전포고한 나라 우세) */
function warRow(w) {
  const a = nationById(w.a);
  const b = nationById(w.b);
  if (!a || !b) return null;
  const pct = 50 + w.score / 2;
  const occA = Object.entries(state.world.occupied).filter(([t, o]) => o === a.id && state.world.owner[t] === b.id).length;
  const occB = Object.entries(state.world.occupied).filter(([t, o]) => o === b.id && state.world.owner[t] === a.id).length;
  return h(
    "div",
    { class: "war" },
    h("div", { class: "sides" }, h("span", {}, flagOf(a, "tiny"), a.name), h("b", {}, `${w.score > 0 ? "+" : ""}${w.score}`), h("span", { class: "r" }, b.name, flagOf(b, "tiny"))),
    h("div", { class: "wbar" }, h("i", { style: `width:${pct}%`, "--c": a.color }), h("i", { style: `width:${100 - pct}%`, "--c": b.color })),
    h("div", { class: "wmeta" }, w.goal ? `목표: ${w.goal}` : "목표 미정", ` · 점령 ${occA} : ${occB}`),
  );
}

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
  const KIND = { nation: "국력", territory: "영토", relation: "외교", event: "사건", war: "전쟁", battle: "전투", land: "개발" };
  return h(
    "div",
    { class: "ledger" },
    changes.map((c) => {
      const n = c.nation ? nationById(c.nation) : null;
      let v;
      if (c.kind === "nation") v = h("div", { class: "v" }, n ? h("b", {}, `「${n.name}」 `) : null, c.text, c.reason ? h("small", {}, c.reason) : null);
      else if (c.kind === "relation") v = h("div", { class: "v" + (c.status === "war" ? " war" : "") }, c.text);
      else if (c.kind === "battle" || c.kind === "war") v = h("div", { class: "v" }, h("b", {}, c.text), c.reason ? h("small", {}, c.reason) : null);
      else v = h("div", { class: "v" }, c.text);
      return h("div", {}, h("span", { class: "k" }, KIND[c.kind] || ""), v);
    }),
  );
}

/** 이 세계의 신문 1면 */
function newspaper(news, date) {
  if (!news?.headlines?.length) return null;
  const [top, ...rest] = news.headlines;
  return h(
    "section",
    { class: "paper" },
    h("header", {}, h("span", { class: "pdate" }, date || ""), h("b", { class: "pname" }, news.name), h("span", { class: "pdate r" }, "1면")),
    h("article", { class: "lead" }, h("h4", {}, top.title), h("p", {}, top.body)),
    rest.length ? h("div", { class: "cols" }, rest.map((x) => h("article", {}, h("h5", {}, x.title), h("p", {}, x.body)))) : null,
  );
}

function sceneBlock({ text, model, n, live, isLast, changes, news, date }) {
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
    const paper = newspaper(news, date);
    if (paper) art.append(paper);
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
      inner.append(sceneBlock({ text: e.story, model: e.model, n: e.n, isLast: e === lastTurn, changes: e.changes, news: e.news, date: e.date }));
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


// ============================================================ 재상 (나만 보는 조언)
const QUICK_Q = ["이번 턴에 무엇을 하면 좋을까?", "가장 위협적인 나라는?", "어디로 영토를 넓힐까?", "국고를 늘릴 방법은?"];
function askAdvisor(q) {
  q = String(q || "").trim();
  if (!q) return;
  if (!myNation()?.alive) return toast("나라를 세운 뒤에 재상에게 물을 수 있어요.", true);
  if (advice.some((a) => a.pending)) return toast("재상이 앞 질문에 답하는 중이에요.");
  sendMsg({ t: "advise", question: q });
}
function advisorBox() {
  return h(
    "section",
    { class: "advisor" },
    h("div", { class: "adv-head" }, h("h3", {}, "재상에게 묻기"), h("span", { class: "hint" }, "나만 보는 조언")),
    h("div", { class: "advice-list", id: "advice-list" }),
    h("div", { class: "quick" }, QUICK_Q.map((q) => h("button", { type: "button", class: "snip", onclick: () => askAdvisor(q) }, q))),
    h(
      "form",
      { class: "row", onsubmit: (e) => { e.preventDefault(); const i = e.target.querySelector("input"); askAdvisor(i.value); i.value = ""; } },
      h("input", { type: "text", maxlength: 500, placeholder: "재상에게 물을 말" }),
      h("button", { class: "btn", type: "submit" }, "묻기"),
    ),
  );
}
function renderAdvice() {
  const list = $("advice-list");
  if (!list) return;
  list.replaceChildren(
    ...advice.slice(-6).map((a) => {
      const lines = a.a.split("\n");
      const recIdx = lines.findIndex((l) => /^\s*추천 명령\s*[:：]/.test(l));
      const rec = recIdx >= 0 ? lines[recIdx].replace(/^\s*추천 명령\s*[:：]\s*/, "").trim() : "";
      const body = recIdx >= 0 ? lines.filter((_, i) => i !== recIdx).join("\n").trim() : a.a;
      return h(
        "div",
        { class: "advice" },
        h("div", { class: "q" }, a.q),
        h("div", { class: "a" + (a.pending ? " caret" : "") }, body || (a.pending ? "생각하는 중…" : "")),
        a.error ? h("div", { class: "err" }, a.error) : null,
        rec && !a.pending ? h("div", { class: "rec" }, h("span", {}, rec), h("button", { class: "btn sm primary", type: "button", onclick: () => insertOrder(rec) }, "명령에 넣기")) : null,
      );
    }),
  );
  list.scrollTop = list.scrollHeight;
}

// ============================================================ 외교 (서신과 조약)
const seenKey = () => `pc-seen:${roomKey}`;
let seen;
function seenSet() {
  if (!seen) {
    try { seen = new Set(JSON.parse(store.get(seenKey()) || "[]")); } catch { seen = new Set(); }
  }
  return seen;
}
function markSeen(nid) {
  const s = seenSet();
  let changed = false;
  for (const l of letters) if (l.from === nid && l.to === state?.yourNation && !s.has(l.id)) { s.add(l.id); changed = true; }
  if (changed) store.set(seenKey(), JSON.stringify([...s].slice(-500)));
  updateDiploDot();
}
const unreadFrom = (nid) => letters.filter((l) => l.from === nid && l.to === state?.yourNation && !seenSet().has(l.id)).length;
const pendingFrom = (nid) => letters.filter((l) => l.from === nid && l.to === state?.yourNation && l.status === "pending").length;
function updateDiploDot() {
  const any = letters.some((l) => l.to === state?.yourNation && !seenSet().has(l.id));
  $("diplo-dot").hidden = !any;
  if (any && window.innerWidth <= 960 && !app.classList.contains("show-side")) $("menu-dot").hidden = false;
}

function openDiplo(nid) {
  diploView = nid;
  if (window.innerWidth <= 960) openSide("diplo");
  else selectTab("diplo");
  renderDiploPane();
}

let diploEls = null;
function renderDiploPane() {
  if (!state) return;
  const pane = $("pane-diplo");
  if (!diploEls || !pane.contains(diploEls.list)) {
    diploEls = { list: h("div", { class: "dlist" }), thread: h("div", { class: "thread" }), viewFor: null };
    pane.replaceChildren(diploEls.list, diploEls.thread);
  }
  const els = diploEls;
  const mine = myNation();
  if (!mine?.alive) {
    els.list.hidden = false;
    els.thread.hidden = true;
    els.list.replaceChildren(h("p", { class: "hint" }, "나라를 세우면 다른 나라와 서신을 주고받고 조약을 맺을 수 있어요."));
    return;
  }
  if (diploView && nationById(diploView)?.alive && diploView !== mine.id) {
    els.list.hidden = true;
    els.thread.hidden = false;
    renderThread(els);
    if (sideTab === "diplo" && sideVisible()) markSeen(diploView);
  } else {
    diploView = null;
    els.viewFor = null;
    els.list.hidden = false;
    els.thread.hidden = true;
    renderDiploList(els);
  }
}

function renderDiploList(els) {
  const mine = myNation();
  const others = nations().filter((n) => n.alive && n.id !== mine.id);
  els.list.replaceChildren(
    h("h3", {}, "다른 나라"),
    h("p", { class: "hint" }, "서신은 보낸 나라와 받은 나라만 봐요. 조약은 받은 쪽이 수락하면 바로 맺어지고, AI 국가는 다음 턴에 답해요."),
    others.length
      ? h(
          "div",
          { class: "drows" },
          others.map((n) => {
            const rel = relationOf(mine.id, n.id);
            const unread = unreadFrom(n.id);
            const pend = pendingFrom(n.id);
            const last = [...letters].reverse().find((l) => (l.from === n.id && l.to === mine.id) || (l.to === n.id && l.from === mine.id));
            return h(
              "button",
              { class: "drow", type: "button", onclick: () => openDiplo(n.id) },
              flagOf(n, "tiny"),
              h("span", { class: "dname" }, h("b", {}, n.name), h("small", {}, last ? (last.treaty ? `${TREATY_KO[last.treaty]} 제안` : last.text).slice(0, 34) : n.ai ? "AI 국가" : n.player || "")),
              rel !== "neutral" ? h("span", { class: `st ${rel}` }, REL_KO[rel]) : null,
              pend ? h("span", { class: "badge" }, "제안") : unread ? h("span", { class: "badge" }, unread) : null,
            );
          }),
        )
      : h("p", { class: "hint" }, "아직 다른 나라가 없어요."),
  );
}

function renderThread(els) {
  const mine = myNation();
  const n = nationById(diploView);
  if (els.viewFor !== diploView) {
    els.viewFor = diploView;
    const treaty = h("select", { class: "d-treaty" }, h("option", { value: "" }, "서신만 보내기"), Object.entries(TREATY_KO).map(([k, v]) => h("option", { value: k }, `${v} 제안`)));
    const text = h("textarea", { class: "d-text", rows: 3, maxlength: 1000, placeholder: n.ai ? "AI 국가는 다음 턴에 이 서신을 읽고 답해요." : "이 서신은 상대 나라만 읽어요." });
    const sendBtn = h("button", { class: "btn primary sm", type: "submit" }, "보내기");
    els.head = h("div", { class: "thead" });
    els.msgs = h("div", { class: "msgs" });
    els.form = h(
      "form",
      {
        class: "compose",
        onsubmit: (e) => {
          e.preventDefault();
          if (!text.value.trim() && !treaty.value) return toast("서신 내용을 적거나 조약을 골라 주세요.");
          sendMsg({ t: "letter", to: diploView, text: text.value, treaty: treaty.value || null });
          text.value = "";
          treaty.value = "";
        },
      },
      h("div", { class: "row" }, treaty, sendBtn),
      text,
    );
    els.thread.replaceChildren(els.head, els.msgs, els.form);
  }
  const rel = relationOf(mine.id, n.id);
  els.head.replaceChildren(
    h("button", { class: "link back", type: "button", onclick: () => { diploView = null; renderDiploPane(); } }, "← 목록"),
    h("div", { class: "tname" }, flagOf(n, "tiny"), h("b", {}, n.name), h("small", {}, n.ai ? "AI 국가" : n.player || ""), h("span", { class: `st ${rel}` }, REL_KO[rel])),
  );
  const items = letters.filter((l) => (l.from === n.id && l.to === mine.id) || (l.to === n.id && l.from === mine.id)).sort((a, b) => a.at - b.at);
  els.msgs.replaceChildren(
    ...(items.length ? [] : [h("p", { class: "hint" }, `아직 「${n.name}」과(와) 주고받은 서신이 없어요.`)]),
    ...items.map((l) => {
      const out = l.from === mine.id;
      const color = (out ? mine : n).color;
      let treatyBox = null;
      if (l.treaty) {
        const label = TREATY_KO[l.treaty];
        let status;
        if (l.status === "accepted") status = h("span", { class: "ok" }, "맺음");
        else if (l.status === "declined") status = h("span", { class: "no" }, "거절됨");
        else if (!out) status = h("span", { class: "acts" }, h("button", { class: "btn sm primary", type: "button", onclick: () => sendMsg({ t: "letter_reply", id: l.id, accept: true }) }, "수락"), h("button", { class: "btn sm", type: "button", onclick: () => sendMsg({ t: "letter_reply", id: l.id, accept: false }) }, "거절"));
        else status = h("span", { class: "wait" }, n.ai ? "다음 턴에 답해요" : "답을 기다리는 중");
        treatyBox = h("div", { class: "treaty" }, h("b", {}, `${label} 제안`), status);
      }
      return h(
        "div",
        { class: "letter" + (out ? " out" : " in"), "--c": color },
        treatyBox,
        l.text ? h("div", { class: "lt" }, l.text) : null,
        h("time", {}, new Date(l.at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })),
      );
    }),
  );
  els.msgs.scrollTop = els.msgs.scrollHeight;
}

// ============================================================ 연표 (지도 되감기 · 국력 그래프)
function snapshots() {
  const turns = log.filter((e) => e.type === "turn" && e.snap);
  const out = [];
  if (turns[0]?.snap0) out.push({ label: `${turns[0].date} · 시작`, ...turns[0].snap0 });
  for (const t of turns) out.push({ label: `${t.date} · ${t.n}턴 결과`, ...t.snap });
  return out;
}
function openHistory() {
  const snaps = snapshots();
  if (snaps.length < 2) return toast("한 턴 이상 지나면 연표를 볼 수 있어요.");
  hist.on = true;
  hist.idx = snaps.length - 1;
  $("history-bar").hidden = false;
  $("hist-range").max = String(snaps.length - 1);
  $("terr-card").hidden = true;
  map?.select(null);
  map?.setBorders({});
  map?.setNear([]);
  map?.setPickMode(false);
  $("found-banner").hidden = true;
  toggleMap(false);
  renderHistory();
}
function renderHistory() {
  if (!map) return;
  const snaps = snapshots();
  if (!snaps.length) return closeHistory();
  hist.idx = Math.max(0, Math.min(hist.idx, snaps.length - 1));
  const snap = snaps[hist.idx];
  const list = nations()
    .map((n) => {
      const terr = Object.keys(snap.owner).filter((t) => snap.owner[t] === n.id);
      return { ...n, territories: terr, alive: terr.length > 0, capitalTerritory: terr.includes(n.capitalTerritory) ? n.capitalTerritory : terr[0] };
    })
    .filter((n) => n.territories.length);
  map.setWorld(snap.owner, list, state.yourNation);
  map.setOccupied({}, []);
  map.setBattles([]);
  $("hist-range").max = String(snaps.length - 1);
  $("hist-range").value = String(hist.idx);
  $("hist-label").textContent = snap.label;
  $("map-legend").replaceChildren(...list.map((n) => h("span", {}, swatch(n.color), n.name, h("small", {}, ` ${n.territories.length}`))));
}
function stopPlay() {
  hist.playing = false;
  clearInterval(hist.timer);
  $("hist-play-icon").setAttribute("href", "#i-play");
}
function closeHistory() {
  stopPlay();
  hist.on = false;
  $("history-bar").hidden = true;
  map?.setBorders(borders);
  syncMap();
}
$("history-btn").onclick = () => (hist.on ? closeHistory() : openHistory());
$("hist-close").onclick = closeHistory;
$("hist-range").addEventListener("input", (e) => {
  stopPlay();
  hist.idx = Number(e.target.value);
  renderHistory();
});
$("hist-prev").onclick = () => { stopPlay(); hist.idx -= 1; renderHistory(); };
$("hist-next").onclick = () => { stopPlay(); hist.idx += 1; renderHistory(); };
$("hist-play").onclick = () => {
  if (hist.playing) return stopPlay();
  const last = snapshots().length - 1;
  if (hist.idx >= last) hist.idx = 0;
  hist.playing = true;
  $("hist-play-icon").setAttribute("href", "#i-pause");
  renderHistory();
  hist.timer = setInterval(() => {
    if (hist.idx >= snapshots().length - 1) return stopPlay();
    hist.idx += 1;
    renderHistory();
  }, 1100);
};

const METRICS = [
  { label: "영토", unit: "곳" },
  { label: "인구", unit: "명" },
  { label: "국고", unit: "" },
  { label: "전력", unit: "" },
];
function short(n) {
  const a = Math.abs(n);
  const sign = n < 0 ? "−" : "";
  if (a >= 1e8) return sign + (a / 1e8).toFixed(a >= 1e9 ? 0 : 1).replace(/\.0$/, "") + "억";
  if (a >= 1e4) return sign + (a / 1e4).toFixed(a >= 1e5 ? 0 : 1).replace(/\.0$/, "") + "만";
  return sign + fmt(a);
}
function niceMax(v) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/** 나라별 국력 변화 선 그래프 (최대 8개국). 마우스를 올리면 그 턴의 값을 보여 준다 */
function powerChart() {
  const snaps = snapshots();
  const metric = METRICS[chartMetric];
  const seg = h(
    "div",
    { class: "choice chart-seg" },
    METRICS.map((m, i) => h("label", {}, h("input", { type: "radio", name: "chart-metric", value: i, checked: i === chartMetric, onchange: () => { chartMetric = i; renderWorldPane(); } }), h("span", {}, m.label))),
  );
  const wrap = h("section", { class: "chart" }, h("h3", {}, `국력 변화 · ${metric.label}`), seg);
  if (snaps.length < 2) {
    wrap.append(h("p", { class: "hint" }, "한 턴 이상 지나면 나라별 국력 변화가 그래프로 나와요."));
    return wrap;
  }
  const last = snaps.at(-1).stats;
  const series = nations()
    .filter((n) => last[n.id])
    .sort((a, b) => (last[b.id][chartMetric] || 0) - (last[a.id][chartMetric] || 0))
    .slice(0, 8)
    .map((n) => ({ n, vals: snaps.map((s) => (s.stats[n.id] ? s.stats[n.id][chartMetric] : null)) }));
  const all = series.flatMap((s) => s.vals.filter((v) => v != null));
  const lo = Math.min(0, ...all);
  const hi = niceMax(Math.max(...all, 1));
  const direct = series.length <= 4;
  const W = 320, H = 168, L = 40, R = direct ? 62 : 10, T = 8, B = 22;
  const x = (i) => L + (i * (W - L - R)) / (snaps.length - 1);
  const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const NS = "http://www.w3.org/2000/svg";
  const sv = (tag, attrs) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    return e;
  };
  const svg = sv("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart-svg", role: "img", "aria-label": `나라별 ${metric.label} 변화` });
  for (const v of [lo, (lo + hi) / 2, hi]) {
    svg.append(sv("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: v === 0 ? "base" : "grid" }));
    const t = sv("text", { x: L - 6, y: y(v) + 3.5, class: "ax", "text-anchor": "end" });
    t.textContent = short(v);
    svg.append(t);
  }
  const xl = sv("text", { x: L, y: H - 6, class: "ax" });
  xl.textContent = snaps[0].label.split(" · ")[0];
  const xr = sv("text", { x: W - R, y: H - 6, class: "ax", "text-anchor": "end" });
  xr.textContent = snaps.at(-1).label.split(" · ")[0];
  svg.append(xl, xr);
  const ends = [];
  for (const s of series) {
    let d = "";
    s.vals.forEach((v, i) => {
      if (v == null) return;
      d += `${d && s.vals[i - 1] != null ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
    });
    const p = sv("path", { d, class: "ln" });
    p.style.stroke = s.n.color;
    svg.append(p);
    const li = s.vals.length - 1;
    if (s.vals[li] != null) {
      const c = sv("circle", { cx: x(li), cy: y(s.vals[li]), r: 4, class: "end" });
      c.style.fill = s.n.color;
      svg.append(c);
      ends.push({ s, y: y(s.vals[li]) });
    }
  }
  if (direct) {
    // 끝 이름표가 겹치지 않게 위아래로 밀어 낸다
    ends.sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 12) ends[i].y = ends[i - 1].y + 12;
    for (const e of ends) {
      const t = sv("text", { x: W - R + 8, y: e.y + 3.5, class: "dl" });
      t.textContent = e.s.n.name.length > 6 ? e.s.n.name.slice(0, 6) + "…" : e.s.n.name;
      svg.append(t);
    }
  }
  // 마우스를 올리면 세로선과 값
  const cross = sv("line", { y1: T, y2: H - B, class: "cross" });
  cross.style.display = "none";
  svg.append(cross);
  const tip = h("div", { class: "chart-tip", hidden: true });
  const hit = sv("rect", { x: L, y: T, width: W - L - R, height: H - T - B, fill: "transparent" });
  svg.append(hit);
  const show = (clientX) => {
    const r = svg.getBoundingClientRect();
    const px = ((clientX - r.left) / r.width) * W;
    const i = Math.max(0, Math.min(snaps.length - 1, Math.round(((px - L) / (W - L - R)) * (snaps.length - 1))));
    cross.setAttribute("x1", x(i));
    cross.setAttribute("x2", x(i));
    cross.style.display = "";
    const rows = series.filter((s) => s.vals[i] != null).sort((a, b) => b.vals[i] - a.vals[i]);
    tip.replaceChildren(h("b", {}, snaps[i].label), ...rows.map((s) => h("div", {}, swatch(s.n.color), h("span", {}, s.n.name), h("em", {}, `${fmt(s.vals[i])}${metric.unit}`))));
    tip.hidden = false;
    const left = (x(i) / W) * r.width;
    tip.style.left = `${Math.min(Math.max(left - 80, 0), r.width - 170)}px`;
  };
  hit.addEventListener("pointermove", (e) => show(e.clientX));
  hit.addEventListener("pointerdown", (e) => show(e.clientX));
  hit.addEventListener("pointerleave", () => { cross.style.display = "none"; tip.hidden = true; });
  wrap.append(h("div", { class: "chart-box" }, svg, tip));
  if (!direct || series.length > 1) wrap.append(h("div", { class: "chart-legend" }, series.map((s) => h("span", {}, swatch(s.n.color), s.n.name))));
  if (nations().filter((n) => last[n.id]).length > 8) wrap.append(h("p", { class: "hint" }, "상위 8개국만 그렸어요. 전체 수치는 아래 표에 있어요."));
  return wrap;
}

// ============================================================ 지도 그림으로 저장
const svgToImage = (svgText) =>
  new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(new Blob([svgText], { type: "image/svg+xml;charset=utf-8" }));
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
    img.src = url;
  });

async function exportMapImage() {
  const src = $("map");
  if (!map || !src || center.classList.contains("map-hidden")) return toast("지도를 편 뒤에 저장해 주세요.", true);
  toast("지도를 그림으로 만드는 중…");
  const rect = src.getBoundingClientRect();
  const scale = 2;
  const clone = src.cloneNode(true);
  // 화면에 적용된 스타일을 그대로 옮겨 적어야 그림 파일에서도 같은 모습이 된다
  const props = ["fill", "fill-opacity", "stroke", "stroke-width", "stroke-opacity", "stroke-dasharray", "stroke-linejoin", "stroke-linecap", "opacity", "display", "visibility", "font-size", "font-weight", "font-family", "letter-spacing", "paint-order", "text-anchor", "dominant-baseline", "vector-effect"];
  const from = [src, ...src.querySelectorAll("*")];
  const to = [clone, ...clone.querySelectorAll("*")];
  for (let i = 0; i < from.length; i++) {
    const cs = getComputedStyle(from[i]);
    to[i].setAttribute("style", props.map((p) => `${p}:${cs.getPropertyValue(p)}`).join(";"));
  }
  clone.querySelectorAll(".hov, .m-sel > *").forEach((n) => n.remove());
  const hatch = document.getElementById("hatch")?.cloneNode(true);
  if (hatch) {
    hatch.querySelectorAll("*").forEach((n) => n.setAttribute("style", `stroke:${getComputedStyle(document.body).getPropertyValue("--accent")}`));
    clone.querySelector("defs")?.append(hatch);
  }
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", rect.width * scale);
  clone.setAttribute("height", rect.height * scale);
  let mapImg;
  try {
    mapImg = await svgToImage(new XMLSerializer().serializeToString(clone));
  } catch {
    return toast("지도를 그림으로 바꾸지 못했어요.", true);
  }
  const css = getComputedStyle(document.body);
  const color = (v) => css.getPropertyValue(v).trim();
  const list = (hist.on ? [] : nations()).filter((n) => n.alive && n.territories.length);
  const W = rect.width * scale;
  const head = 92;
  const legendRows = Math.ceil(list.length / 4);
  const foot = list.length ? 30 + legendRows * 44 : 20;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = head + rect.height * scale + foot;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = color("--bg");
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = color("--text");
  ctx.font = `800 36px "Pretendard Variable", Pretendard, sans-serif`;
  ctx.fillText(state?.settings.title || "파티챗", 32, 54);
  ctx.fillStyle = color("--muted");
  ctx.font = `600 22px "Pretendard Variable", Pretendard, sans-serif`;
  ctx.fillText(hist.on ? $("hist-label").textContent : `${state?.date || ""} · ${state?.turn || ""}턴`, 32, 80);
  ctx.textAlign = "right";
  ctx.fillText("파티챗", W - 32, 54);
  ctx.textAlign = "left";
  ctx.drawImage(mapImg, 0, head, W, rect.height * scale);
  // 범례: 국기와 나라 이름
  const colW = (W - 64) / 4;
  for (let i = 0; i < list.length; i++) {
    const n = list[i];
    const x = 32 + (i % 4) * colW;
    const y = head + rect.height * scale + 24 + Math.floor(i / 4) * 44;
    const flag = n.flag && window.buildFlag(n.flag);
    let drawn = false;
    if (flag) {
      flag.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      flag.setAttribute("width", 60);
      flag.setAttribute("height", 40);
      try {
        ctx.drawImage(await svgToImage(new XMLSerializer().serializeToString(flag)), x, y, 42, 28);
        drawn = true;
      } catch {}
    }
    if (!drawn) {
      ctx.fillStyle = n.color;
      ctx.fillRect(x, y, 42, 28);
    }
    ctx.strokeStyle = color("--line");
    ctx.strokeRect(x + 0.5, y + 0.5, 41, 27);
    ctx.fillStyle = color("--text");
    ctx.font = `700 22px "Pretendard Variable", Pretendard, sans-serif`;
    ctx.fillText(n.name, x + 54, y + 21);
    ctx.fillStyle = color("--muted");
    ctx.font = `500 18px "Pretendard Variable", Pretendard, sans-serif`;
    ctx.fillText(`영토 ${n.territories.length}`, x + 54 + ctx.measureText(n.name).width + 60, y + 21);
  }
  canvas.toBlob((blob) => {
    if (!blob) return toast("그림 파일을 만들지 못했어요.", true);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${(state?.settings.title || "파티챗").replace(/[\\/:*?"<>|]/g, "_")}-${(state?.date || "").replace(/\s/g, "")}.png`;
    document.body.append(a);
    a.click();
    setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(a.href);
    }, 2000);
    toast("지도를 그림으로 저장했어요.");
  }, "image/png");
}
$("export-map").onclick = exportMapImage;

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
  if (tab === "diplo") {
    renderDiploPane();
    if (diploView) markSeen(diploView);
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

function renderStorageNote() {
  const el = $("storage-note");
  if (!el) return;
  const st = window.__storage;
  if (!st) return (el.hidden = true);
  el.hidden = false;
  el.dataset.ok = String(st.ok);
  el.textContent =
    st.kind === "none" ? "서버 저장: 꺼져 있어요. 서버가 다시 켜지면 방이 사라져요."
    : st.ok === false ? "서버 저장: 연결에 실패했어요. 서버가 다시 켜지면 방이 사라질 수 있어요."
    : st.kind === "upstash" ? "서버 저장: Upstash에 저장되고 있어요."
    : "서버 저장: 서버 디스크에 저장돼요. 무료 호스팅에서는 재시작 때 지워질 수 있어요.";
}

function renderSettings() {
  renderStorageNote();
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
  { name: "세계", alias: ["world", "순위"], desc: "세계 순위와 국력 그래프를 열어요", run: () => openSide("world") },
  { name: "국기", alias: ["flag"], arg: "모습", desc: "우리 국기를 AI가 다시 그려요 (비우면 알아서)", run: (a) => { const n = myNation(); if (!n) return toast("먼저 나라를 세워 주세요.", true); sendMsg({ t: "flag_make", id: n.id, description: a }); toast("AI가 국기를 그리는 중이에요."); } },
  { name: "지도저장", alias: ["mapshot", "지도그림"], desc: "지금 지도를 그림 파일로 저장해요", run: () => exportMapImage() },
  { name: "외교", alias: ["diplo", "서신"], desc: "서신과 조약 제안을 열어요", run: () => openSide("diplo") },
  { name: "연표", alias: ["history", "역사"], desc: "지난 턴들의 지도를 되감아 봐요", run: () => (hist.on ? closeHistory() : openHistory()) },
  { name: "재상", alias: ["advisor", "조언"], arg: "질문", need: true, desc: "나만 보는 재상에게 조언을 구해요", run: (a) => { openSide("nation"); askAdvisor(a); } },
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
