// 세계 지도 영토 만들기: Natural Earth 국가 경계(world-atlas 50m)를 바탕으로
// 큰 나라는 지역으로 나누고, 작은 속령은 합치거나 빼고, 메르카토르로 투영해 SVG 경로로 만든다.
import { createRequire } from "node:module";
import { feature } from "topojson-client";
import { geoMercator, geoPath, geoArea, geoCentroid, geoGraticule } from "d3-geo";
import polygonClipping from "polygon-clipping";

const require = createRequire(import.meta.url);
const atlas = require("world-atlas/countries-50m.json");
const landAtlas = require("world-atlas/land-50m.json");
const isoCountries = require("i18n-iso-countries");

// 지도에 쓰는 한국어 이름 (ISO 3166-1 alpha-3)
const KO = {
  AFG: "아프가니스탄", AGO: "앙골라", ALB: "알바니아", ARE: "아랍에미리트", ARG: "아르헨티나", ARM: "아르메니아",
  ATG: "앤티가 바부다", AUS: "호주", AUT: "오스트리아", AZE: "아제르바이잔", BDI: "부룬디", BEL: "벨기에", BEN: "베냉",
  BFA: "부르키나파소", BGD: "방글라데시", BGR: "불가리아", BHR: "바레인", BHS: "바하마", BIH: "보스니아",
  BLR: "벨라루스", BLZ: "벨리즈", BOL: "볼리비아", BRA: "브라질", BRB: "바베이도스", BRN: "브루나이", BTN: "부탄",
  BWA: "보츠와나", CAF: "중앙아프리카", CAN: "캐나다", CHE: "스위스", CHL: "칠레", CHN: "중국", CIV: "코트디부아르",
  CMR: "카메룬", COD: "콩고 민주공화국", COG: "콩고", COL: "콜롬비아", COM: "코모로", CPV: "카보베르데",
  CRI: "코스타리카", CUB: "쿠바", CYP: "키프로스", CZE: "체코", DEU: "독일", DJI: "지부티", DMA: "도미니카",
  DNK: "덴마크", DOM: "도미니카 공화국", DZA: "알제리", ECU: "에콰도르", EGY: "이집트", ERI: "에리트레아",
  ESH: "서사하라", ESP: "스페인", EST: "에스토니아", ETH: "에티오피아", FIN: "핀란드", FJI: "피지", FRA: "프랑스",
  FSM: "미크로네시아", GAB: "가봉", GBR: "영국", GEO: "조지아", GHA: "가나", GIN: "기니", GMB: "감비아",
  GNB: "기니비사우", GNQ: "적도 기니", GRC: "그리스", GRD: "그레나다", GRL: "그린란드", GTM: "과테말라",
  GUY: "가이아나", HND: "온두라스", HRV: "크로아티아", HTI: "아이티", HUN: "헝가리", IDN: "인도네시아", IND: "인도",
  IRL: "아일랜드", IRN: "이란", IRQ: "이라크", ISL: "아이슬란드", ISR: "이스라엘", ITA: "이탈리아", JAM: "자메이카",
  JOR: "요르단", JPN: "일본", KAZ: "카자흐스탄", KEN: "케냐", KGZ: "키르기스스탄", KHM: "캄보디아", KIR: "키리바시",
  KNA: "세인트키츠 네비스", KOR: "한국", KWT: "쿠웨이트", LAO: "라오스", LBN: "레바논", LBR: "라이베리아",
  LBY: "리비아", LCA: "세인트루시아", LKA: "스리랑카", LSO: "레소토", LTU: "리투아니아", LUX: "룩셈부르크",
  LVA: "라트비아", MAR: "모로코", MDA: "몰도바", MDG: "마다가스카르", MDV: "몰디브", MEX: "멕시코", MHL: "마셜 제도",
  MKD: "북마케도니아", MLI: "말리", MLT: "몰타", MMR: "미얀마", MNE: "몬테네그로", MNG: "몽골", MOZ: "모잠비크",
  MRT: "모리타니", MUS: "모리셔스", MWI: "말라위", MYS: "말레이시아", NAM: "나미비아", NER: "니제르", NGA: "나이지리아",
  NIC: "니카라과", NLD: "네덜란드", NOR: "노르웨이", NPL: "네팔", NRU: "나우루", NZL: "뉴질랜드", OMN: "오만",
  PAK: "파키스탄", PAN: "파나마", PER: "페루", PHL: "필리핀", PLW: "팔라우", PNG: "파푸아뉴기니", POL: "폴란드",
  PRI: "푸에르토리코", PRK: "북한", PRT: "포르투갈", PRY: "파라과이", PSE: "팔레스타인", QAT: "카타르",
  ROU: "루마니아", RUS: "러시아", RWA: "르완다", SAU: "사우디아라비아", SDN: "수단", SEN: "세네갈", SGP: "싱가포르",
  SLB: "솔로몬 제도", SLE: "시에라리온", SLV: "엘살바도르", SMR: "산마리노", SOM: "소말리아", SRB: "세르비아",
  SSD: "남수단", STP: "상투메 프린시페", SUR: "수리남", SVK: "슬로바키아", SVN: "슬로베니아", SWE: "스웨덴",
  SWZ: "에스와티니", SYC: "세이셸", SYR: "시리아", TCD: "차드", TGO: "토고", THA: "태국", TJK: "타지키스탄",
  TKM: "투르크메니스탄", TLS: "동티모르", TON: "통가", TTO: "트리니다드 토바고", TUN: "튀니지", TUR: "튀르키예",
  TWN: "대만", TZA: "탄자니아", UGA: "우간다", UKR: "우크라이나", URY: "우루과이", USA: "미국", UZB: "우즈베키스탄",
  VAT: "바티칸", VCT: "세인트빈센트", VEN: "베네수엘라", VNM: "베트남", VUT: "바누아투", WSM: "사모아", YEM: "예멘",
  ZAF: "남아프리카", ZMB: "잠비아", ZWE: "짐바브웨", AND: "안도라", LIE: "리히텐슈타인", MCO: "모나코",
  KOS: "코소보", SOL: "소말릴란드", NCY: "북키프로스",
};

// 이름 없는 피처 → 직접 붙이는 id
const UNNAMED = { Kosovo: "KOS", Somaliland: "SOL", "N. Cyprus": "NCY", "Siachen Glacier": "IND" };
// 작은 속령은 본국에 합친다
const MERGE = { HKG: "CHN", MAC: "CHN", ALA: "FIN", FRO: "DNK", GRL: "GRL" };
// 지도에서 뺄 것 (남극, 아주 작은 섬 속령)
const DROP = new Set([
  "ATA", "ATF", "HMD", "SGS", "IOT", "SHN", "PCN", "AIA", "CYM", "BMU", "VGB", "TCA", "MSR", "JEY", "GGY", "IMN",
  "SPM", "WLF", "MAF", "BLM", "PYF", "NCL", "ABW", "CUW", "SXM", "NFK", "ASM", "GUM", "MNP", "VIR", "NIU", "COK",
  "FLK", "Indian Ocean Ter.",
]);

// 큰 나라를 나누는 지역: [id, 이름, [[서경, 동경, 남위, 북위], ...]] (경위도 상자 합집합)
const B = (x0, x1, y0, y1) => [x0, x1, y0, y1];
const REGIONS = {
  RUS: [
    ["RUS-W", "서부 러시아", [B(15, 45, 40, 85)]],
    ["RUS-VU", "볼가·우랄", [B(45, 66, 40, 85)]],
    ["RUS-WS", "서시베리아", [B(66, 90, 40, 85)]],
    ["RUS-CS", "중시베리아", [B(90, 104, 40, 85), B(104, 112, 56, 85)]],
    ["RUS-BK", "바이칼", [B(104, 120, 40, 56)]],
    ["RUS-YK", "야쿠티아", [B(112, 145, 56, 85)]],
    ["RUS-AM", "아무르·연해주", [B(120, 145, 40, 56)]],
    ["RUS-FE", "캄차카·추코트카", [B(145, 200, 40, 85)]],
  ],
  CHN: [
    ["CHN-NE", "만주", [B(117, 136, 40, 55), B(123, 136, 15, 40)]],
    ["CHN-N", "화북", [B(105, 117, 34, 55), B(117, 123, 34, 40)]],
    ["CHN-S", "화남·화중", [B(105, 123, 15, 34)]],
    ["CHN-SW", "쓰촨·윈난", [B(97, 105, 15, 34)]],
    ["CHN-T", "티베트", [B(70, 97, 15, 36.5)]],
    ["CHN-X", "신장·서북", [B(70, 97, 36.5, 55), B(97, 105, 34, 55)]],
  ],
  USA: [
    ["USA-AK", "알래스카", [B(-200, -129, 50, 75)]],
    ["USA-W", "미국 서부", [B(-200, -104, 15, 50), B(-129, -104, 50, 75)]],
    ["USA-C", "미국 중부", [B(-104, -90, 15, 50)]],
    ["USA-S", "미국 남동부", [B(-90, -60, 15, 37)]],
    ["USA-NE", "미국 북동부", [B(-90, -60, 37, 50)]],
  ],
  CAN: [
    ["CAN-N", "캐나다 북부", [B(-142, -50, 60, 85)]],
    ["CAN-BC", "브리티시컬럼비아", [B(-142, -120, 40, 60)]],
    ["CAN-PR", "프레리", [B(-120, -95, 40, 60)]],
    ["CAN-ON", "온타리오", [B(-95, -79.5, 40, 60)]],
    ["CAN-QA", "퀘벡·대서양", [B(-79.5, -50, 40, 60)]],
  ],
  BRA: [
    ["BRA-N", "아마존", [B(-75, -48, -10, 6)]],
    ["BRA-NE", "브라질 북동부", [B(-48, -30, -15, 6)]],
    ["BRA-CW", "브라질 중서부", [B(-75, -48, -20, -10)]],
    ["BRA-SE", "브라질 남동부", [B(-48, -30, -35, -15), B(-75, -48, -35, -20)]],
  ],
  AUS: [
    ["AUS-W", "서오스트레일리아", [B(110, 129, -45, -9)]],
    ["AUS-C", "오스트레일리아 중북부", [B(129, 141, -45, -9)]],
    ["AUS-E", "오스트레일리아 동부", [B(141, 160, -45, -9)]],
  ],
  IND: [
    ["IND-N", "북인도", [B(67, 87, 23, 37)]],
    ["IND-S", "남인도", [B(67, 87, 5, 23)]],
    ["IND-NE", "벵골·아삼", [B(87, 98, 5, 37)]],
  ],
  KAZ: [
    ["KAZ-W", "서카자흐", [B(45, 62, 38, 56)]],
    ["KAZ-E", "동카자흐", [B(62, 88, 38, 56)]],
  ],
  ARG: [
    ["ARG-N", "아르헨티나 북부", [B(-74, -53, -38, -21)]],
    ["ARG-S", "파타고니아", [B(-74, -53, -56, -38)]],
  ],
};

const UNWRAP = {
  RUS: (x) => (x < 0 ? x + 360 : x),
  USA: (x) => (x > 0 ? x - 360 : x),
};

function idOf(f) {
  if (UNNAMED[f.properties.name]) return UNNAMED[f.properties.name];
  return isoCountries.numericToAlpha3(f.id) || f.properties.name;
}

function asMulti(geom) {
  if (geom.type === "Polygon") return [geom.coordinates];
  if (geom.type === "MultiPolygon") return geom.coordinates;
  return [];
}

const KEEP_SMALL = new Set(["SGP", "BHR", "MLT"]);
// 같은 위도에 놓인 긴 변(자른 선)에 점을 채운다. 그래야 투영했을 때 대원 호로 휘지 않고 위도선을 따라간다.
function densify(ring) {
  const out = [ring[0]];
  for (let i = 1; i < ring.length; i++) {
    const [x0, y0] = ring[i - 1];
    const [x1, y1] = ring[i];
    if (Math.abs(y1 - y0) < 1e-9 && Math.abs(x1 - x0) > 0.5) {
      const n = Math.ceil(Math.abs(x1 - x0) / 0.5);
      for (let k = 1; k < n; k++) out.push([x0 + ((x1 - x0) * k) / n, y0]);
    }
    out.push(ring[i]);
  }
  return out;
}

// 상자 변을 0.5°마다 쪼갠다. 그래야 투영했을 때 변이 대원 호로 휘지 않고 위도선을 따라간다.
function boxPoly([x0, x1, y0, y1]) {
  const ring = [];
  const step = 0.5;
  for (let x = x0; x < x1; x += step) ring.push([x, y0]);
  for (let y = y0; y < y1; y += step) ring.push([x1, y]);
  for (let x = x1; x > x0; x -= step) ring.push([x, y1]);
  for (let y = y1; y > y0; y -= step) ring.push([x0, y]);
  ring.push([x0, y0]);
  return [ring];
}

// 나라 경계(여러 영토의 합집합)를 그리기 위해 영토별 경위도 도형과 투영을 기억해 둔다
const GEO = new Map();
let PATH = null;

export function buildWorld() {
  const fc = feature(atlas, atlas.objects.countries);
  /** @type {Map<string, number[][][][]>} id → MultiPolygon 좌표 */
  const shapes = new Map();
  for (const f of fc.features) {
    let id = idOf(f);
    if (DROP.has(id)) continue;
    if (MERGE[id]) id = MERGE[id];
    if (!KO[id]) continue; // 이름이 없는 작은 피처는 뺀다
    const prev = shapes.get(id) || [];
    shapes.set(id, prev.concat(asMulti(f.geometry)));
  }

  const parts = []; // { id, name, coords }
  for (let [id, coords] of shapes) {
    const regions = REGIONS[id];
    if (!regions) {
      parts.push({ id, name: KO[id], coords });
      continue;
    }
    // 날짜변경선을 넘는 나라는 경도를 한쪽으로 펴서 평면 자르기가 지도를 가로지르지 않게 한다
    const unwrap = UNWRAP[id];
    if (unwrap) coords = coords.map((poly) => poly.map((ring) => ring.map(([x, y]) => [unwrap(x), y])));
    for (const [rid, rname, boxes] of regions) {
      let acc = [];
      for (const box of boxes) acc = acc.concat(polygonClipping.intersection(coords, boxPoly(box)));
      // polygon-clipping은 평면 기준(바깥 고리 반시계)으로 돌려주므로, d3 구면 기준(시계)으로 뒤집는다
      acc = acc.map((poly) => poly.map((ring) => densify(ring.slice().reverse())));
      if (acc.length) parts.push({ id: rid, name: rname, coords: acc });
    }
  }

  // 메르카토르: 경도 -180~180을 폭 W에, 위도 83°N~57°S를 높이에 맞춘다
  const W = 2000;
  const scale = W / (2 * Math.PI);
  const yOf = (lat) => scale * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  const top = yOf(83);
  const H = Math.round(top - yOf(-57));
  const projection = geoMercator().scale(scale).translate([W / 2, top]).clipExtent([[0, 0], [W, H]]);
  const path = geoPath(projection).digits(1);

  const territories = [];
  for (const p of parts) {
    const geo = { type: "Feature", properties: {}, geometry: { type: "MultiPolygon", coordinates: p.coords } };
    // 가장 큰 조각의 중심을 이름표 위치로
    let best = null;
    let bestArea = -1;
    for (const poly of p.coords) {
      const g = { type: "Polygon", coordinates: poly };
      const a = geoArea(g);
      if (a > bestArea) {
        bestArea = a;
        best = g;
      }
    }
    const area = Math.round(geoArea(geo) * 6371 * 6371); // km²
    if (area < 1500 && !KEEP_SMALL.has(p.id)) continue; // 아주 작은 나라는 지도에서 뺀다
    const d = path(geo);
    if (!d) continue;
    GEO.set(p.id, p.coords);
    const [lx, ly] = projection(geoCentroid(best));
    territories.push({ id: p.id, name: p.name, d, lx: Math.round(lx), ly: Math.round(ly), area });
  }
  territories.sort((a, b) => a.name.localeCompare(b.name, "ko"));
  PATH = path;
  const nb = computeNeighbors();
  for (const t of territories) t.nb = [...(nb.get(t.id) || [])].sort();
  // 바다에 깔 경위선 (20°마다)
  const graticule = path(geoGraticule().step([20, 20]).extent([[-180, -80], [180.01, 80.01]])());
  // 해안선 물결 띠와 작은 섬들을 그릴 육지 전체 윤곽
  const land = geoPath(projection).digits(0)(feature(landAtlas, landAtlas.objects.land));
  return { w: W, h: H, territories, graticule, land };
}

/**
 * 맞닿은 영토 찾기: 모든 경계선을 0.1°마다 점으로 찍어 0.1° 격자 칸에 넣고,
 * 같은 칸을 여러 번(3칸 이상) 함께 쓰는 영토끼리를 이웃으로 본다. 아주 좁은 해협도 이어진 것으로 친다.
 */
// 짧은 바닷길로 이어진 곳 (섬나라가 고립되지 않게)
const SEA_LINKS = [
  ["GBR", "FRA"], ["GBR", "BEL"], ["GBR", "NLD"], ["IRL", "GBR"], ["ISL", "GBR"], ["ISL", "GRL"], ["GRL", "CAN-N"],
  ["JPN", "KOR"], ["JPN", "RUS-AM"], ["JPN", "PRK"], ["TWN", "CHN-S"], ["PHL", "TWN"], ["PHL", "MYS"], ["PHL", "IDN"],
  ["LKA", "IND-S"], ["MDG", "MOZ"], ["COM", "MDG"], ["MUS", "MDG"], ["NZL", "AUS-E"], ["CUB", "USA-S"], ["CUB", "MEX"],
  ["BHS", "USA-S"], ["BHS", "CUB"], ["JAM", "CUB"], ["PRI", "DOM"], ["TTO", "VEN"], ["MLT", "ITA"], ["MLT", "TUN"],
  ["BHR", "SAU"], ["CPV", "SEN"], ["SLB", "PNG"], ["WSM", "FJI"], ["FJI", "VUT"], ["VUT", "SLB"], ["SGP", "MYS"],
  ["SGP", "IDN"], ["IDN", "MYS"], ["IDN", "AUS-C"], ["CYP", "TUR"], ["DNK", "SWE"], ["DNK", "NOR"], ["EST", "FIN"],
  ["ESP", "MAR"], ["ITA", "TUN"], ["GRC", "TUR"], ["YEM", "DJI"], ["SAU", "EGY"], ["USA-AK", "RUS-FE"], ["TLS", "IDN"],
];

function computeNeighbors() {
  const CELL = 0.1;
  const cells = new Map(); // "x,y" → Set(id)
  const norm = (x) => ((((x + 180) % 360) + 360) % 360) - 180; // 펴 둔 경도를 되돌린다
  const put = (id, x, y) => {
    const k = `${Math.floor(norm(x) / CELL)},${Math.floor(y / CELL)}`;
    let set = cells.get(k);
    if (!set) cells.set(k, (set = new Set()));
    set.add(id);
  };
  for (const [id, coords] of GEO) {
    for (const poly of coords)
      for (const ring of poly)
        for (let i = 1; i < ring.length; i++) {
          const [x0, y0] = ring[i - 1];
          const [x1, y1] = ring[i];
          if (Math.abs(x1 - x0) > 90) continue; // 날짜변경선에서 끊긴 변은 건너뛴다
          const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / CELL));
          for (let k = 0; k < n; k++) put(id, x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n);
        }
  }
  const shared = new Map(); // "a|b" → 함께 쓰는 칸 수
  for (const set of cells.values()) {
    if (set.size < 2) continue;
    const ids = [...set];
    for (let i = 0; i < ids.length; i++)
      for (let j = i + 1; j < ids.length; j++) {
        const key = ids[i] < ids[j] ? `${ids[i]}|${ids[j]}` : `${ids[j]}|${ids[i]}`;
        shared.set(key, (shared.get(key) || 0) + 1);
      }
  }
  const nb = new Map();
  const links = [...shared].filter(([, c]) => c >= 3).map(([k]) => k.split("|"));
  for (const [a, b] of SEA_LINKS) if (GEO.has(a) && GEO.has(b)) links.push([a, b]);
  for (const [a, b] of links) {
    if (!nb.has(a)) nb.set(a, new Set());
    if (!nb.has(b)) nb.set(b, new Set());
    nb.get(a).add(b);
    nb.get(b).add(a);
  }
  return nb;
}

/** 여러 영토를 하나로 합친 바깥 경계선 SVG 경로. 나라 국경을 그릴 때 쓴다 */
export function borderPath(ids) {
  const polys = ids.map((id) => GEO.get(id)).filter(Boolean);
  if (!polys.length || !PATH) return "";
  let coords;
  if (polys.length === 1) coords = polys[0];
  else {
    try {
      coords = polygonClipping.union(...polys).map((poly) => poly.map((ring) => densify(ring.slice().reverse())));
    } catch {
      coords = polys.flat(); // 합치기에 실패하면 각각 그린다
    }
  }
  return PATH({ type: "MultiPolygon", coordinates: coords }) || "";
}
