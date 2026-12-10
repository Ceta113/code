"use strict";

// 세계 지도: SVG 하나에 영토를 그리고, 끌어서 옮기기 · 휠/두 손가락 확대 · 클릭 선택을 처리한다.
// 서버의 /world.json(미리 투영한 경로)을 받아서 쓴다.
(function () {
  const NS = "http://www.w3.org/2000/svg";
  const svgEl = (tag, attrs = {}) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    return e;
  };

  // AI가 그린 국기 SVG를 그대로 넣지 않고, 허용한 도형·속성·값만 골라 새로 만든다
  const FLAG_TAGS = new Set(["svg", "g", "rect", "circle", "ellipse", "path", "polygon", "polyline", "line"]);
  const FLAG_ATTRS = new Set(["x", "y", "width", "height", "cx", "cy", "r", "rx", "ry", "d", "points", "x1", "y1", "x2", "y2", "fill", "stroke", "stroke-width", "stroke-linejoin", "stroke-linecap", "opacity", "fill-opacity", "stroke-opacity", "transform", "fill-rule"]);
  const SAFE_VALUE = /^[#a-zA-Z0-9 .,\-()%]*$/;
  function buildFlag(src) {
    if (typeof src !== "string" || !src.startsWith("<svg")) return null;
    let doc;
    try {
      doc = new DOMParser().parseFromString(src, "image/svg+xml");
    } catch {
      return null;
    }
    const root = doc.documentElement;
    if (!root || root.nodeName !== "svg" || doc.querySelector("parsererror")) return null;
    const copy = (node) => {
      const tag = node.nodeName;
      if (!FLAG_TAGS.has(tag)) return null;
      const out = document.createElementNS(NS, tag);
      for (const a of node.attributes) {
        if (!FLAG_ATTRS.has(a.name) || a.value.length > 2000 || !SAFE_VALUE.test(a.value) || /url|javascript/i.test(a.value)) continue;
        out.setAttribute(a.name, a.value);
      }
      for (const c of node.children) {
        const k = copy(c);
        if (k) out.append(k);
      }
      return out;
    };
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 60 40");
    svg.setAttribute("preserveAspectRatio", "none");
    for (const c of root.children) {
      const k = copy(c);
      if (k) svg.append(k);
    }
    return svg.childElementCount ? svg : null;
  }
  window.buildFlag = buildFlag;

  class WorldMap {
    constructor(svg, data, { onSelect, onHover } = {}) {
      this.svg = svg;
      this.data = data;
      this.W = data.w;
      this.H = data.h;
      this.onSelect = onSelect || (() => {});
      this.onHover = onHover || (() => {});
      this.byId = new Map(data.territories.map((t) => [t.id, t]));
      this.view = { x: 0, y: 0, w: this.W, h: this.H };
      this.selected = null;
      this.owner = {};
      this.nations = new Map();
      this.pick = false;

      svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
      svg.replaceChildren();
      // 아래에서 위로: 바다 · 경위선 · 해안 물결 띠 · 육지 · 영토 · 나라 안쪽 띠 · 국경선 · 영토 이름 · 강조 · 수도 · 나라 이름
      this.defs = svgEl("defs");
      this.gTerr = svgEl("g", { class: "m-terr" });
      this.gNear = svgEl("g", { class: "m-near" });
      this.gOcc = svgEl("g", { class: "m-occ" });
      this.gBattle = svgEl("g", { class: "m-battle" });
      this.defs2 = svgEl("defs");
      this.gGlow = svgEl("g", { class: "m-glow" });
      this.gBorder = svgEl("g", { class: "m-border" });
      this.gTerrLabels = svgEl("g", { class: "m-tlabels" });
      this.gSel = svgEl("g", { class: "m-sel" });
      this.gCaps = svgEl("g", { class: "m-caps" });
      this.gLabels = svgEl("g", { class: "m-labels" });
      this.hover = svgEl("path", { class: "hov" });
      const sea = svgEl("rect", { class: "m-sea", x: -this.W, y: -this.H, width: this.W * 3, height: this.H * 3 });
      const grid = svgEl("path", { class: "m-grid", d: data.graticule || "" });
      const coast = svgEl("g", { class: "m-coast" });
      if (data.land) {
        coast.append(svgEl("path", { class: "c3", d: data.land }), svgEl("path", { class: "c2", d: data.land }), svgEl("path", { class: "c1", d: data.land }));
      }
      svg.append(this.defs, this.defs2, sea, grid, coast, this.gTerr, this.gOcc, this.gNear, this.gGlow, this.gBorder, this.gTerrLabels, this.hover, this.gSel, this.gBattle, this.gCaps, this.gLabels);
      this.borders = {};

      this.paths = new Map();
      for (const t of data.territories) {
        const p = svgEl("path", { d: t.d, class: "t free", "data-id": t.id });
        this.paths.set(t.id, p);
        this.gTerr.append(p);
        if (t.area > 60000) {
          const tx = svgEl("text", { x: t.lx, y: t.ly, class: "tl" });
          tx.textContent = t.name;
          this.gTerrLabels.append(tx);
        }
      }
      this.bindInput();
      this.fit();
    }

    // ---------------------------------------------------- 보기 영역
    applyView() {
      const v = this.view;
      this.svg.setAttribute("viewBox", `${v.x.toFixed(1)} ${v.y.toFixed(1)} ${v.w.toFixed(1)} ${v.h.toFixed(1)}`);
      // 많이 확대하면 영토 이름을 보여 준다
      this.svg.classList.toggle("zoomed", v.w < this.W / 2.6);
      // 화면 1px이 지도 단위로 얼마인지: 글자와 수도 표시를 확대해도 같은 크기로 보이게
      const r = this.svg.getBoundingClientRect();
      const u = r.width > 0 ? Math.max(v.w / r.width, v.h / r.height) : 1;
      this.svg.style.setProperty("--u", u.toFixed(4));
      for (const c of this.capEls || []) {
        if (c.flag) {
          const w = 21 * u;
          const hgt = 14 * u;
          c.el.setAttribute("x", c.x - w / 2);
          c.el.setAttribute("y", c.y - hgt / 2);
          c.el.setAttribute("width", w);
          c.el.setAttribute("height", hgt);
          c.frame.setAttribute("x", c.x - w / 2);
          c.frame.setAttribute("y", c.y - hgt / 2);
          c.frame.setAttribute("width", w);
          c.frame.setAttribute("height", hgt);
          continue;
        }
        const half = 4.5 * u;
        c.el.setAttribute("x", c.x - half);
        c.el.setAttribute("y", c.y - half);
        c.el.setAttribute("width", half * 2);
        c.el.setAttribute("height", half * 2);
      }
      for (const b of this.battleEls || []) {
        const hh = 6 * u;
        b.ring.setAttribute("cx", b.x);
        b.ring.setAttribute("cy", b.y);
        b.ring.setAttribute("r", hh * 1.6);
        b.x1.setAttribute("d", `M${b.x - hh} ${b.y - hh}L${b.x + hh} ${b.y + hh}M${b.x + hh} ${b.y - hh}L${b.x - hh} ${b.y + hh}`);
      }
    }
    aspect() {
      const r = this.svg.getBoundingClientRect();
      return r.width > 0 && r.height > 0 ? r.height / r.width : this.H / this.W;
    }
    clampView() {
      const v = this.view;
      const a = this.aspect();
      v.w = Math.min(Math.max(v.w, this.W / 14), this.W * 1.05);
      v.h = v.w * a;
      const padX = v.w * 0.25;
      const padY = v.h * 0.25;
      v.x = Math.min(Math.max(v.x, -padX), this.W - v.w + padX);
      v.y = Math.min(Math.max(v.y, -padY), Math.max(this.H - v.h + padY, -padY));
    }
    fit() {
      const a = this.aspect();
      // 남극 쪽 바다를 덜 보이게, 위아래 중심을 약간 위로
      const w = Math.min(this.W, this.H / a);
      this.view = { w, h: w * a, x: (this.W - w) / 2, y: Math.max(0, (this.H - w * a) * 0.35) };
      this.clampView();
      this.applyView();
    }
    resize() {
      const cx = this.view.x + this.view.w / 2;
      const cy = this.view.y + this.view.h / 2;
      this.view.h = this.view.w * this.aspect();
      this.view.x = cx - this.view.w / 2;
      this.view.y = cy - this.view.h / 2;
      this.clampView();
      this.applyView();
    }
    zoomAt(factor, px, py) {
      const v = this.view;
      const nw = Math.min(Math.max(v.w * factor, this.W / 14), this.W * 1.05);
      const f = nw / v.w;
      v.x = px - (px - v.x) * f;
      v.y = py - (py - v.y) * f;
      v.w = nw;
      this.clampView();
      this.applyView();
    }
    zoomBy(factor) {
      this.zoomAt(factor, this.view.x + this.view.w / 2, this.view.y + this.view.h / 2);
    }
    /** 영토들이 다 보이게 확대해서 옮긴다 */
    focusOn(ids) {
      let box = null;
      for (const id of ids) {
        const p = this.paths.get(id);
        if (!p) continue;
        const b = p.getBBox();
        box = box ? { x0: Math.min(box.x0, b.x), y0: Math.min(box.y0, b.y), x1: Math.max(box.x1, b.x + b.width), y1: Math.max(box.y1, b.y + b.height) } : { x0: b.x, y0: b.y, x1: b.x + b.width, y1: b.y + b.height };
      }
      if (!box) return;
      const a = this.aspect();
      const bw = box.x1 - box.x0;
      const bh = box.y1 - box.y0;
      const w = Math.max(bw * 1.8, (bh * 1.8) / a, this.W / 9);
      this.view = { w, h: w * a, x: box.x0 + bw / 2 - w / 2, y: box.y0 + bh / 2 - (w * a) / 2 };
      this.clampView();
      this.applyView();
    }
    toMap(clientX, clientY) {
      const r = this.svg.getBoundingClientRect();
      const v = this.view;
      // preserveAspectRatio meet: 보이는 영역이 비율에 맞게 들어간다
      const s = Math.min(r.width / v.w, r.height / v.h);
      const ox = (r.width - v.w * s) / 2;
      const oy = (r.height - v.h * s) / 2;
      return [v.x + (clientX - r.left - ox) / s, v.y + (clientY - r.top - oy) / s];
    }

    // ---------------------------------------------------- 입력
    bindInput() {
      const svg = this.svg;
      const pointers = new Map();
      let drag = null;
      let pinch = null;

      svg.addEventListener("pointerdown", (e) => {
        svg.setPointerCapture(e.pointerId);
        pointers.set(e.pointerId, [e.clientX, e.clientY]);
        if (pointers.size === 1) drag = { x: e.clientX, y: e.clientY, vx: this.view.x, vy: this.view.y, moved: false, target: e.target };
        if (pointers.size === 2) {
          const [[x1, y1], [x2, y2]] = [...pointers.values()];
          pinch = { d: Math.hypot(x2 - x1, y2 - y1), w: this.view.w };
          drag = null;
        }
      });
      svg.addEventListener("pointermove", (e) => {
        if (pointers.has(e.pointerId)) pointers.set(e.pointerId, [e.clientX, e.clientY]);
        if (pinch && pointers.size === 2) {
          const [[x1, y1], [x2, y2]] = [...pointers.values()];
          const d = Math.hypot(x2 - x1, y2 - y1);
          const [mx, my] = this.toMap((x1 + x2) / 2, (y1 + y2) / 2);
          this.zoomAt((pinch.w * (pinch.d / d)) / this.view.w, mx, my);
          return;
        }
        if (drag) {
          const r = svg.getBoundingClientRect();
          const s = Math.min(r.width / this.view.w, r.height / this.view.h);
          const dx = e.clientX - drag.x;
          const dy = e.clientY - drag.y;
          if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
          if (drag.moved) {
            this.view.x = drag.vx - dx / s;
            this.view.y = drag.vy - dy / s;
            this.clampView();
            this.applyView();
            svg.classList.add("dragging");
          }
          return;
        }
        const id = e.target?.dataset?.id || null;
        this.setHover(id);
        this.onHover(id, e.clientX, e.clientY);
      });
      const end = (e) => {
        pointers.delete(e.pointerId);
        if (pointers.size < 2) pinch = null;
        if (drag && !drag.moved && e.type === "pointerup") {
          const id = drag.target?.dataset?.id || null;
          this.select(id);
          this.onSelect(id);
        }
        if (pointers.size === 0) drag = null;
        svg.classList.remove("dragging");
      };
      svg.addEventListener("pointerup", end);
      svg.addEventListener("pointercancel", end);
      svg.addEventListener("pointerleave", () => {
        this.setHover(null);
        this.onHover(null);
      });
      svg.addEventListener(
        "wheel",
        (e) => {
          e.preventDefault();
          const [mx, my] = this.toMap(e.clientX, e.clientY);
          this.zoomAt(Math.exp(e.deltaY * 0.0015), mx, my);
        },
        { passive: false },
      );
      new ResizeObserver(() => this.resize()).observe(svg);
    }

    // ---------------------------------------------------- 색칠
    setPickMode(on) {
      this.pick = on;
      this.svg.classList.toggle("picking", on);
    }

    setWorld(owner, nations, myNation) {
      this.owner = owner || {};
      this.nations = new Map(nations.map((n) => [n.id, n]));
      for (const [id, p] of this.paths) {
        const n = this.nations.get(this.owner[id]);
        if (n) {
          p.setAttribute("class", "t owned" + (n.id === myNation ? " mine" : ""));
          p.style.fill = n.color;
        } else {
          p.setAttribute("class", "t free");
          p.style.fill = "";
        }
      }
      this.myNation = myNation;
      this.drawLabels(myNation);
      this.drawBorders();
      this.applyView();
      this.select(this.selected);
    }

    drawLabels(myNation) {
      this.gLabels.replaceChildren();
      this.gCaps.replaceChildren();
      this.capEls = [];
      for (const n of this.nations.values()) {
        if (!n.alive) continue;
        const terr = (n.territories || []).map((id) => this.byId.get(id)).filter(Boolean);
        if (!terr.length) continue;
        const total = terr.reduce((s, t) => s + t.area, 0);
        const anchor = terr.reduce((a, b) => (b.area > a.area ? b : a));
        const size = Math.max(11, Math.min(46, Math.sqrt(total) / 42));
        const label = svgEl("text", { x: anchor.lx, y: anchor.ly, class: "nl" + (n.id === myNation ? " mine" : ""), style: `--fs:${size.toFixed(1)}px` });
        label.textContent = n.name;
        this.gLabels.append(label);
        const cap = this.byId.get(n.capitalTerritory);
        if (cap) {
          const x = cap.lx;
          const y = cap.ly + size * 0.75;
          const flag = n.flag && buildFlag(n.flag);
          if (flag) {
            // 수도: 국기
            flag.setAttribute("class", "capflag");
            const frame = svgEl("rect", { class: "capframe" });
            this.gCaps.append(flag, frame);
            this.capEls.push({ el: flag, frame, x, y: y + size * 0.25, flag: true });
          } else {
            // 국기가 없으면 작은 마름모
            const el = svgEl("rect", { transform: `rotate(45 ${x} ${y})`, class: "cap" });
            this.gCaps.append(el);
            this.capEls.push({ el, x, y });
          }
        }
      }
    }

    /** 점령지: 원래 주인 색 위에 점령한 나라 색 줄무늬 */
    setOccupied(occupied, nations) {
      this.defs2.replaceChildren();
      this.gOcc.replaceChildren();
      const byId = new Map(nations.map((n) => [n.id, n]));
      const made = new Set();
      for (const [tid, nid] of Object.entries(occupied || {})) {
        const n = byId.get(nid);
        const t = this.byId.get(tid);
        if (!n || !t) continue;
        if (!made.has(nid)) {
          made.add(nid);
          const pat = svgEl("pattern", { id: `occ-${nid}`, width: 6, height: 6, patternUnits: "userSpaceOnUse", patternTransform: "rotate(-45)" });
          const line = svgEl("rect", { width: 3, height: 6 });
          line.style.fill = n.color;
          pat.append(line);
          this.defs2.append(pat);
        }
        this.gOcc.append(svgEl("path", { d: t.d, class: "occ", fill: `url(#occ-${nid})` }));
      }
    }

    /** 지난 턴 전투가 벌어진 곳에 표시 */
    setBattles(list) {
      this.gBattle.replaceChildren();
      this.battleEls = [];
      for (const b of list || []) {
        const t = this.byId.get(b.territory);
        if (!t) continue;
        const ring = svgEl("circle", { class: "bring" });
        const x1 = svgEl("path", { class: "bx" });
        const title = svgEl("title");
        title.textContent = b.text || "";
        const g = svgEl("g", { class: "battle" });
        g.append(title, ring, x1);
        this.gBattle.append(g);
        this.battleEls.push({ ring, x1, x: t.lx, y: t.ly });
      }
      this.applyView();
    }

    /** 확장할 수 있는 빈 땅(내 나라와 맞닿은 곳)에 빗금 */
    setNear(ids) {
      this.gNear.replaceChildren(...(ids || []).filter((id) => this.byId.has(id)).map((id) => svgEl("path", { d: this.byId.get(id).d, class: "near" })));
    }

    setHover(id) {
      if (id === this.hoverId) return;
      this.hoverId = id;
      if (id && this.byId.has(id)) this.hover.setAttribute("d", this.byId.get(id).d);
      else this.hover.removeAttribute("d");
    }

    /** 나라 국경: 서버가 영토를 합쳐 만든 바깥 경계. 안쪽 띠(잘라 낸 굵은 선) + 진한 국경선 */
    setBorders(borders) {
      this.borders = borders || {};
      this.drawBorders();
    }
    drawBorders() {
      this.defs.replaceChildren();
      this.gGlow.replaceChildren();
      this.gBorder.replaceChildren();
      for (const [nid, d] of Object.entries(this.borders)) {
        const n = this.nations.get(nid);
        if (!n || !d) continue;
        const cid = `clip-${nid}`;
        const cp = svgEl("clipPath", { id: cid });
        cp.append(svgEl("path", { d }));
        this.defs.append(cp);
        const glow = svgEl("path", { d, class: "ng" + (nid === this.myNation ? " mine" : ""), "clip-path": `url(#${cid})` });
        glow.style.stroke = `color-mix(in srgb, ${n.color} 62%, #ffffff)`;
        this.gGlow.append(glow);
        const line = svgEl("path", { d, class: "nb" + (nid === this.myNation ? " mine" : "") });
        line.style.setProperty("--c", n.color);
        this.gBorder.append(line);
      }
    }

    select(id) {
      this.selected = id && this.paths.has(id) ? id : null;
      this.gSel.replaceChildren();
      if (!this.selected) return;
      const t = this.byId.get(this.selected);
      this.gSel.append(svgEl("path", { d: t.d, class: "sel-under" }), svgEl("path", { d: t.d, class: "sel" }));
    }

    nameOf(id) {
      return this.byId.get(id)?.name || id;
    }
  }

  window.WorldMap = WorldMap;
})();
