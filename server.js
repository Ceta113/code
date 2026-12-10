// 파티챗 서버: 같은 방 코드로 모인 사람들이 각자 나라를 세우고, AI 국가들과 함께 세계사를 써 나간다.
import http from "node:http";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import compression from "compression";
import { WebSocketServer } from "ws";
import Anthropic from "@anthropic-ai/sdk";
import { buildWorld, borderPath } from "./world/build.js";
import { createStorage } from "./storage.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const ACCESS_PASSWORD = process.env.ACCESS_PASSWORD || "";
const MOCK_AI = process.env.MOCK_AI === "1";

if (!MOCK_AI && !process.env.ANTHROPIC_API_KEY) {
  console.warn("[경고] ANTHROPIC_API_KEY가 설정되지 않았습니다. AI 생성이 실패합니다. (테스트는 MOCK_AI=1)");
}
const anthropic = MOCK_AI ? null : new Anthropic();

// ---------------------------------------------------------------- 세계 지도

const WORLD = buildWorld();
const WORLD_JSON = JSON.stringify(WORLD);
const WORLD_ETAG = '"' + crypto.createHash("sha1").update(WORLD_JSON).digest("hex").slice(0, 16) + '"';
const TERR = new Map(WORLD.territories.map((t) => [t.id, { name: t.name, area: t.area, nb: t.nb || [] }]));
const TERR_LIST_TEXT = WORLD.territories.map((t) => `${t.id} ${t.name}`).join(" | ");
const terrName = (id) => TERR.get(id)?.name || id;
console.log(`세계 지도: 영토 ${TERR.size}곳`);

// ---------------------------------------------------------------- 설정값

const MODELS = {
  "claude-opus-5-5": { label: "Opus 5.5 · 글이 가장 좋아요 (기본)", fallback: true },
  "claude-sonnet-5-5": { label: "Sonnet 5.5 · 빠르고 저렴해요", fallback: true },
  "claude-haiku-5-5": { label: "Haiku 5.5 · 가장 저렴해요", fallback: false },
  "claude-fable-5-2": { label: "Fable 5.2 · 최고 성능, 비싸요", fallback: true },
};
const LENGTHS = {
  short: { label: "짧게 · 약 500자", chars: 500 },
  normal: { label: "보통 · 약 1000자", chars: 1000 },
  long: { label: "길게 · 약 1800자", chars: 1800 },
  xlong: { label: "아주 길게 · 약 3000자", chars: 3000 },
};
const EFFORTS = { low: "가볍게", medium: "보통", high: "깊게" };
const ERAS = {
  ancient: { label: "고대", pop: 30000 },
  medieval: { label: "중세", pop: 80000 },
  early: { label: "근세", pop: 300000 },
  modern: { label: "근대", pop: 1500000 },
  contemporary: { label: "현대", pop: 5000000 },
  fantasy: { label: "판타지", pop: 100000 },
};
const UNITS = { month: { label: "1개월", months: 1 }, quarter: { label: "1분기", months: 3 }, year: { label: "1년", months: 12 } };
const STAT_KEYS = ["defense", "economy", "technology", "education", "diplomacy", "internal"];
const STAT_KO = { defense: "국방", economy: "경제", technology: "기술", education: "교육", diplomacy: "외교", internal: "내치" };
const NUM_KO = { population: "인구", treasury: "국고", military: "전력", influence: "영향력" };
const RELATIONS = { war: "전쟁", alliance: "동맹", nonaggression: "불가침 조약", trade: "교역 협정", peace: "평화 조약", neutral: "중립" };
const TREATIES = { alliance: "동맹", nonaggression: "불가침 조약", trade: "교역 협정", peace: "평화 조약" };

// 건국 성향 → 시작 능력치
const FOCUS = {
  balanced: { label: "균형", stats: [50, 50, 50, 50, 50, 50], military: 60, treasury: 1000, influence: 10 },
  military: { label: "군사", stats: [85, 45, 45, 35, 30, 45], military: 110, treasury: 800, influence: 10 },
  commerce: { label: "상업", stats: [40, 85, 50, 45, 50, 45], military: 45, treasury: 1800, influence: 12 },
  scholar: { label: "학술", stats: [40, 45, 85, 80, 40, 45], military: 45, treasury: 1000, influence: 10 },
  diplomacy: { label: "외교", stats: [40, 50, 45, 50, 85, 50], military: 45, treasury: 1100, influence: 25 },
  internal: { label: "내정", stats: [45, 55, 45, 55, 40, 85], military: 50, treasury: 1100, influence: 10 },
};

// 앞의 8색은 색각 이상에서도 서로 구분되도록 검증한 팔레트. 9번째부터는 예비 색
const NATION_COLORS = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263", "#6f7fa3", "#a35f5f", "#5f8f6f", "#8c9a4a"];

const AI_TEMPLATES = [
  { name: "북방 칸국", ruler: "테무르 칸", race: "인간", government: "부족 연맹", focus: "military", persona: "초원의 기마 민족. 확장 욕심이 크고 약한 이웃을 먼저 노린다. 말보다 행동이 빠르다." },
  { name: "벨라 해양 공화국", ruler: "총독 마르코 벨라", race: "인간", government: "상인 공화정", focus: "commerce", persona: "바다 무역으로 부를 쌓은 상업국. 전쟁보다 거래와 동맹을 좋아하고, 이익이 되면 누구와도 손잡는다." },
  { name: "성도 아르텐", ruler: "대사제 세레나", race: "인간", government: "신정", focus: "scholar", persona: "신앙과 학문을 함께 중시한다. 외교적으로 신중하지만 이단과 침략자에게는 단호하다." },
  { name: "철의 연방", ruler: "원수 그라츠", race: "드워프", government: "군사 정권", focus: "military", persona: "광산과 제철로 일어선 연방. 군비 증강에 집착하고 국경 분쟁을 두려워하지 않는다." },
  { name: "남해 왕국", ruler: "여왕 아밀라", race: "인간", government: "왕정", focus: "diplomacy", persona: "온화한 여왕이 다스리는 섬나라. 혼인 동맹과 중재로 세력을 넓힌다." },
  { name: "숲의 원로회", ruler: "장로 엘딘", race: "엘프", government: "원로회", focus: "internal", persona: "오래 사는 숲의 종족. 느리지만 한번 정한 일은 끝까지 하며, 숲을 해치는 자를 용서하지 않는다." },
];

// 방을 만들 때 고르는 파티 유형
const PRESETS = {
  solo: { maxPlayers: 1, ai: 2, title: "나의 제국" },
  duo: { maxPlayers: 2, ai: 2, title: "두 나라 이야기" },
  party: { maxPlayers: 8, ai: 0, title: "열국지" },
};

const LIMITS = {
  name: 20, nation: 24, field: 30, persona: 600, action: 2000, title: 40,
  systemPrompt: 30000, opening: 12000, memo: 8000, ooc: 500, roomPassword: 64, aiNations: 6, players: 8,
};

const DEFAULT_SETTINGS = {
  title: "이름 없는 세계",
  systemPrompt: "",
  opening: "",
  memo: "",
  era: "medieval",
  startYear: 1000,
  unit: "year",
  model: "claude-opus-5-5",
  length: "normal",
  effort: "low",
  mode: "all", // all: 전원 제출 시 자동 진행, host: 방장이 진행
  maxPlayers: 8,
  historyTurns: 0,
  aiNations: [], // [{ id, name, ruler, race, government, persona, focus, color, start }]
};

const RECONNECT_GRACE_MS = 3 * 60 * 1000;
const EMPTY_ROOM_TTL_MS = 6 * 60 * 60 * 1000;

// ---------------------------------------------------------------- 유틸

const clip = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
const oneLine = (v, n) => clip(v, n).replace(/[\r\n\t]+/g, " ").trim();
const shortId = (p = "") => p + crypto.randomBytes(4).toString("hex");
const clampInt = (v, lo, hi, d) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};
const fmt = (n) => Math.round(n).toLocaleString("ko-KR");
const signed = (n) => (n > 0 ? "+" : n < 0 ? "−" : "±") + fmt(Math.abs(n));
const deepCopy = (o) => JSON.parse(JSON.stringify(o));

function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
function send(ws, msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}
function broadcast(room, msg) {
  const data = JSON.stringify(msg);
  for (const m of room.members.values()) if (m.ws && m.ws.readyState === 1) m.ws.send(data);
}

// ---------------------------------------------------------------- 방과 세계 상태

/** @type {Map<string, any>} */
const rooms = new Map();
const roomKeyOf = (password) => crypto.createHash("sha256").update("party-chat:" + password).digest("hex");

function emptyWorld() {
  // wars: 전쟁 (키 "a|b"), occupied: 점령지 { 영토: 점령한 나라 }, terr: 영토별 특산물·건물·개발도, paper: 이 세계 신문 이름
  return { nations: {}, owner: {}, relations: {}, wars: {}, occupied: {}, terr: {}, paper: "" };
}
/** 예전 저장본에 없는 칸을 채운다 */
function ensureWorld(w) {
  for (const [k, v] of Object.entries(emptyWorld())) if (w[k] === undefined) w[k] = v;
  return w;
}
const terrFeat = (room, tid) => room.world.terr[tid] || (room.world.terr[tid] = { goods: [], buildings: [], dev: 0 });

function newRoom(key) {
  return {
    key,
    hostId: null,
    settings: deepCopy(DEFAULT_SETTINGS),
    world: emptyWorld(),
    members: new Map(),
    log: [],
    generating: null,
    banned: new Set(),
    emptySince: null,
    ooc: [],
    letters: [], // 나라끼리 주고받는 서신과 조약 제안 (보낸 나라와 받은 나라만 본다)
    pastNations: {}, // 기기(토큰)별로 맡았던 나라 — 다시 들어오면 돌려준다
    fresh: true,
  };
}

// ---------------------------------------------------------------- 저장 (서버가 다시 켜져도 남게)

const storage = createStorage();
console.log(storage ? `방 저장소: ${storage.kind === "upstash" ? "Upstash Redis" : `파일 (${storage.dir})`}` : "방 저장소: 없음 (메모리에만)");
const storageStatus = { kind: storage ? storage.kind : "none", ok: !storage ? null : undefined, error: "" };
if (storage) {
  storage
    .check()
    .then(() => {
      storageStatus.ok = true;
      console.log("방 저장소 연결 확인: 성공");
    })
    .catch((err) => {
      storageStatus.ok = false;
      storageStatus.error = String(err?.message || err).slice(0, 160);
      console.error(`방 저장소 연결 확인: 실패 (${storageStatus.error}) — 환경 변수와 Upstash REST 주소/토큰을 확인하세요`);
    });
}
const loading = new Map();

function serializeRoom(room) {
  const past = { ...room.pastNations };
  for (const m of room.members.values()) if (m.nationId) past[m.token] = m.nationId;
  const turns = room.log.filter((e) => e.type === "turn");
  const keepBefore = new Set(turns.slice(-3)); // 되돌리기용 이전 상태는 최근 3턴만 저장
  return {
    v: 1,
    savedAt: Date.now(),
    settings: room.settings,
    world: room.world,
    log: room.log.map((e) => (e.before && !keepBefore.has(e) ? { ...e, before: null } : e)),
    letters: room.letters,
    ooc: room.ooc.slice(-50),
    banned: [...room.banned],
    pastNations: past,
  };
}

function restoreRoom(key, data) {
  const room = newRoom(key);
  room.settings = { ...deepCopy(DEFAULT_SETTINGS), ...(data.settings || {}) };
  room.world = ensureWorld(data.world || emptyWorld());
  room.log = Array.isArray(data.log) ? data.log : [];
  room.letters = Array.isArray(data.letters) ? data.letters : [];
  room.ooc = Array.isArray(data.ooc) ? data.ooc : [];
  room.banned = new Set(Array.isArray(data.banned) ? data.banned : []);
  room.pastNations = data.pastNations || {};
  room.fresh = false;
  room.emptySince = Date.now();
  return room;
}

async function saveRoom(room) {
  if (!storage) return;
  clearTimeout(room.saveTimer);
  room.dirty = false;
  try {
    await storage.save(room.key, serializeRoom(room));
  } catch (err) {
    room.dirty = true;
    console.error("[저장 실패]", err.message);
  }
}
function markDirty(room) {
  if (!storage) return;
  room.dirty = true;
  clearTimeout(room.saveTimer);
  room.saveTimer = setTimeout(() => saveRoom(room), 1500);
}

async function getOrCreateRoom(password) {
  const key = roomKeyOf(password);
  if (rooms.has(key)) return rooms.get(key);
  if (loading.has(key)) return loading.get(key);
  const p = (async () => {
    let room = null;
    if (storage) {
      try {
        const data = await storage.load(key);
        if (data) room = restoreRoom(key, data);
      } catch (err) {
        console.error("[불러오기 실패]", err.message);
      }
    }
    room ||= newRoom(key);
    rooms.set(key, room);
    return room;
  })();
  loading.set(key, p);
  try {
    return await p;
  } finally {
    loading.delete(key);
  }
}

setInterval(async () => {
  const now = Date.now();
  for (const [key, room] of rooms) {
    if (room.members.size === 0 && room.emptySince && now - room.emptySince > EMPTY_ROOM_TTL_MS && !room.generating) {
      if (room.dirty) await saveRoom(room);
      rooms.delete(key);
    }
  }
}, 10 * 60 * 1000).unref();

// 서버가 내려가기 전에(Render가 잠들 때 등) 바뀐 방을 모두 저장한다
let shuttingDown = false;
for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await Promise.all([...rooms.values()].filter((r) => r.dirty).map(saveRoom));
    process.exit(0);
  });
}

const turnCount = (room) => room.log.filter((e) => e.type === "turn").length;
const connectedMembers = (room) => [...room.members.values()].filter((m) => m.connected);
const nationsOf = (room) => Object.values(room.world.nations);
const aliveNations = (room) => nationsOf(room).filter((n) => n.alive);
const territoriesOf = (room, nid) => Object.keys(room.world.owner).filter((t) => room.world.owner[t] === nid);
const relKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

function dateLabel(settings, turnIndex) {
  const months = turnIndex * UNITS[settings.unit].months;
  const year = settings.startYear + Math.floor(months / 12);
  const yearText = year <= 0 ? `기원전 ${1 - year}년` : `${year}년`;
  return settings.unit === "year" ? yearText : `${yearText} ${(months % 12) + 1}월`;
}

function memberOfNation(room, nid) {
  return [...room.members.values()].find((m) => m.nationId === nid);
}

function makeNation({ name, ruler, race, government, capital, focus, color, ai, aiId, persona }, era) {
  const f = FOCUS[focus] || FOCUS.balanced;
  const stats = Object.fromEntries(STAT_KEYS.map((k, i) => [k, f.stats[i]]));
  const population = Math.round((ERAS[era]?.pop || 100000) * (0.85 + Math.random() * 0.3));
  const n = {
    id: shortId("n"),
    name, ruler, race, government, capital, color, focus: FOCUS[focus] ? focus : "balanced",
    ai: Boolean(ai), aiId: aiId || null, persona: persona || "",
    stats, population, treasury: f.treasury, military: f.military, influence: f.influence,
    alive: true,
  };
  n.start = { stats: { ...stats }, population, treasury: n.treasury, military: n.military, influence: n.influence, territory: null };
  return n;
}

function freeColor(room) {
  const used = new Set(nationsOf(room).map((n) => n.color));
  return NATION_COLORS.find((c) => !used.has(c)) || NATION_COLORS[nationsOf(room).length % NATION_COLORS.length];
}

function randomFreeTerritory(room) {
  const taken = new Set(Object.keys(room.world.owner));
  const candidates = WORLD.territories.filter((t) => !taken.has(t.id) && t.area > 150000 && t.area < 2500000);
  const pool = candidates.length ? candidates : WORLD.territories.filter((t) => !taken.has(t.id));
  return pool.length ? pool[crypto.randomInt(pool.length)].id : null;
}

function placeNation(room, nation, territory) {
  room.world.nations[nation.id] = nation;
  if (territory) {
    room.world.owner[territory] = nation.id;
    nation.start.territory = territory;
  }
}

/** settings.aiNations에 맞춰 AI 국가를 만들거나 고치거나 없앤다 */
function syncAiNations(room) {
  const s = room.settings;
  const wanted = new Map(s.aiNations.map((a) => [a.id, a]));
  for (const n of nationsOf(room)) {
    if (!n.ai) continue;
    const a = wanted.get(n.aiId);
    if (!a) {
      for (const t of territoriesOf(room, n.id)) delete room.world.owner[t];
      delete room.world.nations[n.id];
      continue;
    }
    Object.assign(n, { name: a.name, ruler: a.ruler, race: a.race, government: a.government, persona: a.persona, color: a.color || n.color });
    wanted.delete(a.id);
  }
  for (const a of wanted.values()) {
    const n = makeNation({ ...a, capital: "", ai: true, aiId: a.id, color: a.color || freeColor(room) }, s.era);
    let start = a.start && TERR.has(a.start) && !room.world.owner[a.start] ? a.start : randomFreeTerritory(room);
    if (start) n.capital = terrName(start);
    placeNation(room, n, start);
    setTimeout(() => makeFlag(room, n), 0);
  }
}

// ---------------------------------------------------------------- 상태 전송

function nationView(room, n) {
  const terr = territoriesOf(room, n.id);
  const player = memberOfNation(room, n.id);
  return {
    id: n.id, name: n.name, ruler: n.ruler, race: n.race, government: n.government, capital: n.capital,
    color: n.color, focus: n.focus, ai: n.ai, persona: n.ai ? n.persona : undefined, alive: n.alive,
    flag: n.flag || "", flagPending: FLAG_JOBS.has(n.id),
    stats: n.stats, population: n.population, treasury: n.treasury, military: n.military, influence: n.influence,
    territories: terr, capitalTerritory: n.start?.territory && terr.includes(n.start.territory) ? n.start.territory : terr[0] || null,
    player: player ? player.name : null,
    ...economyOf(room, n),
  };
}

function publicState(room, viewer) {
  const t = turnCount(room);
  return {
    t: "state",
    you: viewer.id,
    yourNation: viewer.nationId,
    hostId: room.hostId,
    settings: room.settings,
    turn: t + 1,
    date: dateLabel(room.settings, t),
    generating: room.generating ? { kind: room.generating.kind } : null,
    members: [...room.members.values()].map((m) => ({
      id: m.id, name: m.name, persona: m.persona, connected: m.connected,
      submitted: m.draft !== null, passed: m.draft === "", nationId: m.nationId,
    })),
    world: {
      nations: nationsOf(room).map((n) => nationView(room, n)),
      owner: room.world.owner,
      relations: Object.entries(room.world.relations).map(([k, v]) => [...k.split("|"), v]),
      wars: Object.values(room.world.wars),
      occupied: room.world.occupied,
      terr: room.world.terr,
      paper: room.world.paper,
    },
    yourDraft: viewer.draft,
    options: {
      models: Object.fromEntries(Object.entries(MODELS).map(([k, v]) => [k, v.label])),
      lengths: Object.fromEntries(Object.entries(LENGTHS).map(([k, v]) => [k, v.label])),
      efforts: EFFORTS,
      eras: Object.fromEntries(Object.entries(ERAS).map(([k, v]) => [k, v.label])),
      units: Object.fromEntries(Object.entries(UNITS).map(([k, v]) => [k, v.label])),
      focus: Object.fromEntries(Object.entries(FOCUS).map(([k, v]) => [k, v.label])),
      colors: NATION_COLORS,
      maxAi: LIMITS.aiNations,
      maxPlayers: LIMITS.players,
    },
  };
}

// 나라 국경선(영토 합집합)은 영토 구성이 바뀔 때만 다시 계산해서 보낸다
const borderCache = new Map();
function nationBorders(room) {
  const out = {};
  for (const n of aliveNations(room)) {
    const ids = territoriesOf(room, n.id).sort();
    if (!ids.length) continue;
    const key = ids.join(",");
    if (!borderCache.has(key)) {
      if (borderCache.size > 500) borderCache.delete(borderCache.keys().next().value);
      borderCache.set(key, borderPath(ids));
    }
    out[n.id] = borderCache.get(key);
  }
  return out;
}
function borderSignature(room) {
  return aliveNations(room)
    .map((n) => n.id + ":" + territoriesOf(room, n.id).sort().join(","))
    .sort()
    .join("|");
}
function pushBorders(room, force) {
  const sig = borderSignature(room);
  if (!force && sig === room.borderSig) return;
  room.borderSig = sig;
  broadcast(room, { t: "borders", borders: nationBorders(room) });
}

const pushState = (room) => {
  room.members.forEach((m) => send(m.ws, publicState(room, m)));
  pushBorders(room);
  markDirty(room);
};
const pushLog = (room) => {
  broadcast(room, { t: "log", log: room.log.map(({ before, ...e }) => e) });
  markDirty(room);
};
const notice = (room, text, kind = "info") => broadcast(room, { t: "notice", text, kind });

function systemChat(room, text) {
  const entry = { system: true, text, at: Date.now() };
  room.ooc.push(entry);
  if (room.ooc.length > 200) room.ooc.shift();
  broadcast(room, { t: "ooc", entry });
}

function assignHostIfNeeded(room) {
  if (room.hostId && room.members.has(room.hostId)) return;
  const hadHost = room.hostId !== null;
  const next = connectedMembers(room).sort((a, b) => a.joinedAt - b.joinedAt)[0];
  room.hostId = next ? next.id : null;
  if (next && hadHost) notice(room, `${next.name}님이 새 방장이 되었어요.`);
}

function removeMember(room, member, reason) {
  clearTimeout(member.leaveTimer);
  room.members.delete(member.id);
  if (reason) notice(room, `${member.name}님이 ${reason}`);
  if (room.members.size === 0) room.emptySince = Date.now();
  assignHostIfNeeded(room);
  pushState(room);
  maybeAutoAdvance(room);
}

// ---------------------------------------------------------------- 경제 (턴마다 자동)

function economyOf(room, n) {
  const u = UNITS[room.settings.unit].months / 12;
  const growthYear = 0.003 + (n.stats.internal + n.stats.economy) / 40000;
  let landYear = 0;
  for (const t of territoriesOf(room, n.id)) {
    if (room.world.occupied[t]) continue; // 점령당한 땅은 세금이 안 들어온다
    const f = room.world.terr[t];
    if (f) landYear += f.dev * 30 + f.goods.length * 15 + f.buildings.length * 10;
  }
  const incomeYear = n.stats.economy * 12 + n.population / 100 + n.influence * 5 + landYear;
  const upkeepYear = n.military * 6;
  return {
    growth: Math.round(growthYear * 1000) / 10, // 연 %
    income: Math.round((incomeYear - upkeepYear) * u), // 턴당 국고 변화
  };
}

function tickEconomy(room) {
  const u = UNITS[room.settings.unit].months / 12;
  for (const n of aliveNations(room)) {
    const e = economyOf(room, n);
    n.population = Math.max(0, Math.round(n.population * (1 + (e.growth / 100) * u)));
    n.treasury = Math.round(n.treasury + e.income);
  }
}

// ---------------------------------------------------------------- 프롬프트

function nationLine(room, n) {
  const terr = territoriesOf(room, n.id);
  const who = n.ai ? "AI 국가" : `플레이어: ${memberOfNation(room, n.id)?.name || "자리 비움"}`;
  const stats = STAT_KEYS.map((k) => `${STAT_KO[k]} ${n.stats[k]}`).join(" · ");
  return [
    `- id=${n.id} 「${n.name}」 (${who})${n.alive ? "" : " [멸망]"} 통치자 ${n.ruler || "?"} / 종족 ${n.race || "?"} / 체제 ${n.government || "?"} / 수도 ${n.capital || "?"}`,
    `  ${stats} · 인구 ${n.population} · 국고 ${n.treasury} · 전력 ${n.military} · 영향력 ${n.influence}`,
    `  영토(${terr.length}): ${terr.map((t) => terrLine(room, t)).join(", ") || "없음"}`,
    `  맞닿은 땅: ${frontier(room, n.id).map((t) => `${t} ${terrName(t)}(${room.world.nations[room.world.owner[t]]?.name || "주인 없음"})`).join(", ") || "없음"}`,
    n.ai && n.persona ? `  성향: ${n.persona}` : "",
  ].filter(Boolean).join("\n");
}

/** "KOR 한국{특산: 시금치 | 건물: 성채 | 개발 2}(「B」 점령 중)" */
function terrLine(room, t) {
  const f = room.world.terr[t];
  const bits = [];
  if (f?.goods.length) bits.push(`특산: ${f.goods.join("·")}`);
  if (f?.buildings.length) bits.push(`건물: ${f.buildings.join("·")}`);
  if (f?.dev) bits.push(`개발 ${f.dev}`);
  const occ = room.world.occupied[t];
  return `${t} ${terrName(t)}${bits.length ? `{${bits.join(" | ")}}` : ""}${occ ? `(「${room.world.nations[occ]?.name}」 점령 중)` : ""}`;
}

/** 나라 영토와 맞닿았지만 내 것이 아닌 땅 */
function frontier(room, nid) {
  const mine = new Set(territoriesOf(room, nid));
  const out = new Set();
  for (const t of mine) for (const x of TERR.get(t)?.nb || []) if (!mine.has(x)) out.add(x);
  return [...out].slice(0, 24);
}

function worldSnapshot(room) {
  const t = turnCount(room);
  const s = room.settings;
  const rel = Object.entries(room.world.relations)
    .filter(([, v]) => v !== "neutral")
    .map(([k, v]) => {
      const [a, b] = k.split("|");
      return `${room.world.nations[a]?.name || a}–${room.world.nations[b]?.name || b}: ${RELATIONS[v]}`;
    });
  return [
    `[현재] ${dateLabel(s, t)} (${t + 1}턴, 한 턴 = ${UNITS[s.unit].label})`,
    `[국가 현황]\n${aliveNations(room).map((n) => nationLine(room, n)).join("\n") || "(아직 세워진 나라 없음)"}`,
    `[외교 관계] ${rel.length ? rel.join(" / ") : "특별한 관계 없음 (모두 중립)"}`,
    warsText(room),
    room.world.paper ? `[신문] 이 세계의 신문 이름: ${room.world.paper}` : "",
  ].filter(Boolean).join("\n");
}

function warsText(room) {
  const W = room.world;
  const lines = Object.values(W.wars).map((w) => {
    const a = W.nations[w.a];
    const b = W.nations[w.b];
    if (!a || !b) return "";
    const occA = Object.keys(W.occupied).filter((t) => W.occupied[t] === a.id && W.owner[t] === b.id);
    const occB = Object.keys(W.occupied).filter((t) => W.occupied[t] === b.id && W.owner[t] === a.id);
    const lead = w.score > 0 ? `「${a.name}」 우세` : w.score < 0 ? `「${b.name}」 우세` : "팽팽함";
    return `- 「${a.name}」(id=${a.id}, 선전포고) vs 「${b.name}」(id=${b.id}): 전쟁 점수 ${w.score > 0 ? "+" : ""}${w.score} (${lead})${w.goal ? ` · 목표: ${w.goal}` : ""}${occA.length ? ` · 「${a.name}」 점령: ${occA.map((t) => `${t} ${terrName(t)}`).join(", ")}` : ""}${occB.length ? ` · 「${b.name}」 점령: ${occB.map((t) => `${t} ${terrName(t)}`).join(", ")}` : ""}`;
  });
  return lines.filter(Boolean).length ? `[전쟁]\n${lines.filter(Boolean).join("\n")}` : "";
}

function formatOrders(inputs) {
  if (!inputs.length) return "(이번 턴 명령 없음)";
  return inputs
    .map((i) => `- 「${i.nationName}」(${i.ai ? "AI" : i.name}): ${i.text || "(이번 턴은 지켜봄)"}`)
    .join("\n");
}

function settingBlock(room) {
  const s = room.settings;
  const parts = [`## 세계 기본\n시대: ${ERAS[s.era].label} / 시작: ${dateLabel(s, 0)} / 한 턴 = ${UNITS[s.unit].label}`];
  if (s.systemPrompt.trim()) parts.push(`## 세계관 (방장 작성)\n${s.systemPrompt.trim()}`);
  if (s.memo.trim()) parts.push(`## 기억 메모 (반드시 지킬 것)\n${s.memo.trim()}`);
  return parts.join("\n\n");
}

function buildNarratorSystem(room) {
  const length = LENGTHS[room.settings.length] || LENGTHS.normal;
  return [
    "당신은 여러 플레이어가 각자 나라를 다스리는 국가 운영 시뮬레이션 '파티챗'의 진행자(게임 마스터)이자 연대기 작가입니다. 세계 지도는 실제 세계 지도를 쓰지만, 나라와 역사는 이 게임 안에서 새로 만들어집니다.",
    settingBlock(room),
    `## 영토 목록 (id 이름)\n${TERR_LIST_TEXT}\n목록에 있는 영토만 쓸 수 있습니다. 주인 없는 영토는 개척하거나 점령할 수 있는 땅입니다.`,
    [
      "## 진행 규칙",
      "- 매 턴 사용자 메시지에 현재 세계 현황과 각 나라의 명령이 들어옵니다. 모든 나라의 명령을 빠짐없이 다루고, 그 결과와 세계의 반응을 하나의 연대기 장면으로 이어 쓰세요.",
      "- 결과는 현실적으로 판정하세요. 능력치(국방·경제·기술·교육·외교·내치), 국고, 전력, 지리를 따져 성공과 실패를 정합니다. 무리한 명령은 실패하거나 대가를 치르게 하세요.",
      "- 영토는 각 나라의 '맞닿은 땅'(육지로 붙어 있거나 짧은 바닷길로 이어진 곳)으로만 넓힐 수 있습니다. 맞닿지 않은 먼 땅은 한 턴에 얻을 수 없고, 원정은 국고와 전력을 크게 쓰며 기술이 높아야 합니다.",
      "- 외교 관계(동맹, 불가침 조약, 교역 협정, 평화 조약, 전쟁)를 존중하세요. 조약을 깨면 영향력과 외교가 떨어지고 주변국이 경계합니다. 교역 협정을 맺은 나라는 경제와 국고가 조금씩 늘어납니다.",
      "- 명령에 [주사위 …] 결과가 있으면 그 수치를 판정에 반영하세요. 최댓값에 가까울수록 크게 성공합니다.",
      "- 전쟁: 전쟁 중인 나라끼리는 전투가 벌어지고 상대 땅을 점령할 수 있습니다. 승패는 전력, 국방, 기술, 지형, 보급, 사기, 동맹을 따져 당신이 판단하세요. 점령한 땅은 바로 내 것이 되지 않고, 보통 평화 조약을 맺을 때 넘겨받습니다(전쟁 점수가 높을수록 많이). 전쟁이 길어지면 양쪽 모두 국고와 내치가 줄어듭니다.",
      "- 영토의 특산물과 건물에는 정해진 목록이 없습니다. 땅의 지리와 역사, 플레이어의 명령, 세계관에 맞게 무엇이든 자유롭게 정하세요(예: 시금치, 비단, 용의 비늘, 철광, 성채, 등대, 마법 학회). 처음 이야기에 나오는 영토에는 그 땅다운 특산물을 1~2개 붙여 주세요. 개발도(0~10)는 개간·도로·건설로 오르고 전쟁·재해로 내려갑니다.",
      "- 매 턴 이 세계의 신문 1면을 함께 만듭니다. 신문 이름은 아직 없다면 시대와 세계관에 어울리게 새로 짓고, 있으면 그대로 씁니다.",
      "- 플레이어 나라의 통치자가 하지 않은 결정을 대신 내리지 마세요. 다른 나라, 백성, 귀족, 이민족, 자연재해, 우연한 사건으로 세계를 움직이세요.",
      "- 각 나라에 비중을 고르게 주고, 나라 이름은 「」로 감싸 쓰세요.",
      `- 분량은 공백 포함 약 ${length.chars}자 안팎. 방장이 다른 문체를 정하지 않았다면 한국어 연대기·소설체로 씁니다.`,
      "- 선택지 목록이나 메타 발언 없이 본문만 쓰세요.",
      "",
      "## 상태 반영",
      "장면을 다 쓴 뒤 apply_world_changes 도구를 정확히 한 번 호출해 이번 턴의 결과를 게임 상태에 반영하세요. 장면에 쓴 일과 숫자가 어긋나지 않게 합니다.",
      "- nation_changes: 변화가 있는 나라마다 하나. 값은 모두 '증감량'입니다(변화 없으면 0). 능력치는 보통 한 턴에 −10~+10, 큰 사건이어도 ±25를 넘기지 마세요. 인구·국고·전력·영향력은 실제 숫자 증감입니다(예: 징병 → 전력 +30, 국고 −300).",
      "- 인구 증가와 세금 수입 같은 기본 성장은 서버가 자동으로 계산하니 따로 넣지 마세요. 사건으로 생긴 변화만 넣습니다.",
      "- territory_changes: 주인이 바뀐 영토만. new_owner는 나라 id, 또는 주인이 없어지면 none.",
      "- relation_changes: 전쟁 선포, 동맹, 평화 조약 등 관계가 바뀐 경우만.",
      "- events: 연대기에 남길 이번 턴의 큰 사건 한 줄씩, 최대 3개.",
      "- territory_updates: 특산물·건물이 생기거나 없어지거나 개발도가 바뀐 영토만. development는 증감량(보통 −2~+2).",
      "- war_updates: 전쟁 중인 쌍마다 이번 턴 전쟁 점수 변화(attacker 쪽에서 본 값, 한 턴 보통 ±5~30)와 전쟁 목표(바뀌지 않았으면 빈 문자열).",
      "- battles: 이번 턴 벌어진 전투. 양쪽 전력 손실은 서버가 전력에서 자동으로 빼니 nation_changes에 또 넣지 마세요.",
      "- occupations: 점령되거나 탈환된 영토. occupier는 점령한 나라 id, 되찾았으면 none. 전쟁 중인 상대의 땅만 점령할 수 있습니다.",
      "- newspaper: 신문 이름과 1면 머리기사 2~3개(제목과 두세 문장의 기사).",
    ].join("\n"),
  ].join("\n\n");
}

function buildLeaderSystem(room, n) {
  return [
    `당신은 국가 운영 시뮬레이션 '파티챗'에서 AI 국가 「${n.name}」를 다스리는 통치자 ${n.ruler}입니다. 다른 나라는 사람 플레이어이거나 다른 AI입니다. 결과는 진행자가 판정합니다.`,
    settingBlock(room),
    `## 당신의 나라\n${nationLine(room, n)}\n성향: ${n.persona || "실리를 따지는 평범한 통치자"}`,
    [
      "## 규칙",
      "- 이번 턴 이 나라가 내릴 명령을 1~3문장, 150자 이내로 쓰세요. 내정·외교·군사 중 지금 상황에 맞는 것을 고르세요.",
      "- 성향을 지키되 나라의 힘(능력치, 국고, 전력)에 맞게 현실적으로 판단하세요.",
      "- 영토를 노리거나 개척할 때는 영토 이름과 id를 괄호로 적으세요. 예: 몽골(MNG)로 진군한다.",
      "- 결과나 다른 나라의 반응은 쓰지 마세요. 명령만, 이름표나 설명 없이 본문만 씁니다.",
      "- 받은 조약 제안이 있으면 명령 안에서 받아들일지 거절할지 분명히 밝히세요.",
      "- 다른 나라에 서신을 보내고 싶으면 맨 끝에 한 줄을 더해 `서신 → 나라id: 내용` 형식으로 쓰세요(선택, 한 통만). 예: 서신 → n1a2b3c4d: 귀국과 교역을 논하고 싶소.",
    ].join("\n"),
  ].join("\n\n");
}

/** 이 나라가 받은, 아직 답하지 않은 서신과 제안 */
function inboxText(room, nid) {
  const items = room.letters.filter((l) => l.to === nid && !l.seenByAi);
  if (!items.length) return "";
  return (
    "\n\n[받은 서신]\n" +
    items
      .map((l) => `- 「${room.world.nations[l.from]?.name || "?"}」(id=${l.from})${l.treaty ? ` [${TREATIES[l.treaty]} 제안]` : ""}: ${l.text || "(내용 없음)"}`)
      .join("\n")
  );
}

/** 지난 턴들을 대화 기록으로. 마지막 사용자 메시지는 부르는 쪽에서 붙인다 */
function historyMessages(room, limit) {
  const s = room.settings;
  const turns = room.log.filter((e) => e.type === "turn");
  const cap = limit ?? (s.historyTurns > 0 ? s.historyTurns : turns.length);
  const kept = turns.slice(-cap || turns.length);
  const opening = room.log.find((e) => e.type === "opening");
  const messages = [];
  if (opening && kept.length === turns.length) {
    messages.push({ role: "user", content: "[게임 시작] 첫 장면을 보여 주세요." });
    messages.push({ role: "assistant", content: opening.text });
  }
  if (kept.length < turns.length) {
    messages.push({ role: "user", content: `[안내] 앞선 ${turns.length - kept.length}턴은 생략되었습니다. 현재 세계 현황과 기억 메모를 기준으로 이어 가세요.` });
    messages.push({ role: "assistant", content: "(앞선 연대기 생략)" });
  }
  for (const t of kept) {
    messages.push({ role: "user", content: `[${t.date} · ${t.n}턴 명령]\n${formatOrders(t.inputs)}` });
    messages.push({ role: "assistant", content: t.story });
  }
  return messages;
}

// ---------------------------------------------------------------- 상태 반영 도구

const intProp = { type: "integer" };
const WORLD_TOOL = {
  name: "apply_world_changes",
  description: "이번 턴 장면의 결과를 게임 상태(능력치, 영토, 외교 관계, 전쟁, 영토 특산물·건물, 신문)에 반영한다. 장면을 다 쓴 뒤 정확히 한 번 호출한다.",
  strict: true,
  eager_input_streaming: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["nation_changes", "territory_changes", "relation_changes", "events", "territory_updates", "war_updates", "battles", "occupations", "newspaper"],
    properties: {
      nation_changes: {
        type: "array",
        description: "변화가 있는 나라별 증감량. 변화 없는 항목은 0.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["nation_id", ...STAT_KEYS, "population", "treasury", "military", "influence", "reason"],
          properties: {
            nation_id: { type: "string" },
            defense: intProp, economy: intProp, technology: intProp, education: intProp, diplomacy: intProp, internal: intProp,
            population: intProp, treasury: intProp, military: intProp, influence: intProp,
            reason: { type: "string", description: "변화 이유 한 줄" },
          },
        },
      },
      territory_changes: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["territory_id", "new_owner"],
          properties: {
            territory_id: { type: "string", description: "영토 목록의 id" },
            new_owner: { type: "string", description: "새 주인 나라 id, 또는 none" },
          },
        },
      },
      relation_changes: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["nation_a", "nation_b", "status"],
          properties: {
            nation_a: { type: "string" },
            nation_b: { type: "string" },
            status: { type: "string", enum: Object.keys(RELATIONS) },
          },
        },
      },
      events: { type: "array", items: { type: "string" } },
      territory_updates: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["territory_id", "add_goods", "remove_goods", "add_buildings", "remove_buildings", "development"],
          properties: {
            territory_id: { type: "string" },
            add_goods: { type: "array", items: { type: "string" } },
            remove_goods: { type: "array", items: { type: "string" } },
            add_buildings: { type: "array", items: { type: "string" } },
            remove_buildings: { type: "array", items: { type: "string" } },
            development: intProp,
          },
        },
      },
      war_updates: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["attacker", "defender", "score_change", "goal"],
          properties: { attacker: { type: "string" }, defender: { type: "string" }, score_change: intProp, goal: { type: "string" } },
        },
      },
      battles: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["name", "territory_id", "attacker", "defender", "winner", "attacker_losses", "defender_losses"],
          properties: {
            name: { type: "string", description: "전투 이름 (예: 만주 평원 전투)" },
            territory_id: { type: "string" },
            attacker: { type: "string" },
            defender: { type: "string" },
            winner: { type: "string", description: "이긴 나라 id, 승부가 안 났으면 none" },
            attacker_losses: intProp,
            defender_losses: intProp,
          },
        },
      },
      occupations: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["territory_id", "occupier"],
          properties: { territory_id: { type: "string" }, occupier: { type: "string" } },
        },
      },
      newspaper: {
        type: "object",
        additionalProperties: false,
        required: ["name", "headlines"],
        properties: {
          name: { type: "string" },
          headlines: {
            type: "array",
            items: { type: "object", additionalProperties: false, required: ["title", "body"], properties: { title: { type: "string" }, body: { type: "string" } } },
          },
        },
      },
    },
  },
};

/** 도구 입력을 검증해 세계에 반영하고, 사람이 읽을 변화 목록과 신문을 돌려준다 */
function applyWorldChanges(room, input) {
  const changes = [];
  const W = room.world;
  if (!input || typeof input !== "object") return { changes, news: null };
  const arr = (v) => (Array.isArray(v) ? v : []);

  for (const c of arr(input.nation_changes).slice(0, 20)) {
    const n = W.nations[c?.nation_id];
    if (!n || !n.alive) continue;
    const parts = [];
    for (const k of STAT_KEYS) {
      const d = clampInt(c[k], -25, 25, 0);
      if (!d) continue;
      n.stats[k] = clampInt(n.stats[k] + d, 0, 999, n.stats[k]);
      parts.push(`${STAT_KO[k]} ${signed(d)}`);
    }
    const limits = {
      population: Math.max(5000, Math.round(n.population * 0.5)),
      treasury: Math.max(5000, Math.abs(n.treasury) * 2),
      military: Math.max(300, n.military * 2),
      influence: 50,
    };
    for (const k of ["population", "treasury", "military", "influence"]) {
      const d = clampInt(c[k], -limits[k], limits[k], 0);
      if (!d) continue;
      n[k] = k === "treasury" ? n[k] + d : Math.max(0, n[k] + d);
      parts.push(`${NUM_KO[k]} ${signed(d)}`);
    }
    if (parts.length) changes.push({ kind: "nation", nation: n.id, text: parts.join(" · "), reason: oneLine(c.reason, 80) });
  }

  for (const c of arr(input.territory_changes).slice(0, 15)) {
    const tid = String(c?.territory_id || "").toUpperCase();
    if (!TERR.has(tid)) continue;
    const to = c.new_owner === "none" ? null : W.nations[c.new_owner];
    if (c.new_owner !== "none" && (!to || !to.alive)) continue;
    const from = W.owner[tid] ? W.nations[W.owner[tid]] : null;
    if ((from?.id || null) === (to?.id || null)) continue;
    if (to) W.owner[tid] = to.id;
    else delete W.owner[tid];
    delete W.occupied[tid]; // 넘겨받으면 점령 상태는 끝난다
    changes.push({ kind: "territory", territory: tid, from: from?.id || null, to: to?.id || null, text: `${terrName(tid)}: ${from ? `「${from.name}」` : "주인 없음"} → ${to ? `「${to.name}」` : "주인 없음"}` });
  }

  for (const c of arr(input.relation_changes).slice(0, 10)) {
    const a = W.nations[c?.nation_a];
    const b = W.nations[c?.nation_b];
    if (!a || !b || a.id === b.id || !RELATIONS[c.status]) continue;
    const key = relKey(a.id, b.id);
    const prev = W.relations[key] || "neutral";
    if (prev === c.status) continue;
    if (c.status === "neutral") delete W.relations[key];
    else W.relations[key] = c.status;
    if (c.status === "war" && !W.wars[key]) W.wars[key] = { a: a.id, b: b.id, score: 0, goal: "", since: turnCount(room) + 1 };
    if (prev === "war" && c.status !== "war") endWar(room, a.id, b.id);
    changes.push({ kind: "relation", status: c.status, text: `「${a.name}」 ↔ 「${b.name}」 ${RELATIONS[c.status]}` });
  }

  // 전쟁 점수
  for (const c of arr(input.war_updates).slice(0, 10)) {
    const w = W.wars[relKey(String(c?.attacker), String(c?.defender))];
    if (!w) continue;
    const d = clampInt(c.score_change, -50, 50, 0);
    const before = w.score;
    w.score = clampInt(w.score + (w.a === c.attacker ? d : -d), -100, 100, w.score);
    const goal = oneLine(c.goal, 80);
    if (goal) w.goal = goal;
    if (w.score !== before) changes.push({ kind: "war", text: `「${W.nations[w.a]?.name}」 vs 「${W.nations[w.b]?.name}」 전쟁 점수 ${w.score > 0 ? "+" : ""}${w.score}`, reason: goal ? `목표: ${goal}` : "" });
  }

  // 전투
  for (const c of arr(input.battles).slice(0, 8)) {
    const a = W.nations[c?.attacker];
    const b = W.nations[c?.defender];
    const tid = String(c?.territory_id || "").toUpperCase();
    if (!a || !b || a.id === b.id || !TERR.has(tid)) continue;
    const la = clampInt(c.attacker_losses, 0, a.military, 0);
    const lb = clampInt(c.defender_losses, 0, b.military, 0);
    a.military -= la;
    b.military -= lb;
    const winner = W.nations[c.winner];
    changes.push({
      kind: "battle",
      territory: tid,
      winner: winner?.id || null,
      text: `${oneLine(c.name, 40) || `${terrName(tid)} 전투`}: ${winner ? `「${winner.name}」 승리` : "승부 없음"}`,
      reason: `손실 「${a.name}」 −${fmt(la)} · 「${b.name}」 −${fmt(lb)}`,
    });
  }

  // 점령과 탈환
  for (const c of arr(input.occupations).slice(0, 15)) {
    const tid = String(c?.territory_id || "").toUpperCase();
    const owner = W.owner[tid];
    if (!TERR.has(tid) || !owner) continue;
    if (c.occupier === "none" || c.occupier === owner) {
      if (W.occupied[tid]) {
        delete W.occupied[tid];
        changes.push({ kind: "war", text: `${terrName(tid)}: 「${W.nations[owner]?.name}」이(가) 되찾음` });
      }
      continue;
    }
    const occ = W.nations[c.occupier];
    if (!occ?.alive || W.relations[relKey(occ.id, owner)] !== "war" || W.occupied[tid] === occ.id) continue;
    W.occupied[tid] = occ.id;
    changes.push({ kind: "war", text: `${terrName(tid)}: 「${occ.name}」이(가) 점령` });
  }

  // 영토 특산물 · 건물 · 개발도 (정해진 목록 없이 진행자가 자유롭게)
  for (const c of arr(input.territory_updates).slice(0, 20)) {
    const tid = String(c?.territory_id || "").toUpperCase();
    if (!TERR.has(tid)) continue;
    const f = terrFeat(room, tid);
    const parts = [];
    const edit = (list, add, remove, max, label) => {
      for (const x of arr(remove).map((v) => oneLine(v, 16)).filter(Boolean)) {
        const i = list.indexOf(x);
        if (i >= 0) { list.splice(i, 1); parts.push(`${label} −${x}`); }
      }
      for (const x of arr(add).map((v) => oneLine(v, 16)).filter(Boolean)) {
        if (list.includes(x) || list.length >= max) continue;
        list.push(x);
        parts.push(`${label} +${x}`);
      }
    };
    edit(f.goods, c.add_goods, c.remove_goods, 6, "특산물");
    edit(f.buildings, c.add_buildings, c.remove_buildings, 8, "건물");
    const d = clampInt(c.development, -3, 3, 0);
    const dev = clampInt(f.dev + d, 0, 10, f.dev);
    if (dev !== f.dev) { parts.push(`개발 ${dev > f.dev ? "+" : "−"}${Math.abs(dev - f.dev)}`); f.dev = dev; }
    if (parts.length) changes.push({ kind: "land", territory: tid, text: `${terrName(tid)} — ${parts.join(" · ")}` });
  }

  // 신문
  let news = null;
  const np = input.newspaper;
  if (np && typeof np === "object") {
    const name = oneLine(np.name, 20) || W.paper || "세계 신문";
    if (!W.paper) W.paper = name;
    const headlines = arr(np.headlines).slice(0, 4).map((x) => ({ title: oneLine(x?.title, 60), body: clip(x?.body, 300).trim() })).filter((x) => x.title);
    if (headlines.length) news = { name: W.paper, headlines };
  }

  for (const e of arr(input.events).slice(0, 3)) {
    const text = oneLine(e, 120);
    if (text) changes.push({ kind: "event", text });
  }

  // 영토를 모두 잃은 나라는 멸망
  for (const n of aliveNations(room)) {
    if (territoriesOf(room, n.id).length === 0 && n.start?.territory) {
      n.alive = false;
      changes.push({ kind: "event", text: `「${n.name}」이(가) 마지막 영토를 잃고 멸망했다.` });
      for (const k of Object.keys(W.relations)) if (k.split("|").includes(n.id)) delete W.relations[k];
      for (const k of Object.keys(W.wars)) if (k.split("|").includes(n.id)) delete W.wars[k];
      for (const t of Object.keys(W.occupied)) if (W.occupied[t] === n.id) delete W.occupied[t];
    }
  }
  return { changes, news };
}

/** 전쟁이 끝나면 두 나라 사이의 점령은 풀린다 (땅을 넘겨받으려면 territory_changes) */
function endWar(room, a, b) {
  const W = room.world;
  delete W.wars[relKey(a, b)];
  for (const [t, occ] of Object.entries(W.occupied)) {
    const owner = W.owner[t];
    if ((occ === a && owner === b) || (occ === b && owner === a)) delete W.occupied[t];
  }
}

// ---------------------------------------------------------------- AI 호출

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function mockScene(room, inputs) {
  const names = inputs.map((i) => `「${i.nationName}」`).join(", ");
  return (
    `(테스트 모드) ${dateLabel(room.settings, turnCount(room))}, ${names || "세계"}의 움직임으로 대륙이 술렁였다. ` +
    "국경 마을마다 소문이 퍼지고, 상인들은 길을 바꾸었다.\n\n" +
    "북쪽 초원에서는 이른 눈이 내렸고, 남쪽 항구에서는 낯선 깃발을 단 배가 닻을 내렸다.\n\n" +
    "\"이 겨울을 넘기면 지도가 달라질 것이오.\" 한 늙은 사관이 기록을 덮으며 중얼거렸다."
  );
}
function mockTool(room, inputs) {
  const nation_changes = [];
  const territory_changes = [];
  for (const i of inputs) {
    const z = { defense: 0, economy: 0, technology: 0, education: 0, diplomacy: 0, internal: 0, population: 0, treasury: 0, military: 0, influence: 0 };
    nation_changes.push({ nation_id: i.nation, ...z, economy: 2, internal: 1, treasury: -120, military: 5, reason: "테스트 변화" });
    const m = /\(([A-Z]{3}(?:-[A-Z]{1,3})?)\)/.exec(i.text || "");
    if (m && TERR.has(m[1]) && !room.world.owner[m[1]]) territory_changes.push({ territory_id: m[1], new_owner: i.nation });
  }
  const territory_updates = territory_changes.map((c) => ({ territory_id: c.territory_id, add_goods: ["시금치"], remove_goods: [], add_buildings: ["개척촌"], remove_buildings: [], development: 1 }));
  // 테스트: "선전포고"가 들어간 명령이면 첫 상대와 전쟁, "진군 … (ID)"면 그 땅을 점령
  const relation_changes = [];
  const war_updates = [];
  const battles = [];
  const occupations = [];
  for (const i of inputs) {
    const target = aliveNations(room).find((n) => n.id !== i.nation && i.text?.includes(n.name));
    if (target && /선전포고/.test(i.text)) relation_changes.push({ nation_a: i.nation, nation_b: target.id, status: "war" });
    const m = /\(([A-Z]{3}(?:-[A-Z]{1,3})?)\)/.exec(i.text || "");
    const owner = m && room.world.owner[m[1]];
    if (owner && owner !== i.nation && /진군/.test(i.text) && room.world.relations[relKey(owner, i.nation)] === "war") {
      battles.push({ name: `${terrName(m[1])} 전투`, territory_id: m[1], attacker: i.nation, defender: owner, winner: i.nation, attacker_losses: 8, defender_losses: 15 });
      occupations.push({ territory_id: m[1], occupier: i.nation });
      war_updates.push({ attacker: i.nation, defender: owner, score_change: 20, goal: `${terrName(m[1])} 확보` });
    }
  }
  return {
    nation_changes, territory_changes, relation_changes, events: ["테스트 모드의 한 해가 지나갔다."],
    territory_updates, war_updates, battles, occupations,
    newspaper: { name: room.world.paper || "대륙일보", headlines: [{ title: "올해도 국경은 조용하지 않았다", body: "각국이 저마다의 셈법으로 움직였다. 상인들은 새 길을 찾고 있다." }, { title: "시금치 값 폭등", body: "개척지에서 거둔 시금치가 시장에 풀리기 전까지 값은 계속 오를 전망이다." }] },
  };
}

/**
 * 스트리밍으로 생성한다. onText로 조각을 넘기고 { text, toolInput, model, truncated }를 돌려준다.
 * 거절되면 { refused: true }.
 */
async function runStream(gen, { system, messages, maxTokens, effort, tools, mock, mockToolInput, onText }) {
  if (MOCK_AI) {
    let text = "";
    for (const piece of mock.match(/.{1,6}/gsu)) {
      if (gen.aborted) throw new Anthropic.APIUserAbortError();
      await sleep(18);
      text += piece;
      onText(piece);
    }
    return { text, toolInput: mockToolInput || null, model: "mock", truncated: false };
  }
  const model = gen.model;
  const params = { model, max_tokens: maxTokens, system, messages, output_config: { effort }, cache_control: { type: "ephemeral" } };
  if (tools) params.tools = tools;
  const stream = MODELS[model].fallback
    ? // 안전 분류기가 거절하면 서버 쪽에서 대체 모델로 이어서 생성한다.
      anthropic.beta.messages.stream({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" })
    : anthropic.messages.stream(params);
  gen.current = stream;
  stream.on("text", onText);
  const final = await stream.finalMessage();
  gen.current = null;
  if (final.stop_reason === "refusal") return { refused: true };
  const text = final.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  const tool = final.content.find((b) => b.type === "tool_use" && b.name === WORLD_TOOL.name);
  // 출력 한도에 걸리면 도구 입력이 잘렸을 수 있으니 쓰지 않는다
  const toolInput = tool && final.stop_reason !== "max_tokens" && tool.input && typeof tool.input === "object" ? tool.input : null;
  return { text, toolInput, model: final.model || model, truncated: final.stop_reason === "max_tokens" };
}

function collectInputs(room) {
  const inputs = [];
  for (const m of [...room.members.values()].sort((a, b) => a.joinedAt - b.joinedAt)) {
    const n = m.nationId && room.world.nations[m.nationId];
    if (!n || !n.alive) continue;
    if (m.draft === null && !m.connected) continue;
    inputs.push({ name: m.name, nation: n.id, nationName: n.name, text: m.draft ?? "" });
  }
  return inputs;
}

function cleanOrder(text, ruler) {
  let t = text.trim().replace(/^\s*[-*]\s*/, "");
  if (ruler) t = t.replace(new RegExp(`^${ruler.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[:：]\\s*`), "");
  return t.slice(0, 400);
}

/** kind: "turn" (새 턴) | "regen" (마지막 턴 다시 쓰기) */
async function generate(room, kind) {
  if (room.generating) return;
  let inputs;
  let backup = null;
  if (kind === "regen") {
    const last = room.log.at(-1);
    if (!last || last.type !== "turn") return;
    backup = room.log.pop();
    room.world = deepCopy(backup.before);
    inputs = backup.inputs.map((i) => ({ ...i }));
  } else {
    inputs = collectInputs(room);
  }
  const before = deepCopy(room.world);

  const s = room.settings;
  const gen = {
    kind, inputs, aborted: false, current: null,
    model: MODELS[s.model] ? s.model : DEFAULT_SETTINGS.model,
    abort() {
      this.aborted = true;
      this.current?.abort();
    },
  };
  room.generating = gen;
  const effort = EFFORTS[s.effort] ? s.effort : "low";
  const turnNo = turnCount(room) + 1;
  const date = dateLabel(s, turnNo - 1);
  if (kind === "regen") pushLog(room);
  broadcast(room, { t: "gen_start", kind, inputs, turn: turnNo, date });
  pushState(room);

  let error = null;
  let story = "";
  let servedBy = gen.model;
  let truncated = false;
  let toolInput = null;
  try {
    // 1) AI 국가들이 명령을 정한다 (다시 쓰기는 기존 명령 유지)
    if (kind === "turn") {
      for (const n of aliveNations(room).filter((x) => x.ai)) {
        if (gen.aborted) break;
        broadcast(room, { t: "comp_start", id: n.id, name: n.name });
        const result = await runStream(gen, {
          system: buildLeaderSystem(room, n),
          messages: [
            ...historyMessages(room, 3),
            {
              role: "user",
              content: `${worldSnapshot(room)}${inboxText(room, n.id)}\n\n[이번 턴 다른 나라들이 이미 내린 명령]\n${formatOrders(inputs)}\n\n「${n.name}」의 이번 턴 명령을 써 주세요.`,
            },
          ],
          maxTokens: 4000,
          effort: "low",
          mock: `(테스트) 「${n.name}」은 국경 수비대를 늘리고 상인들에게 세금을 감면한다.` + mockAiLetter(room, n),
          onText: (d) => broadcast(room, { t: "comp_delta", id: n.id, text: d.replace(/서신\s*→[\s\S]*/, "") }),
        });
        for (const l of room.letters) if (l.to === n.id) l.seenByAi = true;
        const { order, letter } = splitAiLetter(result.refused ? "" : result.text);
        const text = cleanOrder(order, n.ruler);
        if (letter && room.world.nations[letter.to]?.alive && letter.to !== n.id) {
          addLetter(room, { from: n.id, to: letter.to, text: letter.text, treaty: null });
        }
        inputs.push({ name: n.ruler, nation: n.id, nationName: n.name, text, ai: true });
        broadcast(room, { t: "comp_end", id: n.id, name: n.name, nation: n.id, nationName: n.name, text });
      }
    }

    // 2) 진행자가 연대기를 쓰고 결과를 반영한다
    if (!gen.aborted) {
      const result = await runStream(gen, {
        system: buildNarratorSystem(room),
        messages: [
          ...historyMessages(room),
          { role: "user", content: `${worldSnapshot(room)}${aiProposalsText(room)}\n\n[${date} · ${turnNo}턴 명령]\n${formatOrders(inputs)}` },
        ],
        maxTokens: 32000,
        effort,
        tools: [WORLD_TOOL],
        mock: mockScene(room, inputs),
        mockToolInput: mockTool(room, inputs),
        onText: (d) => broadcast(room, { t: "delta", text: d }),
      });
      if (result.refused) error = "AI가 이번 장면을 쓰지 않겠다고 했어요. 명령을 바꾸거나 다른 모델로 다시 해 보세요.";
      else {
        story = result.text;
        servedBy = result.model;
        truncated = result.truncated;
        toolInput = result.toolInput;
      }
    }
  } catch (err) {
    if (gen.aborted || err instanceof Anthropic.APIUserAbortError) gen.aborted = true;
    else {
      error = describeError(err);
      console.error("[생성 실패]", err);
    }
  }

  room.generating = null;

  // 진행자가 글 없이 도구만 불렀으면, 사건 목록으로 짧은 연대기를 대신 만든다
  if (!gen.aborted && !error && !story.trim() && toolInput?.events?.length) story = toolInput.events.join("\n\n");

  if (gen.aborted || error || !story.trim()) {
    room.world = before;
    if (backup) room.log.push(backup);
    if (error) notice(room, error, "error");
    else if (gen.aborted) notice(room, "생성을 멈췄어요. 낸 명령은 그대로 남아 있어요.");
    else notice(room, "AI 응답이 비어 있어요. 다시 시도해 주세요.", "error");
    broadcast(room, { t: "gen_end", ok: false });
    pushLog(room);
    pushState(room);
    return;
  }

  const { changes, news } = applyWorldChanges(room, toolInput);
  resolveAiProposals(room, changes);
  tickEconomy(room);
  const isFirst = turnNo === 1 || !room.log.some((e) => e.type === "turn");
  room.log.push({
    snap: snapshotOf(room.world),
    ...(news ? { news } : {}),
    ...(isFirst ? { snap0: snapshotOf(before) } : {}),
    type: "turn",
    n: turnNo,
    date,
    inputs: inputs.map(({ name, nation, nationName, text, ai }) => ({ name, nation, nationName, text, ...(ai ? { ai: true } : {}) })),
    story: story.trim(),
    changes,
    model: servedBy,
    at: Date.now(),
    before,
  });
  if (kind === "turn") for (const m of room.members.values()) m.draft = null;
  if (truncated) notice(room, "출력 한도에 닿아 장면이 끊겼고, 이번 턴 수치 변화는 반영하지 못했어요.");
  else if (!toolInput) notice(room, "이번 턴은 진행자가 수치 변화를 정하지 않았어요. 기본 성장만 반영했어요.");
  broadcast(room, { t: "gen_end", ok: true });
  pushLog(room);
  pushState(room);
  pushLetters(room);
}

/** 연표용: 영토 주인과 나라별 [영토 수, 인구, 국고, 전력] */
function snapshotOf(world) {
  const count = {};
  for (const nid of Object.values(world.owner)) count[nid] = (count[nid] || 0) + 1;
  const stats = {};
  for (const n of Object.values(world.nations)) stats[n.id] = [count[n.id] || 0, n.population, n.treasury, n.military];
  return { owner: { ...world.owner }, stats };
}

// ---------------------------------------------------------------- 국기 (AI가 SVG로 그린다)

const FLAG_TAGS = new Set(["svg", "g", "rect", "circle", "ellipse", "path", "polygon", "polyline", "line"]);
const FLAG_ATTRS = new Set(["xmlns", "viewBox", "width", "height", "x", "y", "cx", "cy", "r", "rx", "ry", "d", "points", "x1", "y1", "x2", "y2", "fill", "stroke", "stroke-width", "stroke-linejoin", "stroke-linecap", "opacity", "fill-opacity", "stroke-opacity", "transform", "fill-rule"]);

/** 서버 쪽 1차 검사: 허용한 도형 태그와 속성만, 스크립트·링크·스타일 금지. 화면에 넣을 때 클라이언트가 한 번 더 다시 만든다 */
function sanitizeFlag(svg) {
  if (typeof svg !== "string") return "";
  svg = svg.trim();
  if (!svg.startsWith("<svg") || svg.length > 8000) return "";
  if (/script|href|url\(|javascript:|<!|style\s*=|&|\bon[a-z]+\s*=/i.test(svg)) return "";
  for (const m of svg.matchAll(/<\/?\s*([a-zA-Z][\w:-]*)/g)) if (!FLAG_TAGS.has(m[1])) return "";
  for (const m of svg.matchAll(/\s([a-zA-Z][\w:-]*)\s*=/g)) if (!FLAG_ATTRS.has(m[1])) return "";
  return svg;
}

function fallbackFlag(n) {
  const c = n.color || "#338ced";
  const h = parseInt(n.id.slice(1, 3), 16);
  const layouts = [
    `<rect width="60" height="40" fill="${c}"/><rect y="13" width="60" height="14" fill="#f4f1e8"/>`,
    `<rect width="60" height="40" fill="#f4f1e8"/><rect width="20" height="40" fill="${c}"/><circle cx="40" cy="20" r="8" fill="${c}"/>`,
    `<rect width="60" height="40" fill="${c}"/><path d="M0 0L60 40M60 0L0 40" stroke="#f4f1e8" stroke-width="6"/>`,
    `<rect width="60" height="40" fill="${c}"/><circle cx="30" cy="20" r="10" fill="none" stroke="#f4f1e8" stroke-width="3"/>`,
  ];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 40">${layouts[h % layouts.length]}</svg>`;
}

/** 나라 국기를 AI가 디자인한다. description이 비면 나라 정보만 보고 알아서 */
const FLAG_JOBS = new Set(); // 국기를 그리는 중인 나라 id
async function makeFlag(room, n, description = "") {
  if (FLAG_JOBS.has(n.id)) return;
  FLAG_JOBS.add(n.id);
  pushState(room);
  const gen = { aborted: false, current: null, model: MODELS[room.settings.model] ? room.settings.model : DEFAULT_SETTINGS.model, abort() {} };
  let svg = "";
  try {
    const result = await runStream(gen, {
      system: [
        "당신은 가상의 나라를 위한 국기 디자이너입니다. 요청에 맞는 국기를 SVG 코드 하나로만 답합니다.",
        "## 형식 (반드시 지킬 것)",
        '- <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 40"> 로 시작해 </svg> 로 끝나는 코드만 출력하세요. 설명이나 코드 블록 표시 없이.',
        "- 쓸 수 있는 요소: g, rect, circle, ellipse, path, polygon, polyline, line. 글자(text), 이미지, 스타일(style), 링크, 그라데이션, 필터는 쓰지 마세요.",
        "- 쓸 수 있는 속성: x y width height cx cy r rx ry d points x1 y1 x2 y2 fill stroke stroke-width stroke-linejoin stroke-linecap opacity fill-opacity stroke-opacity transform fill-rule",
        "- 색은 #rrggbb로. 3~4가지 색, 멀리서도 알아볼 수 있게 단순하고 대담하게. 전체 크기 60×40을 꽉 채우세요.",
        "- 상징은 나라의 이름, 체제, 종족, 특산물, 세계관에서 자유롭게 떠올리세요.",
      ].join("\n"),
      messages: [
        {
          role: "user",
          content: `나라: 「${n.name}」 / 통치자 ${n.ruler || "?"} / 종족 ${n.race || "?"} / 체제 ${n.government || "?"} / 지도 색 ${n.color}\n시대: ${ERAS[room.settings.era].label}${room.settings.systemPrompt.trim() ? `\n세계관: ${room.settings.systemPrompt.trim().slice(0, 600)}` : ""}\n${description ? `국기 요청: ${description}` : "국기 요청: (없음 — 나라에 어울리게 알아서)"}`,
        },
      ],
      maxTokens: 4000,
      effort: "low",
      mock: fallbackFlag(n).replace("#f4f1e8", "#ffd84d"),
      onText: () => {},
    });
    const m = /<svg[\s\S]*?<\/svg>/i.exec(result.text || "");
    svg = sanitizeFlag(m ? m[0] : "");
  } catch (err) {
    console.error("[국기 실패]", err);
  }
  // 그리는 동안 되돌리기 등으로 나라 객체가 바뀌었을 수 있으니 지금 세계에서 다시 찾는다
  const live = room.world.nations[n.id] || n;
  live.flag = svg || fallbackFlag(live);
  FLAG_JOBS.delete(n.id);
  pushState(room);
}

// ---------------------------------------------------------------- 서신과 조약

function addLetter(room, { from, to, text, treaty }) {
  const letter = { id: shortId("l"), from, to, text: clip(text, 1000).trim(), treaty: TREATIES[treaty] ? treaty : null, status: TREATIES[treaty] ? "pending" : null, at: Date.now() };
  room.letters.push(letter);
  if (room.letters.length > 500) room.letters.shift();
  const fromN = room.world.nations[from];
  const toN = room.world.nations[to];
  // 받는 쪽에 알림 (내용은 받는 사람만)
  const target = memberOfNation(room, to);
  if (target) send(target.ws, { t: "letter_in", from: fromN?.name, treaty: letter.treaty ? TREATIES[letter.treaty] : null });
  if (letter.treaty) systemChat(room, `「${fromN?.name}」이(가) 「${toN?.name}」에 ${TREATIES[letter.treaty]}을(를) 제안했어요.`);
  pushLetters(room);
  markDirty(room);
  return letter;
}

/** 각자 자기 나라가 주고받은 서신만 받는다 */
function pushLetters(room, only) {
  for (const m of only ? [only] : room.members.values()) {
    if (!m.ws) continue;
    const mine = m.nationId ? room.letters.filter((l) => l.from === m.nationId || l.to === m.nationId) : [];
    send(m.ws, { t: "letters", letters: mine.map(({ seenByAi, ...l }) => l) });
  }
}

function setRelation(room, a, b, status) {
  const key = relKey(a, b);
  if (room.world.relations[key] === "war" && status !== "war") endWar(room, a, b);
  if (status === "neutral") delete room.world.relations[key];
  else room.world.relations[key] = status;
}

/** AI 국가 리더가 쓴 명령에서 마지막 '서신 →' 줄을 떼어 낸다 */
function splitAiLetter(text) {
  const m = /^\s*서신\s*→\s*(n[a-f0-9]{8})\s*[:：]\s*(.+)$/m.exec(text || "");
  if (!m) return { order: text || "", letter: null };
  return { order: (text.slice(0, m.index) + text.slice(m.index + m[0].length)).trim(), letter: { to: m[1], text: m[2].trim() } };
}
function mockAiLetter(room, n) {
  const target = aliveNations(room).find((x) => !x.ai);
  return target && turnCount(room) === 0 ? `\n서신 → ${target.id}: 우리 「${n.name}」은 귀국과 평화롭게 지내길 바라오.` : "";
}

/** 진행자에게: AI 국가가 받은, 아직 결론 나지 않은 조약 제안 */
function aiProposalsText(room) {
  const items = room.letters.filter((l) => l.treaty && l.status === "pending" && room.world.nations[l.to]?.ai);
  if (!items.length) return "";
  return (
    "\n[AI 국가에 온 조약 제안] 그 AI 국가의 이번 턴 명령을 보고 받아들였으면 relation_changes에 반영하세요.\n" +
    items.map((l) => `- 「${room.world.nations[l.from]?.name}」(id=${l.from}) → 「${room.world.nations[l.to]?.name}」(id=${l.to}): ${TREATIES[l.treaty]}`).join("\n")
  );
}
function resolveAiProposals(room, changes) {
  for (const l of room.letters) {
    if (!l.treaty || l.status !== "pending" || !room.world.nations[l.to]?.ai) continue;
    const now = room.world.relations[relKey(l.from, l.to)] || "neutral";
    l.status = now === l.treaty ? "accepted" : "declined";
    if (l.status === "declined") changes.push({ kind: "relation", status: "declined", text: `「${room.world.nations[l.to]?.name}」이(가) 「${room.world.nations[l.from]?.name}」의 ${TREATIES[l.treaty]} 제안을 거절했다` });
  }
}

// ---------------------------------------------------------------- 재상 (나만 보는 AI 참모)

async function advise(room, member, question) {
  const n = member.nationId ? room.world.nations[member.nationId] : null;
  if (!n) return send(member.ws, { t: "error", text: "나라를 세운 뒤에 재상에게 물을 수 있어요." });
  if (member.advising) return send(member.ws, { t: "error", text: "재상이 앞 질문에 답하는 중이에요." });
  member.advising = true;
  const id = shortId("q");
  send(member.ws, { t: "advice_start", id, question });
  const gen = { aborted: false, current: null, model: MODELS[room.settings.model] ? room.settings.model : DEFAULT_SETTINGS.model, abort() {} };
  const recent = room.log.filter((e) => e.type === "turn").slice(-3).map((t) => `[${t.date}] ${t.story.slice(0, 1200)}`).join("\n\n");
  const past = (member.adviceLog || []).slice(-3).flatMap((q) => [{ role: "user", content: q.q }, { role: "assistant", content: q.a }]);
  let text = "";
  try {
    const result = await runStream(gen, {
      system: [
        `당신은 국가 운영 시뮬레이션 '파티챗'에서 「${n.name}」의 재상입니다. 통치자 ${n.ruler}에게만 은밀히 조언합니다. 다른 나라는 이 대화를 보지 못합니다.`,
        settingBlock(room),
        `## 지금 세계\n${worldSnapshot(room)}`,
        recent ? `## 최근 연대기\n${recent}` : "",
        [
          "## 답하는 법",
          "- 나라의 능력치, 국고, 전력, 맞닿은 땅, 외교 관계를 근거로 구체적으로 조언하세요. 숫자를 들어 설명하면 좋습니다.",
          "- 위험과 기회를 솔직하게 말하고, 선택지가 여럿이면 장단점을 짧게 비교하세요.",
          "- 400자 안팎, 존댓말(사극풍 존대도 좋음)로 답하세요. 목록은 짧게.",
          "- 마지막 줄에 바로 낼 수 있는 명령 한 문장을 `추천 명령: ...` 형식으로 쓰세요. 영토를 언급하면 이름과 id를 괄호로(예: 몽골(MNG)).",
        ].join("\n"),
      ].filter(Boolean).join("\n\n"),
      messages: [...past, { role: "user", content: question }],
      maxTokens: 6000,
      effort: "low",
      mock: `(테스트) 전하, 지금 국고는 ${fmt(n.treasury)}이고 전력은 ${fmt(n.military)}입니다. 맞닿은 땅 가운데 주인 없는 곳부터 개척하시는 것이 안전하옵니다.\n추천 명령: 국경의 빈 땅에 정착민을 보내 개척한다.`,
      onText: (d) => send(member.ws, { t: "advice_delta", id, text: d }),
    });
    text = result.refused ? "그 일에 대해서는 말씀드리기 어렵사옵니다." : result.text.trim();
    (member.adviceLog ||= []).push({ q: question, a: text });
    if (member.adviceLog.length > 6) member.adviceLog.shift();
    send(member.ws, { t: "advice_end", id, text });
  } catch (err) {
    console.error("[재상 실패]", err);
    send(member.ws, { t: "advice_end", id, text, error: describeError(err) });
  } finally {
    member.advising = false;
  }
}

function describeError(err) {
  if (err instanceof Anthropic.AuthenticationError) return "API 키가 올바르지 않아요. 서버의 ANTHROPIC_API_KEY를 확인해 주세요.";
  if (err instanceof Anthropic.PermissionDeniedError) return "이 API 키로는 선택한 모델을 쓸 수 없어요.";
  if (err instanceof Anthropic.NotFoundError) return "선택한 모델을 찾을 수 없어요. 다른 모델을 골라 주세요.";
  if (err instanceof Anthropic.RateLimitError) return "요청이 너무 많거나 크레딧이 부족해요. 잠시 후 다시 시도해 주세요.";
  if (err instanceof Anthropic.BadRequestError) return `요청 오류: ${err.message}`;
  if (err instanceof Anthropic.InternalServerError) return "AI 서버가 혼잡해요. 잠시 후 다시 시도해 주세요.";
  if (err instanceof Anthropic.APIConnectionError) return "AI 서버에 연결하지 못했어요.";
  if (err instanceof Anthropic.APIError) return `AI 오류 (${err.status ?? "?"}): ${err.message}`;
  return "알 수 없는 오류가 발생했어요.";
}

function maybeAutoAdvance(room) {
  if (room.generating || room.settings.mode !== "all") return;
  const players = connectedMembers(room).filter((m) => m.nationId && room.world.nations[m.nationId]?.alive);
  if (players.length === 0) return;
  const allIn = players.every((m) => m.draft !== null);
  const someoneActed = players.some((m) => m.draft !== "") || aliveNations(room).some((n) => n.ai);
  if (allIn && someoneActed) generate(room, "turn");
}

// ---------------------------------------------------------------- 주사위

function rollDice(expr) {
  const m = /^(\d{0,2})d(\d{1,4})([+-]\d{1,4})?$/i.exec(String(expr || "d20").replace(/\s+/g, ""));
  if (!m) return null;
  const count = Math.min(Math.max(Number(m[1] || 1), 1), 20);
  const sides = Math.min(Math.max(Number(m[2]), 2), 1000);
  const mod = Number(m[3] || 0);
  const rolls = Array.from({ length: count }, () => crypto.randomInt(1, sides + 1));
  const total = rolls.reduce((a, b) => a + b, 0) + mod;
  const label = `${count > 1 ? count : ""}d${sides}${mod ? (mod > 0 ? "+" : "") + mod : ""}`;
  const detail = count > 1 || mod ? ` (${rolls.join("+")}${mod ? (mod > 0 ? "+" : "") + mod : ""})` : "";
  return { label, total, max: count * sides + mod, text: `[주사위 ${label}: ${total}${detail}]` };
}

// ---------------------------------------------------------------- 설정

function sanitizeColor(c, fallback) {
  return typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c) ? c.toLowerCase() : fallback;
}

function sanitizeAiNations(list, current) {
  if (!Array.isArray(list)) return current;
  const out = [];
  for (const a of list.slice(0, LIMITS.aiNations)) {
    const name = oneLine(a?.name, LIMITS.nation);
    if (!name) continue;
    out.push({
      id: typeof a.id === "string" && /^a[a-f0-9]{8}$/.test(a.id) ? a.id : shortId("a"),
      name,
      ruler: oneLine(a.ruler, LIMITS.field) || "이름 없는 군주",
      race: oneLine(a.race, LIMITS.field),
      government: oneLine(a.government, LIMITS.field),
      persona: clip(a.persona, LIMITS.persona).trim(),
      focus: FOCUS[a.focus] ? a.focus : "balanced",
      color: sanitizeColor(a.color, ""),
      start: TERR.has(a.start) ? a.start : "",
    });
  }
  return out;
}

function sanitizeSettings(input, current) {
  const s = { ...current };
  if (typeof input.title === "string") s.title = oneLine(input.title, LIMITS.title) || DEFAULT_SETTINGS.title;
  if (typeof input.systemPrompt === "string") s.systemPrompt = clip(input.systemPrompt, LIMITS.systemPrompt);
  if (typeof input.opening === "string") s.opening = clip(input.opening, LIMITS.opening);
  if (typeof input.memo === "string") s.memo = clip(input.memo, LIMITS.memo);
  if (ERAS[input.era]) s.era = input.era;
  if (input.startYear !== undefined) s.startYear = clampInt(input.startYear, -5000, 5000, s.startYear);
  if (UNITS[input.unit]) s.unit = input.unit;
  if (MODELS[input.model]) s.model = input.model;
  if (LENGTHS[input.length]) s.length = input.length;
  if (EFFORTS[input.effort]) s.effort = input.effort;
  if (input.mode === "all" || input.mode === "host") s.mode = input.mode;
  if (input.maxPlayers !== undefined) s.maxPlayers = clampInt(input.maxPlayers, 1, LIMITS.players, s.maxPlayers);
  if (input.historyTurns !== undefined) s.historyTurns = clampInt(input.historyTurns, 0, 500, s.historyTurns);
  if ("aiNations" in input) s.aiNations = sanitizeAiNations(input.aiNations, current.aiNations);
  return s;
}

function applyPreset(room, presetKey) {
  const p = PRESETS[presetKey];
  if (!p) return;
  room.settings.maxPlayers = p.maxPlayers;
  room.settings.title = p.title;
  const picks = [...AI_TEMPLATES].sort(() => Math.random() - 0.5).slice(0, p.ai);
  room.settings.aiNations = picks.map((a) => ({ id: shortId("a"), ...a, color: "", start: "" }));
  syncAiNations(room);
}

function syncOpening(room) {
  const idx = room.log.findIndex((e) => e.type === "opening");
  const text = room.settings.opening.trim();
  if (idx >= 0 && room.log.length > 1) {
    room.log[idx].text = text || room.log[idx].text;
    return;
  }
  room.log = room.log.filter((e) => e.type !== "opening");
  if (text) room.log.unshift({ type: "opening", text });
}

function resetWorld(room) {
  const W = ensureWorld(room.world);
  W.owner = {};
  W.relations = {};
  W.wars = {};
  W.occupied = {};
  W.terr = {};
  W.paper = "";
  for (const n of nationsOf(room)) {
    Object.assign(n, { stats: { ...n.start.stats }, population: n.start.population, treasury: n.start.treasury, military: n.start.military, influence: n.start.influence, alive: true });
    if (n.start.territory) W.owner[n.start.territory] = n.id;
  }
}

function sanitizeNationInput(raw, n, { host }) {
  if (typeof raw.name === "string" && oneLine(raw.name, LIMITS.nation)) n.name = oneLine(raw.name, LIMITS.nation);
  for (const k of ["ruler", "race", "government", "capital"]) if (typeof raw[k] === "string") n[k] = oneLine(raw[k], LIMITS.field);
  if (raw.color) n.color = sanitizeColor(raw.color, n.color);
  if (!host) return;
  for (const k of STAT_KEYS) if (raw.stats?.[k] !== undefined) n.stats[k] = clampInt(raw.stats[k], 0, 999, n.stats[k]);
  if (raw.population !== undefined) n.population = clampInt(raw.population, 0, 5e9, n.population);
  if (raw.treasury !== undefined) n.treasury = clampInt(raw.treasury, -1e9, 1e9, n.treasury);
  if (raw.military !== undefined) n.military = clampInt(raw.military, 0, 1e7, n.military);
  if (raw.influence !== undefined) n.influence = clampInt(raw.influence, 0, 1e5, n.influence);
}

function sanitizeImportedWorld(world) {
  if (!world || typeof world !== "object" || typeof world.nations !== "object") return null;
  const out = emptyWorld();
  for (const raw of Object.values(world.nations).slice(0, 30)) {
    if (!raw || typeof raw.id !== "string" || !/^n[a-f0-9]{8}$/.test(raw.id)) continue;
    const n = makeNation({ name: oneLine(raw.name, LIMITS.nation) || "이름 없는 나라", focus: raw.focus, color: sanitizeColor(raw.color, NATION_COLORS[0]), ai: raw.ai, aiId: raw.aiId, persona: clip(raw.persona, LIMITS.persona) }, "medieval");
    n.id = raw.id;
    sanitizeNationInput(raw, n, { host: true });
    n.alive = raw.alive !== false;
    if (raw.start && typeof raw.start === "object") {
      n.start = { stats: { ...n.stats, ...(raw.start.stats || {}) }, population: clampInt(raw.start.population, 0, 5e9, n.population), treasury: clampInt(raw.start.treasury, -1e9, 1e9, n.treasury), military: clampInt(raw.start.military, 0, 1e7, n.military), influence: clampInt(raw.start.influence, 0, 1e5, n.influence), territory: TERR.has(raw.start.territory) ? raw.start.territory : null };
    }
    out.nations[n.id] = n;
  }
  for (const [t, nid] of Object.entries(world.owner || {})) if (TERR.has(t) && out.nations[nid]) out.owner[t] = nid;
  for (const [k, v] of Object.entries(world.relations || {})) {
    const [a, b] = String(k).split("|");
    if (out.nations[a] && out.nations[b] && RELATIONS[v]) out.relations[relKey(a, b)] = v;
  }
  for (const w of Object.values(world.wars || {})) {
    if (!w || !out.nations[w.a] || !out.nations[w.b]) continue;
    out.wars[relKey(w.a, w.b)] = { a: w.a, b: w.b, score: clampInt(w.score, -100, 100, 0), goal: oneLine(w.goal, 80), since: clampInt(w.since, 0, 1e5, 0) };
  }
  for (const [t, nid] of Object.entries(world.occupied || {})) if (TERR.has(t) && out.nations[nid] && out.owner[t]) out.occupied[t] = nid;
  for (const [t, f] of Object.entries(world.terr || {})) {
    if (!TERR.has(t) || !f) continue;
    const list = (v, max) => (Array.isArray(v) ? v.map((x) => oneLine(x, 16)).filter(Boolean).slice(0, max) : []);
    out.terr[t] = { goods: list(f.goods, 6), buildings: list(f.buildings, 8), dev: clampInt(f.dev, 0, 10, 0) };
  }
  out.paper = oneLine(world.paper, 20);
  for (const raw of Object.values(world.nations)) if (out.nations[raw?.id]) out.nations[raw.id].flag = sanitizeFlag(raw.flag);
  return out;
}

function sanitizeSnap(snap) {
  if (!snap || typeof snap !== "object" || typeof snap.owner !== "object") return null;
  const owner = {};
  for (const [t, nid] of Object.entries(snap.owner)) if (TERR.has(t) && typeof nid === "string" && /^n[a-f0-9]{8}$/.test(nid)) owner[t] = nid;
  const stats = {};
  for (const [nid, v] of Object.entries(snap.stats || {}).slice(0, 30)) {
    if (/^n[a-f0-9]{8}$/.test(nid) && Array.isArray(v)) stats[nid] = v.slice(0, 4).map((x) => Math.round(Number(x) || 0));
  }
  return { owner, stats };
}

function sanitizeImportedLog(log) {
  if (!Array.isArray(log)) return null;
  const out = [];
  let n = 0;
  for (const e of log.slice(0, 2000)) {
    if (e?.type === "opening" && typeof e.text === "string" && out.length === 0) {
      out.push({ type: "opening", text: clip(e.text, LIMITS.opening) });
    } else if (e?.type === "turn" && typeof e.story === "string") {
      n += 1;
      const inputs = Array.isArray(e.inputs)
        ? e.inputs.slice(0, 20).map((i) => {
            const o = { name: oneLine(i?.name, LIMITS.name) || "?", nation: oneLine(i?.nation, 12), nationName: oneLine(i?.nationName, LIMITS.nation), text: clip(i?.text, LIMITS.action) };
            if (i?.ai) o.ai = true;
            return o;
          })
        : [];
      const changes = Array.isArray(e.changes) ? e.changes.slice(0, 40).map((c) => ({ kind: oneLine(c?.kind, 12), text: oneLine(c?.text, 200), reason: oneLine(c?.reason, 100), nation: oneLine(c?.nation, 12), status: oneLine(c?.status, 12), territory: oneLine(c?.territory, 12) })) : [];
      const entry = { type: "turn", n, date: oneLine(e.date, 30), inputs, story: clip(e.story, 60000), changes, model: oneLine(e.model, 40), at: Number(e.at) || 0, before: null };
      const snap = sanitizeSnap(e.snap);
      if (snap) entry.snap = snap;
      const snap0 = sanitizeSnap(e.snap0);
      if (snap0) entry.snap0 = snap0;
      out.push(entry);
    }
  }
  return out;
}

// ---------------------------------------------------------------- 메시지 처리

function handleMessage(conn, msg) {
  const { room, member } = conn;
  if (!room || !member) return;
  const isHost = room.hostId === member.id;
  const hostOnly = () => {
    if (!isHost) send(member.ws, { t: "error", text: "방장만 할 수 있어요." });
    return isHost;
  };
  const myNation = member.nationId ? room.world.nations[member.nationId] : null;

  switch (msg.t) {
    case "nation_found": {
      if (room.generating) return send(member.ws, { t: "error", text: "장면을 쓰는 중이에요. 끝나면 다시 해 주세요." });
      if (myNation?.alive) return send(member.ws, { t: "error", text: "이미 다스리는 나라가 있어요." });
      const tid = String(msg.territory || "");
      if (!TERR.has(tid)) return send(member.ws, { t: "error", text: "건국할 땅을 지도에서 골라 주세요." });
      if (room.world.owner[tid]) return send(member.ws, { t: "error", text: "이미 주인이 있는 땅이에요. 빈 땅을 골라 주세요." });
      const name = oneLine(msg.name, LIMITS.nation);
      if (!name) return send(member.ws, { t: "error", text: "나라 이름을 적어 주세요." });
      const n = makeNation(
        {
          name,
          ruler: oneLine(msg.ruler, LIMITS.field) || member.name,
          race: oneLine(msg.race, LIMITS.field) || "인간",
          government: oneLine(msg.government, LIMITS.field) || "왕정",
          capital: oneLine(msg.capital, LIMITS.field) || terrName(tid),
          focus: msg.focus,
          color: sanitizeColor(msg.color, freeColor(room)),
        },
        room.settings.era,
      );
      placeNation(room, n, tid);
      member.nationId = n.id;
      makeFlag(room, n, oneLine(msg.flag, 200));
      member.draft = null;
      notice(room, `${member.name}님이 ${terrName(tid)}에 「${n.name}」을(를) 세웠어요.`);
      pushState(room);
      pushLetters(room, member);
      return;
    }
    case "nation_edit": {
      const target = room.world.nations[msg.id];
      if (!target) return;
      if (!isHost && target.id !== member.nationId) return send(member.ws, { t: "error", text: "내 나라만 고칠 수 있어요." });
      sanitizeNationInput(msg.nation || {}, target, { host: isHost });
      if (target.ai) {
        const a = room.settings.aiNations.find((x) => x.id === target.aiId);
        if (a) Object.assign(a, { name: target.name, ruler: target.ruler, race: target.race, government: target.government, color: target.color });
      }
      pushState(room);
      return;
    }
    case "territory_set": {
      if (!hostOnly() || room.generating) return;
      const tid = String(msg.territory || "");
      if (!TERR.has(tid)) return;
      if (msg.owner && room.world.nations[msg.owner]) room.world.owner[tid] = msg.owner;
      else delete room.world.owner[tid];
      const owner = room.world.nations[room.world.owner[tid]];
      notice(room, `방장이 ${terrName(tid)}의 주인을 ${owner ? `「${owner.name}」` : "없음"}으로 바꿨어요.`);
      pushState(room);
      return;
    }
    case "submit": {
      if (room.generating) return send(member.ws, { t: "error", text: "장면을 쓰는 중이에요. 끝나면 내 주세요." });
      if (!myNation?.alive) return send(member.ws, { t: "error", text: "먼저 지도에서 땅을 골라 나라를 세워 주세요." });
      const text = clip(msg.text, LIMITS.action).trim();
      if (!text) return;
      member.draft = text;
      pushState(room);
      maybeAutoAdvance(room);
      return;
    }
    case "pass": {
      if (room.generating || !myNation?.alive) return;
      member.draft = "";
      pushState(room);
      maybeAutoAdvance(room);
      return;
    }
    case "unsubmit": {
      if (room.generating) return;
      member.draft = null;
      pushState(room);
      return;
    }
    case "profile": {
      const name = oneLine(msg.name, LIMITS.name);
      if (name) member.name = name;
      if (typeof msg.persona === "string") member.persona = clip(msg.persona, LIMITS.persona).trim();
      pushState(room);
      return;
    }
    case "ooc": {
      const text = oneLine(msg.text, LIMITS.ooc);
      if (!text) return;
      const entry = { name: member.name, text, at: Date.now() };
      room.ooc.push(entry);
      if (room.ooc.length > 200) room.ooc.shift();
      broadcast(room, { t: "ooc", entry });
      markDirty(room);
      return;
    }
    case "roll": {
      const r = rollDice(msg.expr);
      if (!r) return send(member.ws, { t: "error", text: "주사위는 d20, 2d6, 1d100+3처럼 적어 주세요." });
      systemChat(room, `${member.name}님의 주사위 ${r.label} → ${r.total}`);
      send(member.ws, { t: "roll_result", text: r.text, total: r.total, max: r.max });
      return;
    }
    case "memoAdd": {
      if (!hostOnly()) return;
      const text = oneLine(msg.text, 300);
      if (!text) return;
      const memo = room.settings.memo.trim();
      room.settings.memo = clip((memo ? memo + "\n" : "") + "- " + text, LIMITS.memo);
      notice(room, `기억 메모에 추가했어요: ${text}`);
      pushState(room);
      return;
    }
    case "advance": {
      if (!hostOnly() || room.generating) return;
      generate(room, "turn");
      return;
    }
    case "regen": {
      if (!hostOnly() || room.generating) return;
      const last = room.log.at(-1);
      if (!last?.before) return send(member.ws, { t: "error", text: "불러온 기록의 턴은 다시 쓸 수 없어요." });
      generate(room, "regen");
      return;
    }
    case "stop": {
      if (!hostOnly() || !room.generating) return;
      room.generating.abort();
      return;
    }
    case "undo": {
      if (!hostOnly() || room.generating) return;
      const last = room.log.at(-1);
      if (!last || last.type !== "turn") return;
      if (!last.before) return send(member.ws, { t: "error", text: "불러온 기록의 턴은 되돌릴 수 없어요." });
      room.log.pop();
      room.world = deepCopy(last.before);
      for (const input of last.inputs) {
        if (input.ai) continue;
        const m = [...room.members.values()].find((x) => x.nationId === input.nation);
        if (m) m.draft = input.text || null;
      }
      notice(room, `방장이 ${last.n}턴을 되돌렸어요. 세계 상태도 그 전으로 돌아갔어요.`);
      pushLog(room);
      pushState(room);
      return;
    }
    case "editStory": {
      if (!hostOnly() || room.generating) return;
      const entry = room.log.find((e) => (msg.n === 0 ? e.type === "opening" : e.type === "turn" && e.n === msg.n));
      const text = clip(msg.text, 60000).trim();
      if (!entry || !text) return;
      if (entry.type === "opening") entry.text = text;
      else entry.story = text;
      pushLog(room);
      return;
    }
    case "reset": {
      if (!hostOnly() || room.generating) return;
      room.log = [];
      room.letters = [];
      resetWorld(room);
      pushLetters(room);
      for (const m of room.members.values()) m.draft = null;
      syncOpening(room);
      notice(room, "방장이 처음부터 다시 시작했어요. 나라들은 건국 당시로 돌아갔어요.");
      pushLog(room);
      pushState(room);
      return;
    }
    case "settings": {
      if (!hostOnly() || typeof msg.settings !== "object" || !msg.settings) return;
      room.settings = sanitizeSettings(msg.settings, room.settings);
      syncAiNations(room);
      syncOpening(room);
      notice(room, "방장이 설정을 바꿨어요.");
      pushLog(room);
      pushState(room);
      return;
    }
    case "import": {
      if (!hostOnly() || room.generating) return;
      const log = sanitizeImportedLog(msg.data?.log);
      if (!log) return send(member.ws, { t: "error", text: "불러올 수 없는 파일이에요." });
      if (msg.data?.settings && typeof msg.data.settings === "object") room.settings = sanitizeSettings(msg.data.settings, room.settings);
      const world = sanitizeImportedWorld(msg.data?.world);
      if (world) {
        room.world = world;
        // 같은 이름의 사람에게 원래 나라를 다시 맡긴다
        for (const m of room.members.values()) {
          if (m.nationId && room.world.nations[m.nationId]) continue;
          m.nationId = null;
        }
      }
      room.log = log;
      if (!log.some((e) => e.type === "opening")) syncOpening(room);
      for (const m of room.members.values()) m.draft = null;
      notice(room, "방장이 저장된 세계를 불러왔어요.");
      pushLog(room);
      pushState(room);
      return;
    }
    case "flag_make": {
      const target = room.world.nations[msg.id];
      if (!target) return;
      if (!isHost && target.id !== member.nationId) return send(member.ws, { t: "error", text: "내 나라 국기만 바꿀 수 있어요." });
      if (FLAG_JOBS.has(target.id)) return send(member.ws, { t: "error", text: "국기를 그리는 중이에요." });
      makeFlag(room, target, oneLine(msg.description, 200));
      return;
    }
    case "letter": {
      if (!myNation?.alive) return send(member.ws, { t: "error", text: "먼저 나라를 세워 주세요." });
      const to = room.world.nations[msg.to];
      if (!to || !to.alive || to.id === myNation.id) return;
      const text = clip(msg.text, 1000).trim();
      if (!text && !TREATIES[msg.treaty]) return;
      if (TREATIES[msg.treaty] && (room.world.relations[relKey(myNation.id, to.id)] || "neutral") === msg.treaty) {
        return send(member.ws, { t: "error", text: `이미 「${to.name}」과(와) ${TREATIES[msg.treaty]} 관계예요.` });
      }
      addLetter(room, { from: myNation.id, to: to.id, text, treaty: msg.treaty });
      return;
    }
    case "letter_reply": {
      const l = room.letters.find((x) => x.id === msg.id);
      if (!l || l.to !== member.nationId || l.status !== "pending") return;
      const a = room.world.nations[l.from];
      const b = room.world.nations[l.to];
      if (!a?.alive || !b?.alive) return;
      l.status = msg.accept ? "accepted" : "declined";
      if (msg.accept) {
        setRelation(room, l.from, l.to, l.treaty);
        notice(room, `「${a.name}」과(와) 「${b.name}」이(가) ${TREATIES[l.treaty]}을(를) 맺었어요.`);
      } else systemChat(room, `「${b.name}」이(가) 「${a.name}」의 ${TREATIES[l.treaty]} 제안을 거절했어요.`);
      pushState(room);
      pushLetters(room);
      return;
    }
    case "advise": {
      const q = clip(msg.question, 500).trim();
      if (q) advise(room, member, q);
      return;
    }
    case "export": {
      const data = { app: "party-chat", version: 3, exportedAt: new Date().toISOString(), settings: room.settings, world: room.world, log: room.log.map(({ before, ...e }) => e) };
      send(member.ws, { t: "export_data", purpose: msg.purpose === "download" ? "download" : "backup", data });
      return;
    }
    case "claim": {
      // 불러온 세계에서 주인 없는 플레이어 나라를 맡는다
      const target = room.world.nations[msg.id];
      if (!target || target.ai || !target.alive) return;
      if ([...room.members.values()].some((m) => m.nationId === target.id && m !== member)) return send(member.ws, { t: "error", text: "다른 사람이 다스리고 있는 나라예요." });
      member.nationId = target.id;
      notice(room, `${member.name}님이 「${target.name}」을(를) 맡았어요.`);
      pushState(room);
      pushLetters(room, member);
      return;
    }
    case "kick": {
      if (!hostOnly()) return;
      const target = room.members.get(msg.id);
      if (!target || target.id === member.id) return;
      room.banned.add(target.token);
      send(target.ws, { t: "kicked" });
      target.ws?.close();
      removeMember(room, target, "강퇴되었어요.");
      return;
    }
    case "transfer": {
      if (!hostOnly()) return;
      const target = room.members.get(msg.id);
      if (!target || !target.connected) return;
      room.hostId = target.id;
      notice(room, `${target.name}님이 새 방장이 되었어요.`);
      pushState(room);
      return;
    }
  }
}

async function handleJoin(conn, ws, msg) {
  if (ACCESS_PASSWORD && !safeEqual(msg.access ?? "", ACCESS_PASSWORD)) {
    return send(ws, { t: "join_error", text: "입장 비밀번호가 틀렸어요.", field: "access" });
  }
  const password = typeof msg.room === "string" ? msg.room.trim() : "";
  if (password.length < 4 || password.length > LIMITS.roomPassword) {
    return send(ws, { t: "join_error", text: "방 코드는 4~64자로 입력해 주세요.", field: "room" });
  }
  const name = oneLine(msg.name, LIMITS.name);
  if (!name) return send(ws, { t: "join_error", text: "닉네임을 입력해 주세요.", field: "name" });
  const token = typeof msg.token === "string" && /^[a-f0-9]{32}$/.test(msg.token) ? msg.token : null;
  if (!token) return send(ws, { t: "join_error", text: "잘못된 접속 정보예요. 새로고침해 주세요." });

  const room = await getOrCreateRoom(password);
  if (ws.readyState !== 1) return;
  if (room.banned.has(token)) return send(ws, { t: "join_error", text: "이 방에서 강퇴되어 들어갈 수 없어요." });

  const created = room.fresh;
  if (room.fresh) {
    room.fresh = false;
    applyPreset(room, msg.preset);
  }

  let member = [...room.members.values()].find((m) => m.token === token);
  if (member) {
    clearTimeout(member.leaveTimer);
    if (member.ws && member.ws !== ws) {
      send(member.ws, { t: "replaced" });
      member.ws.close();
    }
    member.ws = ws;
    member.connected = true;
    member.name = name;
    if (typeof msg.persona === "string") member.persona = clip(msg.persona, LIMITS.persona).trim();
  } else {
    if (room.members.size >= room.settings.maxPlayers) {
      const text = room.settings.maxPlayers === 1 ? "혼자 하는 방이라 들어갈 수 없어요." : `방이 가득 찼어요. (사람 최대 ${room.settings.maxPlayers}명)`;
      return send(ws, { t: "join_error", text });
    }
    member = {
      id: crypto.randomUUID(), token, name, persona: clip(msg.persona, LIMITS.persona).trim(),
      ws, connected: true, draft: null, joinedAt: Date.now(), leaveTimer: null, nationId: null,
    };
    // 예전에 같은 기기로 세운 나라가 남아 있으면 다시 맡는다
    const prev = room.pastNations[token];
    if (prev && room.world.nations[prev] && !memberOfNation(room, prev)) member.nationId = prev;
    room.members.set(member.id, member);
    room.emptySince = null;
    notice(room, `${member.name}님이 들어왔어요.`);
  }
  conn.room = room;
  conn.member = member;
  assignHostIfNeeded(room);
  send(ws, { t: "joined", roomKey: room.key.slice(0, 16), isNewRoom: room.log.length === 0, created });
  send(ws, { t: "log", log: room.log.map(({ before, ...e }) => e) });
  send(ws, { t: "ooc_history", entries: room.ooc.slice(-50) });
  if (room.generating) send(ws, { t: "gen_start", kind: room.generating.kind, inputs: room.generating.inputs, resumed: true });
  pushState(room);
  send(ws, { t: "borders", borders: nationBorders(room) });
  pushLetters(room, member);
}

function handleClose(conn, ws) {
  const { room, member } = conn;
  if (!room || !member || member.ws !== ws) return;
  member.connected = false;
  member.ws = null;
  pushState(room);
  maybeAutoAdvance(room);
  member.leaveTimer = setTimeout(() => {
    if (!member.connected && room.members.get(member.id) === member) {
      // 나간 사람의 나라는 남겨 두고, 같은 기기로 돌아오면 다시 맡긴다
      if (member.nationId) room.pastNations[member.token] = member.nationId;
      removeMember(room, member, "나갔어요.");
    }
  }, RECONNECT_GRACE_MS);
}

// ---------------------------------------------------------------- 서버

const app = express();
app.disable("x-powered-by");
app.use(compression());
app.get("/healthz", (_req, res) => res.send("ok"));
app.get("/config", (_req, res) => res.json({ needsAccess: Boolean(ACCESS_PASSWORD), mock: MOCK_AI, storage: { kind: storageStatus.kind, ok: storageStatus.ok } }));
app.get("/world.json", (req, res) => {
  res.set("ETag", WORLD_ETAG);
  res.set("Cache-Control", "public, max-age=86400");
  if (req.headers["if-none-match"] === WORLD_ETAG) return res.status(304).end();
  res.type("application/json").send(WORLD_JSON);
});
// 미리보기용: 영토 목록을 합친 국경선
app.get("/border", (req, res) => {
  const ids = String(req.query.ids || "").split(",").filter((id) => TERR.has(id)).slice(0, 40).sort();
  const key = ids.join(",");
  if (!borderCache.has(key)) borderCache.set(key, ids.length ? borderPath(ids) : "");
  res.set("Cache-Control", "public, max-age=86400");
  res.json({ d: borderCache.get(key) });
});
app.use("/fonts/pretendard", express.static(path.join(here, "node_modules/pretendard/dist/web/variable"), { maxAge: "30d", immutable: true }));
app.use(express.static(path.join(here, "public"), { extensions: ["html"] }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws", maxPayload: 2 * 1024 * 1024 });

wss.on("connection", (ws) => {
  const conn = { room: null, member: null, joinAttempts: 0, msgTimes: [] };
  ws.isAlive = true;
  ws.on("pong", () => (ws.isAlive = true));
  ws.on("message", (raw) => {
    const now = Date.now();
    conn.msgTimes = conn.msgTimes.filter((t) => now - t < 10000);
    conn.msgTimes.push(now);
    if (conn.msgTimes.length > 40) return;
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    if (msg.t === "join") {
      if (conn.member) return;
      conn.joinAttempts += 1;
      if (conn.joinAttempts > 10) {
        send(ws, { t: "join_error", text: "시도 횟수가 너무 많아요. 새로고침 후 다시 시도해 주세요." });
        return ws.close();
      }
      return handleJoin(conn, ws, msg).catch((err) => {
        console.error("[입장 실패]", err);
        send(ws, { t: "join_error", text: "방을 여는 중에 문제가 생겼어요. 다시 시도해 주세요." });
      });
    }
    if (msg.t === "ping") return send(ws, { t: "pong" });
    handleMessage(conn, msg);
  });
  ws.on("close", () => handleClose(conn, ws));
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000).unref();

server.listen(PORT, () => {
  console.log(`파티챗 서버 실행 중: http://localhost:${PORT}${MOCK_AI ? " (테스트 모드: 실제 AI 호출 안 함)" : ""}`);
});
