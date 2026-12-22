/* 솔리드 피지컬 트레이닝 — 센터 관리 앱
 * 데이터: Supabase (보안은 데이터베이스 RLS 규칙이 담당)
 * 화면: 스케줄 / 출석부(선수별 장부) / 트레이너 관리(관리자)
 */
/* 아이폰·맥 사파리: 메뉴 유리 굴절 효과를 못 그려 흐림까지 빠지므로 흐림만 쓰도록 표시 */
(() => { const ua = navigator.userAgent; if (/iP(hone|ad|od)/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) || (/Safari/.test(ua) && !/Chrome|Chromium|Edg|OPR|Firefox|Android/.test(ua))) document.documentElement.classList.add("is-webkit"); })();
"use strict";

const sb = window.supabase.createClient(window.SOLID_CONFIG.SUPABASE_URL, window.SOLID_CONFIG.SUPABASE_KEY);

/* ---------- 상수·도구 ---------- */
const DUR = { personal: 80, group: 80, team: 90 };
const LABEL = { personal: "개인", group: "그룹", team: "단체" };
const PLAN = { pass: "회차권", monthly: "월 정산", visit: "매회 결제" };
const ST = { present: "출석", prev: "이전 결제분", same: "당일취소", prior: "사전취소" };
const VATM = ["카드", "계좌이체"]; // 부가세 10% 붙는 결제 수단
const days = ["일", "월", "화", "수", "목", "금", "토"];
const pad = n => String(n).padStart(2, "0");
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = s => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const toMin = t => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
const toTime = m => `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;
const endOf = l => toTime(toMin(l.start) + DUR[l.type]);
const won = n => Number(n || 0).toLocaleString("ko-KR") + "원";
const md = s => { const d = parse(s); return `${pad(d.getMonth() + 1)}.${pad(d.getDate())}`; };
const dow = s => days[parse(s).getDay()];
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const $ = id => document.getElementById(id);
const vatOf = (price, method) => VATM.includes(method) ? Math.round(price * 0.1) : 0;
const todayIso = () => iso(new Date());
const thisMonth = () => todayIso().slice(0, 7);

/* 초성 검색 */
const CHO = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
const cho = s => [...s].map(c => { const k = c.charCodeAt(0) - 0xAC00; return k >= 0 && k < 11172 ? CHO[Math.floor(k / 588)] : c; }).join("");
const match = (a, q) => { q = q.replace(/\s/g, ""); if (!q) return true; return (a.name + a.team).includes(q) || cho(a.name).includes(q); };

/* 나이: 입력은 한국 나이, 저장은 출생연도 */
const THIS_YEAR = () => new Date().getFullYear();
const ageOf = by => THIS_YEAR() - by + 1;
const byOf = age => THIS_YEAR() - age + 1;
const yy = by => String(by).slice(2);
const ageText = a => a.by ? `${yy(a.by)}년생 · ${ageOf(a.by)}살` : "";

/* ---------- 상태 ---------- */
let me = null;                 // 내 트레이너 정보
let branches = [];             // 볼 수 있는 지점
let curBranch = null;          // 지금 보고 있는 지점
let athleteBr = {};            // athleteId → Set(branchId)
let trainerBr = {};            // trainerId → Set(branchId)
let trainers = [], athletes = [], payments = [];
let stats = {};                // athleteId → { charged, byMonth:{m:n}, unchecked, unpaid }
let recent = {};               // `${athleteId}-${trainerId}` → 최근 수업일
let dayCache = {};             // 날짜 → 수업 목록
let ledgerLessons = null;      // 열린 선수의 전체 수업
let cur = parse(todayIso());
let tab = "sched", view = "trainer", ledgerId = null, ledgerFrom = null;
try { const v = localStorage.getItem("solid.view"); if (["trainer", "time", "mine"].includes(v)) view = v; } catch (e) {}
function setView(v) { view = v; try { localStorage.setItem("solid.view", v); } catch (e) {} render(); }

const T = id => trainers.find(t => t.id === id);
const B = id => branches.find(b => b.id === id);
const BN = id => (B(id) || {}).name || Object.values(workCache).flat().find(b => b && b.id === id)?.name || "다른 지점";
const inBranch = (map, id, b) => !!(map[id] && map[id].has(b));
const athletesHere = () => athletes.filter(a => !a.archived && inBranch(athleteBr, a.id, curBranch));
const archivedHere = () => athletes.filter(a => a.archived && inBranch(athleteBr, a.id, curBranch));
const canManageAthlete = a => isSuper() || [...(athleteBr[a.id] || [])].some(b => managerBr[me.id] && managerBr[me.id].has(b));
function setBranch(id) { curBranch = id; try { localStorage.setItem("solid.branch", String(id)); } catch (e) {} }
const TN = id => { const t = T(id); return t ? `${t.name} 트레이너` : "트레이너 미지정"; };
const A = id => athletes.find(a => a.id === id);
const isAdmin = () => me && me.role === "admin";          // 앱 관리자: 사람·지점 관리까지
const isCeo = () => me && me.position === "ceo";
const isSuper = () => isAdmin() || isCeo();               // 대표·앱 관리자: 전 지점 운영
const POS = { ceo: "대표", staff: "정직원", instructor: "강사" };
let managerBr = {};            // trainerId → Set(지점 관리자인 지점)
const isManagerOf = b => isSuper() || !!(me && managerBr[me.id] && managerBr[me.id].has(b));
const managedBranches = () => branches.filter(b => b.active && isManagerOf(b.id));
const canEdit = l => isSuper() || (me && l.trainer === me.id) || isManagerOf(l.branch);

/* ---------- 알림 ---------- */
let toastTimer;
/* skeleton 로딩 */
const SKEL = (n = 4) => `<div class="skel" role="status" aria-label="불러오는 중">${'<div class="sk-row"><span class="sk-a"></span><span class="sk-b"></span></div>'.repeat(n)}</div>`;
/* 되돌리기 snackbar */
let snackTimer;
function snack(msg, label, onAct) {
  let el = $("snack");
  if (!el) { el = document.createElement("div"); el.id = "snack"; el.className = "snack"; el.setAttribute("role", "status"); el.innerHTML = `<span></span><button type="button"></button>`; document.body.appendChild(el); }
  $("toast").hidden = true;
  el.querySelector("span").textContent = msg; const b = el.querySelector("button"); b.textContent = label;
  b.onclick = () => { el.hidden = true; clearTimeout(snackTimer); onAct(); };
  el.hidden = false; clearTimeout(snackTimer); snackTimer = setTimeout(() => el.hidden = true, 6000);
}
function toast(msg, isErr) {
  const t = $("toast"); t.textContent = msg; t.className = "toast" + (isErr ? " err" : ""); t.hidden = false;
  if (!isErr) t.insertAdjacentHTML("afterbegin", `<svg class="tick" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`);
  const sn = $("snack"); if (sn) sn.hidden = true;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, isErr || msg.length > 40 ? 7000 : 2200);
}
function friendly(err) {
  const m = (err && err.message) || String(err);
  if (/row-level security|permission denied/i.test(m)) return "권한이 없어요. 본인 수업만 수정할 수 있어요.";
  if (/Failed to fetch|NetworkError/i.test(m)) return "인터넷 연결을 확인해주세요.";
  return "저장하지 못했어요: " + m;
}

/* ---------- 데이터 불러오기 ---------- */
async function fetchAll(table, select, build) {
  const out = []; const size = 1000;
  for (let from = 0; ; from += size) {
    let q = sb.from(table).select(select).range(from, from + size - 1);
    if (build) q = build(q);
    const { data, error } = await q;
    if (error) throw error;
    out.push(...data);
    if (data.length < size) return out;
  }
}
const mapTrainer = r => ({ id: r.id, name: r.name, email: r.email, role: r.role, position: r.position || "staff", active: r.active, linked: !!r.user_id });
const mapAthlete = r => ({ id: r.id, name: r.name, team: r.team, plan: r.plan, price: r.price, by: r.birth_year, archived: !!r.archived, gender: r.gender || null });
const mapPay = r => ({ id: r.id, branch: r.branch_id, aid: r.athlete_id, kind: r.kind, date: r.date, count: r.count, used: r.used || 0, price: r.price, vat: r.vat, method: r.method, memo: r.memo, month: r.month, lessonId: r.lesson_id });
function mapLesson(r, rows) {
  const att = {}, ids = [];
  (rows || []).forEach(x => { ids.push(x.athlete_id); if (x.status) att[x.athlete_id] = { s: x.status, deduct: x.deduct, memo: x.memo, ct: x.charge_to || null }; });
  return { id: r.id, type: r.type, trainer: r.trainer_id, branch: r.branch_id, date: r.date, start: r.start_time.slice(0, 5), team: r.team, grade: r.grade, ids, att };
}

async function loadBase() {
  const [br, tbr, abr, tr, at, tpl, pa, st, rc] = await Promise.all([
    fetchAll("branches", "id,name,active", q => q.order("id")),
    fetchAll("trainer_branches", "trainer_id,branch_id,is_manager"),
    fetchAll("athlete_branches", "athlete_id,branch_id"),
    fetchAll("trainers", "id,name,email,role,position,active,user_id", q => q.order("id")),
    fetchAll("athletes", "id,name,team,plan,price,birth_year,archived,gender", q => q.order("id")),
    fetchAll("lesson_templates", "*", q => q.order("start_time")),
    fetchAll("payments", "*", q => q.order("id")),
    fetchAll("athlete_month_stats", "*"),
    fetchAll("athlete_trainer_recent", "*"),
  ]);
  branches = br;
  trainerBr = {}; managerBr = {};
  tbr.forEach(r => { (trainerBr[r.trainer_id] ||= new Set()).add(r.branch_id); if (r.is_manager) (managerBr[r.trainer_id] ||= new Set()).add(r.branch_id); });
  athleteBr = {}; abr.forEach(r => (athleteBr[r.athlete_id] ||= new Set()).add(r.branch_id));
  trainers = tr.map(mapTrainer);
  athletes = at.map(mapAthlete);
  templates = tpl.map(r => ({ id: r.id, branch: r.branch_id, wd: r.weekday, type: r.type, trainer: r.trainer_id, start: r.start_time.slice(0, 5), team: r.team, grade: r.grade, ids: r.athlete_ids || [] }));
  payments = pa.map(mapPay);
  stats = {};
  st.forEach(r => {
    const s = stats[r.athlete_id] || (stats[r.athlete_id] = { charged: 0, byMonth: {}, unchecked: 0, unpaid: 0 });
    s.charged += Number(r.charged); s.byMonth[r.month] = Number(r.charged); s.unchecked += Number(r.unchecked); s.unpaid += Number(r.unpaid_visit);
  });
  recent = {}; rc.forEach(r => recent[`${r.athlete_id}-${r.trainer_id}`] = r.last_date);
  rankData = null;
  await loadMyCheckin(); workCache = {};
  // 보고 있던 지점 유지, 없으면 내 첫 지점
  const mine = branches.filter(b => b.active && (isSuper() || inBranch(trainerBr, me.id, b.id)));
  let saved = null; try { saved = Number(localStorage.getItem("solid.branch")); } catch (e) {}
  if (!mine.some(b => b.id === curBranch)) setBranch((mine.find(b => b.id === saved) || mine[0] || {}).id ?? null);
  drawBranchSel();
  if ($("meSub")) {
    const mb = managedBranches().filter(b => managerBr[me.id] && managerBr[me.id].has(b.id)).map(b => b.name);
    const home = myBranches().filter(b => inBranch(trainerBr, me.id, b.id)).map(b => b.name).join(", ");
    $("meSub").textContent = isCeo() ? "대표 · 전 지점" : `${POS[me.position] || "정직원"} · ${home || "지점 없음"}${mb.length ? " 지점 관리자" : ""}${isAdmin() ? " · 앱 관리자" : ""}`;
  }
  if ($("meChips")) {
    const mb = managerBr[me.id] && managerBr[me.id].size > 0 && !isCeo();
    const home = myBranches().filter(b => inBranch(trainerBr, me.id, b.id)).map(b => b.name);
    const chips = [[isCeo() ? "대표" : POS[me.position] || "정직원", "p"], ...(isCeo() ? [["전 지점", "b"]] : home.length ? home.map(h => [h, "b"]) : [["지점 없음", ""]])];
    if (mb) chips.push(["지점 관리자", "g"]); if (isAdmin()) chips.push(["앱 관리자", ""]);
    $("meChips").innerHTML = chips.map(([t, c]) => `<span class="mc ${c}">${esc(t)}</span>`).join("");
    $("meLabel").innerHTML = `${esc(me.name)}<small>트레이너</small>`;
  }
}
function myBranches() { return branches.filter(b => b.active && (isSuper() || inBranch(trainerBr, me.id, b.id))); }
function drawBranchSel() {
  const sel = $("branchSel"), list = myBranches();
  sel.innerHTML = list.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join("");
  if (curBranch) sel.value = curBranch;
  sel.hidden = !list.length;
}

/* ---------- 출근 ---------- */
let myCheckin = null;          // 오늘 내 출근 (어느 지점이든)
let dayCheckins = {};          // `${지점}|${날짜}` → { trainerId: 출근 }
const KST = { timeZone: "Asia/Seoul" };
const hm = ts => new Date(ts).toLocaleTimeString("ko-KR", { ...KST, hour: "2-digit", minute: "2-digit", hour12: false });
const fullTime = ts => { const d = new Date(ts); return `${d.toLocaleDateString("ko-KR", { ...KST, year: "numeric", month: "long", day: "numeric", weekday: "short" }).replace(/\((.)\)/, "($1)")} ${d.toLocaleTimeString("ko-KR", { ...KST, hour: "numeric", minute: "2-digit" })}`; };
async function loadMyCheckin() {
  const { data } = await sb.from("checkins").select("*").eq("trainer_id", me.id).eq("work_date", todayIso()).maybeSingle();
  myCheckin = data || null;
}
async function loadDay(d) {
  const { data: ck } = await sb.from("checkins").select("*").eq("branch_id", curBranch).eq("work_date", d);
  const m = {}; (ck || []).forEach(c => m[c.trainer_id] = c); dayCheckins[`${curBranch}|${d}`] = m;
  const { data, error } = await sb.from("lessons")
    .select("id,type,trainer_id,branch_id,date,start_time,team,grade,lesson_athletes(athlete_id,status,deduct,memo,charge_to)")
    .eq("date", d).eq("branch_id", curBranch).order("start_time");
  if (error) throw error;
  dayCache[`${curBranch}|${d}`] = data.map(r => mapLesson(r, r.lesson_athletes));
}

async function fetchAthleteLessons(aid) {
  const sel = "athlete_id,status,deduct,memo,charge_to,lesson:lessons(id,type,trainer_id,branch_id,date,start_time,team,grade)";
  const [rows, proxy] = await Promise.all([fetchAll("lesson_athletes", sel, q => q.eq("athlete_id", aid)), fetchAll("lesson_athletes", sel, q => q.eq("charge_to", aid))]);
  const own = rows.filter(r => r.lesson).map(r => mapLesson(r.lesson, [r]));
  const seen = new Set(own.map(l => l.id));
  // 다른 선수가 이 선수 회차권으로 출석한 수업: 이 선수 장부에 차감으로 표시
  proxy.filter(r => r.lesson && !seen.has(r.lesson.id)).forEach(r => {
    const l = mapLesson(r.lesson, []); l.att[aid] = { s: "present", deduct: true, memo: r.memo, by: r.athlete_id }; own.push(l);
  });
  return own;
}
async function loadLedger(aid) {
  const [ls, ms] = await Promise.all([fetchAthleteLessons(aid), fetchAll("measurements", "*", q => q.eq("athlete_id", aid).order("measured_on", { ascending: false }).order("id", { ascending: false }))]);
  ledgerLessons = ls; ledgerMs = ms;
}

/* 저장 후 화면 갱신 */
let lastRefresh = 0;
async function refresh() {
  lastRefresh = Date.now();
  dayCache = {}; weekDots = {}; if (salData) salData.stale = true; if (typeof lvData !== "undefined" && lvData) lvData.stale = true;
  try {
    await loadBase();
    if (tab === "roll" && ledgerId) await loadLedger(ledgerId);
  } catch (e) { toast(friendly(e), true); }
  render();
}

/* ---------- 계산 ---------- */
const charged = x => !!x && !x.ct && (x.s === "present" || (x.s === "same" && x.deduct));
const AN = id => (A(id) || {}).name || "다른 선수";
const sortL = (a, b) => a.date.localeCompare(b.date) || toMin(a.start) - toMin(b.start);
const paysOf = a => payments.filter(p => p.aid === a.id).sort((x, y) => x.date.localeCompare(y.date) || x.id - y.id);

/* 목록 화면용: 집계 뷰 + 결제 기록으로 상태 계산 */
function status(a) {
  const s = stats[a.id] || { charged: 0, byMonth: {}, unchecked: 0, unpaid: 0 };
  if (a.plan === "pass") {
    const total = paysOf(a).filter(p => p.kind === "pass" || p.kind === "trial" || p.kind === "carry").reduce((n, p) => n + p.count - (p.used || 0), 0);
    const left = total - s.charged;
    return { left, total, chip: left < 0 ? ["bad", `${-left}회 초과`] : left === 0 ? ["bad", "재등록 필요"] : left === 1 ? ["warn", "남은 1회"] : ["ok", `남은 ${left}회`] };
  }
  if (a.plan === "monthly") {
    const paid = new Set(paysOf(a).filter(p => p.kind === "month").map(p => p.month));
    const ym = thisMonth();
    const open = Object.keys(s.byMonth).filter(m => m < ym && s.byMonth[m] > 0 && !paid.has(m)).sort();
    const n = s.byMonth[ym] || 0;
    return { open, n, chip: open.length ? ["bad", `미정산 ${open.length}개월`] : ["plain", `이번 달 ${n}회`] };
  }
  return { unpaid: s.unpaid, chip: s.unpaid ? ["bad", `미결제 ${s.unpaid}건`] : ["ok", "결제 완료"] };
}

/* 장부 화면용: 차감된 수업마다 회차 번호 */
function rounds(a, ls) {
  const ch = ls.filter(l => charged(l.att[a.id]));
  const map = {};
  if (a.plan === "pass") {
    const units = paysOf(a).filter(p => p.kind === "pass" || p.kind === "trial" || p.kind === "carry");
    let u = 0, n = units.length ? (units[0].used || 0) : 0;
    map.use = {}; units.forEach(p => map.use[p.id] = p.used || 0);
    ch.forEach(l => {
      while (u < units.length && n >= units[u].count) { u++; n = u < units.length ? (units[u].used || 0) : 0; }
      if (u < units.length) { n++; map.use[units[u].id] = n; map[l.id] = units[u].kind === "trial" ? "체험" : `${n}/${units[u].count}회차`; }
      else map[l.id] = "초과";
    });
  } else if (a.plan === "monthly") {
    const per = {}; ch.forEach(l => { const m = l.date.slice(0, 7); per[m] = (per[m] || 0) + 1; map[l.id] = `${Number(m.slice(5))}월 ${per[m]}회차`; });
  } else ch.forEach((l, i) => map[l.id] = `${i + 1}회차`);
  return map;
}

/* ---------- 스케줄 ---------- */
function conflicts(list) {
  const bad = new Set();
  for (const a of list) for (const b of list) {
    if (a.id >= b.id || a.trainer !== b.trainer) continue;
    const a1 = toMin(a.start), a2 = a1 + DUR[a.type], b1 = toMin(b.start), b2 = b1 + DUR[b.type];
    if (a1 < b2 && b1 < a2) { bad.add(a.id); bad.add(b.id); }
  }
  return bad;
}
function card(l, bad, showTrainer) {
  const el = document.createElement("div"); el.className = `lrow ${l.type}`;
  const ended = l.date < todayIso() || (l.date === todayIso() && toMin(endOf(l)) <= nowMin());
  const allDone = l.type === "team" || l.ids.every(id => !A(id) || l.att[id]);
  if (ended && allDone) el.classList.add("past");
  el.innerHTML = `<div class="ltm">${l.start}<small>~${endOf(l)}</small></div>
  <div class="lbd">${l.type === "team" ? `<div class="lnames"><span class="lteam">${esc(l.team)} · ${esc(l.grade)}</span></div>` : `<div class="lnames"></div>`}
  ${showTrainer ? `<div class="lwho">${esc(TN(l.trainer))}</div>` : ""}
  ${bad.has(l.id) ? `<div class="conflict">시간이 겹치는 수업이 있어요</div>` : ""}</div>
  <span class="chip ${l.type}">${LABEL[l.type]}</span>${canEdit(l) ? `<button type="button" class="ledit" aria-label="수업 수정">›</button>` : `<span class="ledit off" aria-hidden="true"></span>`}`;
  const eb = el.querySelector("button.ledit"); if (eb) eb.onclick = () => openLesson(l);
  if (l.type !== "team") {
    const box = el.querySelector(".lnames");
    l.ids.forEach(id => {
      const a = A(id); if (!a) return; const x = l.att[id];
      const tap = canEdit(l) && l.date <= todayIso();
      const s = document.createElement(tap ? "button" : "span");
      s.className = "nm " + (x ? x.s : "") + (tap ? " tap" : "");
      if (tap) { s.type = "button"; s.onclick = () => openAtt(a, l); s.setAttribute("aria-label", `${a.name} 출석 기록`); }
      s.innerHTML = `<i aria-hidden="true"></i>`; s.append(a.name + (x && x.ct ? ` · ${AN(x.ct)} 회차` : x && x.s !== "present" && x.s !== "prev" ? ` · ${ST[x.s]}` : "")); box.appendChild(s);
    });
  }
  return el;
}
const nowMin = () => { const n = new Date(Date.now() + 9 * 3600e3); return n.getUTCHours() * 60 + n.getUTCMinutes(); };
const TCOL = ["#1f5fd6", "#0e7a4f", "#b54708", "#6a43d6", "#0e9384", "#c11574", "#475467"];
/* 주간 날짜 띠: 수업 있는 날 점 표시 */
let weekDots = {};
function weekStart(d) { const x = new Date(d); x.setDate(x.getDate() - (x.getDay() + 6) % 7); return x; } // 월요일 시작
async function loadWeekDots(ws) {
  const k = `${curBranch}|${iso(ws)}`; if (weekDots[k]) return;
  const we = new Date(ws); we.setDate(we.getDate() + 6);
  weekDots[k] = new Set();
  const { data } = await sb.from("lessons").select("date").eq("branch_id", curBranch).gte("date", iso(ws)).lte("date", iso(we));
  weekDots[k] = new Set((data || []).map(r => r.date));
  if (tab === "sched" && iso(weekStart(cur)) === iso(ws)) drawStrip();
}
function drawStrip() {
  const ws = weekStart(cur), sel = iso(cur), today = todayIso(), dots = weekDots[`${curBranch}|${iso(ws)}`];
  const box = $("wStrip"); box.innerHTML = "";
  for (let i = 0; i < 7; i++) {
    const d = new Date(ws); d.setDate(d.getDate() + i); const k = iso(d), wd = d.getDay();
    const b = document.createElement("button"); b.type = "button";
    b.className = "wday" + (wd === 0 ? " sun" : "") + (k === today ? " today" : "");
    b.setAttribute("aria-pressed", k === sel); b.setAttribute("aria-label", `${d.getMonth() + 1}월 ${d.getDate()}일 ${WD[wd]}요일`);
    b.innerHTML = `<span>${WD[wd]}</span><b>${d.getDate()}</b><i class="${dots && dots.has(k) ? "on" : ""}"></i>`;
    b.onclick = () => { cur = d; render(); };
    box.appendChild(b);
  }
  if (curBranch && !dots) loadWeekDots(ws);
}
async function renderSched() {
  const d = iso(cur);
  $("dateMain").textContent = `${cur.getFullYear()}년 ${cur.getMonth() + 1}월`; $("datePick").value = d;
  $("todayBtn").hidden = d === todayIso(); drawStrip();
  $("vTrainer").setAttribute("aria-pressed", view === "trainer"); $("vTime").setAttribute("aria-pressed", view === "time"); $("vMine").setAttribute("aria-pressed", view === "mine");
  const list = $("list");
  if (!curBranch) { $("summary").innerHTML = ""; list.innerHTML = `<div class="empty">배정된 지점이 없어요.<br>관리자에게 지점 배정을 요청하세요.</div>`; return; }
  const key = `${curBranch}|${d}`;
  if (!dayCache[key]) {
    $("summary").innerHTML = ""; list.innerHTML = `${SKEL()}`;
    try { await loadDay(d); } catch (e) { list.innerHTML = `<div class="empty">${esc(friendly(e))}</div>`; return; }
    if (tab !== "sched" || iso(cur) !== d || `${curBranch}|${d}` !== key) return; // 그사이 화면이 바뀜
  }
  const all = dayCache[key].slice().sort((a, b) => toMin(a.start) - toMin(b.start) || a.trainer - b.trainer);
  const bad = conflicts(all);
  const day = view === "mine" ? all.filter(l => me && l.trainer === me.id) : all;
  const cks = dayCheckins[key] || {};
  const myN = me ? all.filter(l => l.trainer === me.id).length : 0;
  $("vMine").innerHTML = `내 수업${myN ? ` <b class="segn">${myN}</b>` : ""}`;
  $("summary").innerHTML = "";
  list.innerHTML = "";
  if (d === todayIso()) list.appendChild(checkinCard());
  const lb = loadBtn(d, all); if (lb) list.appendChild(lb);
  if (!day.length) { list.insertAdjacentHTML("beforeend", `<div class="empty">${view === "mine" ? (all.length ? `이 날은 내 수업이 없어요.<br>지점 전체 ${all.length}개 수업은 트레이너별이나 시간순에서 볼 수 있어요.` : "이 날은 내 수업이 없어요.") : "이 날은 등록된 수업이 없어요."}<br>아래 <b>+ 수업 추가</b>로 등록해보세요.</div>`); return; }
  if (view === "trainer") {
    const order = [...trainers].sort((x, y) => (me && x.id === me.id ? -1 : 0) - (me && y.id === me.id ? -1 : 0));
    const w = document.createElement("div"); w.className = "llist";
    order.forEach((t, i) => {
      const mine = day.filter(l => l.trainer === t.id); if (!mine.length) return;
      const h = document.createElement("div"); h.className = "lgh";
      h.innerHTML = `<span class="lav" style="background:${TCOL[trainers.indexOf(t) % TCOL.length]}">${esc((t.name || "?")[0])}</span><b>${esc(t.name)}</b><span>${t.active ? esc(POS[t.position] || "") : "퇴사"}</span>${cks[t.id] ? `<span class="ckmark">${hm(cks[t.id].checked_at)} 출근</span>` : ""}<em>${mine.length}개</em>`;
      w.appendChild(h); mine.forEach(l => w.appendChild(card(l, bad, false)));
    });
    list.appendChild(w);
  } else {
    const w = document.createElement("div"); w.className = "llist"; day.forEach(l => w.appendChild(card(l, bad, view !== "mine"))); list.appendChild(w);
  }
}

function checkinCard() {
  const box = document.createElement("div");
  if (myCheckin) {
    box.className = "ckcard done";
    box.innerHTML = `<div class="ckt"><b>출근 완료</b><span>${esc(fullTime(myCheckin.checked_at))} · ${esc(BN(myCheckin.branch_id))}</span></div><button type="button" class="cklink">출근 기록</button>`;
  } else {
    box.className = "ckcard";
    box.innerHTML = `<div class="ckt"><b>아직 출근 전이에요</b><span>${esc(BN(curBranch))}에 출근으로 기록돼요</span></div><button type="button" class="ckbtn">출근하기</button><button type="button" class="cklink">출근 기록</button>`;
    const b = box.querySelector(".ckbtn");
    b.onclick = () => confirmBtn(b, "한 번 더 누르면 출근", () => busy(b, async () => {
      const { data, error } = await sb.rpc("check_in", { p_branch: curBranch });
      if (error) return toast(/이미 출근/.test(error.message) ? "오늘은 이미 출근했어요" : friendly(error), true);
      myCheckin = data; toast(`출근했어요 · ${fullTime(data.checked_at)}`); refresh();
    }));
  }
  box.querySelector(".cklink").onclick = openWork;
  return box;
}

/* ---------- 출근 기록 화면 (하루 단위, 전 지점) ---------- */
let workOpen = false, workDay = null, workCache = {};
function openWork() {
  if (layer() !== "work") history.pushState({ layer: "work" }, "");
  workOpen = true; workDay = workDay || parse(todayIso());
  render(); window.scrollTo(0, 0);
}
function leaveWork() { if (layer() === "work") history.back(); else { workOpen = false; render(); } }
async function renderWork() {
  const d = iso(workDay), today = todayIso();
  $("wkMonth").textContent = `${workDay.getMonth() + 1}월 ${workDay.getDate()}일 (${days[workDay.getDay()]})`;
  $("wkSub").textContent = d === today ? "오늘" : `${workDay.getFullYear()}년`;
  $("wkPick").value = d; $("wkTitle").textContent = "출근 기록 · 전 지점";
  const box = $("list"); $("summary").innerHTML = "";
  if (d > today) { box.innerHTML = `<div class="empty">아직 지나지 않은 날이에요.</div>`; return; }
  if (!workCache[d]) {
    box.innerHTML = `${SKEL()}`;
    const { data, error } = await sb.rpc("checkin_board", { p_date: d });
    if (error) { box.innerHTML = `<div class="empty">${esc(friendly(error))}</div>`; return; }
    workCache[d] = data || [];
    if (!workOpen || iso(workDay) !== d) return;
  }
  const board = workCache[d];
  let total = 0; board.forEach(b => b.people.forEach(p => { if (p.checkin_branch === b.id) total++; }));
  $("summary").innerHTML = `<span>전 지점 ${total}명 출근</span>${managedBranches().length ? `<span class="hint">${isSuper() ? "기록을 눌러 수정하거나, 빈 칸을 눌러 추가할 수 있어요" : "관리하는 지점은 눌러서 수정·추가할 수 있어요"}</span>` : ""}`;
  box.innerHTML = "";
  const lg = document.createElement("div"); lg.className = "ledger";
  board.forEach(b => {
    const here = b.people.filter(p => p.checkin_branch === b.id).sort((x, y) => x.checked_at.localeCompare(y.checked_at));
    const rest = b.people.filter(p => p.checkin_branch !== b.id).sort((x, y) => x.name.localeCompare(y.name, "ko"));
    const mb = document.createElement("div"); mb.className = "monthbar";
    mb.textContent = `${b.name} · ${b.people.length}명 중 ${here.length}명 출근`; lg.appendChild(mb);
    if (!b.people.length) { const e = document.createElement("div"); e.className = "lr muted"; e.innerHTML = `<span class="d"></span><span class="c"><b>배정된 트레이너가 없어요</b></span><span class="rn"></span>`; lg.appendChild(e); }
    [...here, ...rest].forEach(p => {
      const atHere = p.checkin_branch === b.id, elsewhere = p.checkin_id && !atHere;
      const can = p.checkin_id ? isManagerOf(p.checkin_branch) : isManagerOf(b.id);
      const row = document.createElement(can ? "button" : "div"); row.className = "lr" + (atHere ? "" : " muted"); if (can) row.type = "button";
      const label = atHere ? `${hm(p.checked_at)} 출근` : elsewhere ? `${esc(p.checkin_branch_name)} 출근 · ${hm(p.checked_at)}` : p.on_leave ? `<span class="lvtag">연차</span>` : "출근 기록 없음";
      row.innerHTML = `<span class="d" style="font-family:var(--sans)">${esc(p.name)}</span><span class="c"><b>${label}</b>${p.edited ? `<span>관리자 수정</span>` : ""}</span><span class="rn"></span>`;
      if (can) row.onclick = () => openCk({ id: p.id, name: p.name }, d, p.checkin_id ? { id: p.checkin_id, checked_at: p.checked_at } : null, p.checkin_id ? p.checkin_branch : b.id);
      lg.appendChild(row);
    });
  });
  box.appendChild(lg);
}
/* 출근 기록 수정·추가 (지점 관리자·전체 관리자) */
let ckT = null, ckDate = null, ckRow = null, ckBranch = null;
function openCk(t, date, r, branchId) {
  ckT = t; ckDate = date; ckRow = r || null; ckBranch = branchId; $("ckErr").textContent = "";
  $("ckTitle").textContent = r ? "출근 기록 수정" : "출근 기록 추가";
  $("ckSub").textContent = `${t.name} 트레이너 · ${md(date)} (${dow(date)}) · ${BN(branchId)}`;
  $("ckTime").value = r ? hm(r.checked_at) : "09:00"; $("ckDel").hidden = !r; show($("ckSheet"));
}
$("ckForm").onsubmit = e => { e.preventDefault(); busy($("ckForm").querySelector(".primary"), async () => {
  const tm = $("ckTime").value; if (!tm) return $("ckErr").textContent = "출근 시간을 입력해주세요.";
  const at = new Date(`${ckDate}T${tm}:00+09:00`).toISOString();
  const { error } = ckRow ? await sb.from("checkins").update({ checked_at: at }).eq("id", ckRow.id)
    : await sb.from("checkins").insert({ trainer_id: ckT.id, branch_id: ckBranch, work_date: ckDate, checked_at: at });
  if (error) return $("ckErr").textContent = /duplicate|unique/i.test(error.message) ? "그날 다른 지점에 출근 기록이 있어요." : friendly(error);
  close(); toast("저장했어요"); refresh();
}); };
$("ckDel").onclick = () => confirmBtn($("ckDel"), "정말 삭제", () => busy($("ckDel"), async () => {
  const { error } = await sb.from("checkins").delete().eq("id", ckRow.id);
  if (error) return $("ckErr").textContent = friendly(error);
  close(); toast("삭제했어요"); refresh();
}));
$("wkBack").onclick = leaveWork;
$("wkPrev").onclick = () => { workDay = new Date(workDay); workDay.setDate(workDay.getDate() - 1); renderWork(); };
$("wkNext").onclick = () => { workDay = new Date(workDay); workDay.setDate(workDay.getDate() + 1); renderWork(); };
$("wkPick").onchange = e => { if (e.target.value) { workDay = parse(e.target.value); renderWork(); } };

/* ---------- 출석부: 선수 목록 ---------- */
let listFilter = null; // null | "pay" | "unc" | "pass" | "monthly" | "visit"
let showArchived = false, listSort = "name", listAnimKey = "";
try { const v = localStorage.getItem("solid.listSort"); if (["name", "left", "recent"].includes(v)) listSort = v; } catch (e) {}
const needsPay = a => status(a).chip[0] === "bad";
const hasUnc = a => ((stats[a.id] || {}).unchecked || 0) > 0;
const CHO_BASE = { "ㄲ": "ㄱ", "ㄸ": "ㄷ", "ㅃ": "ㅂ", "ㅆ": "ㅅ", "ㅉ": "ㅈ" };
const IDX = "ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ".split("");
const choOf = n => { const c = cho(n || "")[0] || "#"; const b = CHO_BASE[c] || c; return IDX.includes(b) ? b : "#"; };
const lastLesson = a => { let m = ""; for (const k in recent) if (k.startsWith(a.id + "-") && recent[k] > m) m = recent[k]; return m; };
/* 남은 회차 원: 마지막 회차권 크기를 기준으로 채움 */
function ringHtml(a, s) {
  const units = paysOf(a).filter(p => p.kind === "pass" || p.kind === "trial" || p.kind === "carry");
  const size = units.length ? Math.max(1, units[units.length - 1].count) : 10;
  const f = Math.max(0, Math.min(1, s.left / size)), r = 15, c = +(2 * Math.PI * r).toFixed(2);
  const k = s.left <= 0 ? "bad" : s.left <= 2 ? "warn" : "";
  return `<span class="ring ${k}" aria-label="${esc(s.chip[1])}"><svg viewBox="0 0 38 38" aria-hidden="true"><circle cx="19" cy="19" r="${r}" class="rt"/><circle cx="19" cy="19" r="${r}" class="rf" style="--c:${c};stroke-dasharray:${c};stroke-dashoffset:${(c * (1 - f)).toFixed(2)}"/></svg><em>${s.left < 0 ? "+" + (-s.left) : s.left}</em></span>`;
}
function renderList() {
  const q = $("aSearch").value.trim();
  const here = athletesHere();
  const need = here.filter(needsPay).length;
  const unc = here.reduce((s, a) => s + ((stats[a.id] || {}).unchecked || 0), 0);
  if ((listFilter === "pay" && !need) || (listFilter === "unc" && !unc)) listFilter = null;
  const pass = f => !f || (f === "pay" ? needsPay : f === "unc" ? hasUnc : a => a.plan === f);
  const fl = listFilter ? pass(listFilter) : () => true;
  let list = here.filter(a => match(a, q) && fl(a));
  const byName = (x, y) => x.name.localeCompare(y.name, "ko");
  if (listSort === "left") list.sort((x, y) => (x.plan === "pass" ? status(x).left : 1e6) - (y.plan === "pass" ? status(y).left : 1e6) || byName(x, y));
  else if (listSort === "recent") list.sort((x, y) => lastLesson(y).localeCompare(lastLesson(x)) || byName(x, y));
  else list.sort(byName);
  // 필터 칩 한 줄
  const chip = (key, cls, text, n) => `<button type="button" class="fchip2 ${cls}" data-f="${key}" aria-pressed="${listFilter === key}">${text}${n != null ? ` <b>${n}</b>` : ""}</button>`;
  $("summary").innerHTML = `<div class="fchips">${chip("", "", "전체", here.length)}${need ? chip("pay", "r", "결제 확인", need) : ""}${unc ? chip("unc", "y", "미체크", unc) : ""}${chip("pass", "", "회차권")}${chip("monthly", "", "월 정산")}${chip("visit", "", "매회 결제")}</div>
    <div class="lsort"><span>${list.length}명${listFilter || q ? " 보는 중" : ""}</span><label><select id="lSort" aria-label="정렬"><option value="name">이름순</option><option value="left">남은 회차 적은 순</option><option value="recent">최근 수업순</option></select></label></div>`;
  $("summary").querySelectorAll(".fchip2").forEach(b => { b.setAttribute("aria-pressed", (listFilter || "") === b.dataset.f); b.onclick = () => { const f = b.dataset.f || null; listFilter = listFilter === f ? null : f; renderList(); }; });
  $("lSort").value = listSort; $("lSort").onchange = e => { listSort = e.target.value; try { localStorage.setItem("solid.listSort", listSort); } catch (x) {} renderList(); };
  const box = $("list"); box.innerHTML = "";
  if (!curBranch) { box.innerHTML = `<div class="empty">배정된 지점이 없어요.<br>관리자에게 지점 배정을 요청하세요.</div>`; return; }
  const arch = archivedHere();
  const archBtn = () => {
    if (!arch.length) return;
    const b = document.createElement("button"); b.type = "button"; b.className = "archtoggle";
    b.textContent = showArchived ? `보관된 선수 ${arch.length}명 접기` : `보관된 선수 ${arch.length}명`;
    b.onclick = () => { showArchived = !showArchived; renderList(); };
    box.appendChild(b);
    if (showArchived) {
      const w = document.createElement("div"); w.className = "plist";
      arch.filter(a => match(a, q)).sort(byName).forEach(a => {
        const r = document.createElement("button"); r.className = "prow archived";
        r.innerHTML = `<span class="n">${esc(a.name)}</span><span class="s">${esc(a.team)}${a.by ? " · " + ageText(a) : ""} · ${PLAN[a.plan]}</span><span class="st"><span class="chip plain">보관됨</span></span>`;
        r.onclick = () => openLedger(a.id); w.appendChild(r);
      });
      box.appendChild(w);
    }
  };
  if (!here.length) { box.innerHTML = `<div class="empty">아직 등록된 선수가 없어요.<br>아래 <b>+ 선수 등록</b>으로 시작하세요.</div>`; archBtn(); return; }
  if (!list.length) {
    const canNew = q && !listFilter && /[가-힣a-zA-Z]/.test(q) && !/[ㄱ-ㅎㅏ-ㅣ]/.test(q);
    box.innerHTML = `<div class="empty">${q ? `'${esc(q)}'에 맞는 선수가 없어요.` : "해당하는 선수가 없어요."}${canNew ? `<br><button type="button" class="emptyact" id="emptyNew">+ '${esc(q)}' 선수 등록</button>` : ""}</div>`;
    if (canNew) $("emptyNew").onclick = () => { openAthForm(null); $("aName").value = q; $("aTeam").focus(); };
    archBtn(); return;
  }
  // 처음 들어올 때·필터·정렬이 바뀔 때만 차례로 나타나기
  const key = `${curBranch}|${listFilter}|${listSort}|${q ? "q" : ""}`, anim = key !== listAnimKey; listAnimKey = key;
  const wrap = document.createElement("div"); wrap.className = "alist" + (anim ? " anim" : "");
  const grouped = false; // 초성 묶음은 쓰지 않음 (검색으로 찾기)
  let lastG = "", n = 0;
  list.forEach(a => {
    if (grouped) { const g = choOf(a.name); if (g !== lastG) { lastG = g; const h = document.createElement("div"); h.className = "agrp"; h.id = "grp-" + g; h.textContent = g; wrap.appendChild(h); } }
    const s = status(a), u = (stats[a.id] || {}).unchecked || 0;
    const b = document.createElement("button"); b.type = "button"; b.className = "arow";
    if (anim && n < 14) b.style.animationDelay = `${n * 28}ms`; n++;
    const right = a.plan === "pass" ? ringHtml(a, s) : `<span class="atxt ${s.chip[0] === "bad" ? "bad" : ""}">${esc(s.chip[1])}</span>`;
    b.innerHTML = `<span class="av ${a.plan}" aria-hidden="true">${esc((a.name || "?")[0])}</span><span class="anm"><b>${esc(a.name)}${u ? `<i class="udot" title="미체크 ${u}건"></i>` : ""}</b><span>${esc(a.team)}${a.by ? " · " + ageText(a) : ""} · ${PLAN[a.plan]}${athleteBr[a.id] && athleteBr[a.id].size > 1 ? " · 여러 지점" : ""}</span></span>${right}`;
    b.onclick = () => openLedger(a.id); wrap.appendChild(b);
  });
  box.appendChild(wrap);
  archBtn();
}
async function openLedger(id) {
  if (layer() !== "ledger") history.pushState({ layer: "ledger" }, "");
  ledgerId = id; ledgerLessons = null; lgFxKey = ""; lgFxPrev = null; lgFutOpen = false; render(); window.scrollTo(0, 0);
  try { await loadLedger(id); } catch (e) { toast(friendly(e), true); }
  if (ledgerId === id) render();
}

/* ---------- 출석부: 선수별 장부 ---------- */
function payLabel(p) {
  if (p.kind === "trial") return "체험수업 결제";
  if (p.kind === "carry") return `이전 ${p.count}회권 이어서 (${p.used}회 사용)`;
  if (p.kind === "pass") return `${p.count}회권 결제`;
  if (p.kind === "month") return `${Number(p.month.slice(5))}월분 정산 (${p.count}회)`;
  const l = (ledgerLessons || []).find(x => x.id === p.lessonId); return `1회 결제${l ? ` · ${md(l.date)} 수업` : ""}`;
}
function renderLedger() {
  const a = A(ledgerId); if (!a) { ledgerId = null; return render(); }
  $("lgName").textContent = a.name;
  // 이름 아래 정보 칩
  const sub = $("lgSub"); sub.className = "lgchips"; sub.innerHTML = "";
  const chip = (t, c) => { const e = document.createElement("span"); if (c) e.className = c; e.textContent = t; sub.appendChild(e); };
  if (a.archived) chip("보관됨", "x");
  const brs = [...(athleteBr[a.id] || [])].map(BN).join("·"); if (brs) chip(brs, "b");
  chip([a.team, a.by ? ageText(a) : ""].filter(Boolean).join(" · "));
  chip(`${PLAN[a.plan]} · ${won(a.price)}`);
  $("summary").innerHTML = "";
  const box = $("list");
  if (!ledgerLessons) { box.innerHTML = `${SKEL()}`; return; }
  const s = status(a); const ls = ledgerLessons.slice().sort(sortL); const map = rounds(a, ls); const today = todayIso();
  // 상태 카드: 넉넉하면 파랑, 2회 이하 주황, 0회 이하·미정산 빨강
  let tone = "blue", ring = null, big = "", unit = "", lbl = "", line = "", need = false;
  if (a.plan === "pass") {
    const lastL = ls.filter(l => l.date <= today && charged(l.att[a.id])).pop();
    tone = s.left <= 0 ? "red" : s.left <= 2 ? "orange" : "blue"; need = s.left <= 0;
    lbl = "남은 회차"; big = String(s.left); unit = `/ ${s.total}회`;
    line = s.left < 0 ? `${-s.left}회 초과 · 재등록이 필요해요` : s.left === 0 ? "다 썼어요 · 재등록이 필요해요" : `${s.total - s.left}회 사용${lastL ? ` · 마지막 ${md(lastL.date)} 출석` : ""}`;
    ring = { v: Math.max(0, s.left), t: s.total };
  } else if (a.plan === "monthly") {
    need = s.open.length > 0; tone = need ? "red" : "blue";
    lbl = "이번 달 진행"; big = `${s.n}`; unit = "회"; line = need ? `미정산 ${s.open.map(m => Number(m.slice(5)) + "월").join(", ")}` : `이번 달 ${won(s.n * a.price)}`;
  } else {
    need = s.unpaid > 0; tone = need ? "red" : "blue";
    lbl = "미결제"; big = `${s.unpaid}`; unit = "건"; line = need ? "결제를 기록해 주세요" : "결제 완료";
  }
  const C = 2 * Math.PI * 36;
  const hero = document.createElement("div"); hero.className = `lghero ${tone}`;
  hero.innerHTML = `${ring ? `<div class="lgring" aria-hidden="true"><svg viewBox="0 0 86 86"><circle class="rt" cx="43" cy="43" r="36"/><circle class="rf" cx="43" cy="43" r="36" style="stroke-dasharray:${C};stroke-dashoffset:${C}"/></svg><em>${esc(big)}</em></div>` : ""}
    <div class="ht"><span class="l">${lbl}</span><b><span class="bv">${esc(big)}</span><small>${unit}</small></b><span class="s">${esc(line)}</span>${need ? `<button type="button" class="pb">+ 결제 추가</button>` : ""}</div>`;
  if (need) hero.querySelector(".pb").onclick = () => openPay(a);
  const TABS = [["pay", "결제 기록"], ["ms", "측정 기록"], ["info", "선수 정보"]];
  box.innerHTML = "";
  box.appendChild(hero);
  box.insertAdjacentHTML("beforeend", `<div class="lgtabs" role="tablist">${TABS.map(([k, t]) => `<button type="button" role="tab" data-k="${k}" aria-selected="${ledgerTab === k}">${t}</button>`).join("")}</div>`);
  box.querySelectorAll(".lgtabs button").forEach(b => b.onclick = () => { ledgerTab = b.dataset.k; try { localStorage.setItem("solid.lgtab", ledgerTab); } catch (e) {} renderLedger(); });
  // 효과: 원이 그려지고 숫자가 총 회차에서 남은 회차로 (같은 선수·같은 값이면 다시 안 함)
  const fxKey = `${a.id}|${big}|${ring ? ring.t : ""}`, rf = hero.querySelector(".rf");
  const reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const target = ring ? C * (1 - (ring.t ? Math.min(1, ring.v / ring.t) : 0)) : 0;
  if (ring && !reduce && lgFxKey !== fxKey) {
    const from = lgFxPrev && lgFxPrev.id === a.id ? lgFxPrev : { v: ring.t, off: 0 };
    rf.style.strokeDashoffset = from.off;
    requestAnimationFrame(() => requestAnimationFrame(() => { rf.classList.add("go"); rf.style.strokeDashoffset = target; }));
    const bv = hero.querySelector(".bv"), em = hero.querySelector(".lgring em"), t0 = performance.now(), v0 = from.v, v1 = Number(big);
    const step = now => { const k = Math.min(1, (now - t0) / 900), e = 1 - Math.pow(1 - k, 3), v = Math.round(v0 + (v1 - v0) * e); bv.textContent = em.textContent = v; if (k < 1 && bv.isConnected) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  } else if (rf) rf.style.strokeDashoffset = target;
  lgFxKey = fxKey; lgFxPrev = ring ? { id: a.id, v: Number(big), off: target } : null;
  if (ledgerTab === "info") return renderInfo(a, box);
  if (ledgerTab === "ms") return renderMs(a, box);
  if (!need) { const addP = document.createElement("button"); addP.type = "button"; addP.className = "lgadd"; addP.textContent = "+ 결제 추가"; addP.onclick = () => openPay(a); box.appendChild(addP); }

  const rows = [...ls.map(l => ({ t: "l", date: l.date, k: toMin(l.start), l })), ...paysOf(a).map(p => ({ t: "p", date: p.date, k: -1, p }))]
    .sort((x, y) => y.date.localeCompare(x.date) || y.k - x.k); // 최신 순
  const lg = document.createElement("div"); lg.className = "ledger lgtl";
  if (!rows.length) lg.innerHTML = `<div class="hint" style="text-align:center;padding:20px">아직 기록이 없어요</div>`;
  let lastM = "";
  // 앞으로 예정된 수업은 접어두기 (눌러서 펼침)
  const futN = rows.filter(r => r.t === "l" && r.date > today).length;
  if (futN) {
    const fb = document.createElement("button"); fb.type = "button"; fb.className = "lgfut"; fb.setAttribute("aria-expanded", lgFutOpen);
    fb.innerHTML = `<span>앞으로 예정 ${futN}개</span><b>${lgFutOpen ? "접기 ▴" : "펼치기 ▾"}</b>`;
    fb.onclick = () => { lgFutOpen = !lgFutOpen; lgFxKey = lgFxKey; renderLedger(); };
    lg.appendChild(fb);
  }
  rows.forEach(r => {
    if (!lgFutOpen && r.t === "l" && r.date > today) return;
    const m = r.date.slice(0, 7);
    if (m !== lastM) { lastM = m; const mb = document.createElement("div"); mb.className = "monthbar"; mb.textContent = `${m.slice(0, 4)}년 ${Number(m.slice(5))}월`; lg.appendChild(mb); }
    const b = document.createElement("button"); b.type = "button";
    if (r.t === "p") {
      const p = r.p; b.className = "lgpay";
      const u = map.use && map.use[p.id];
      b.innerHTML = `<span class="ic" aria-hidden="true">₩</span><span class="tx"><b>${payLabel(p)}</b><span>${md(p.date)} ${dow(p.date)} · ${p.kind === "carry" ? `${p.used + 1}회차부터 앱에서 기록` : `${p.method} · ${won(p.price + p.vat)}${p.vat ? " (부가세 포함)" : ""}`}${p.memo ? " · " + esc(p.memo) : ""}</span></span><span class="pg">${u != null ? `${u}/${p.count} 사용` : p.kind === "carry" ? "이월" : "결제"}</span>`;
      b.onclick = () => openPay(a, p);
    } else {
      const l = r.l, x = l.att[a.id], future = l.date > today;
      const label = x && x.by ? `${esc(AN(x.by))} 출석 · 이 회차권 사용` : x && x.ct ? `출석 · ${esc(AN(x.ct))} 회차` : x ? (x.s === "prev" ? "출석 · 이전 결제분" : ST[x.s]) + (x.s === "same" ? (x.deduct ? " (차감)" : " (미차감)") : "") : future ? "예정" : "미체크";
      const st = future ? "fut" : !x ? "unc" : x.s;
      b.className = `lgti ${st}` + (x && !charged(x) ? " muted" : "");
      const rn = map[l.id] || (x && x.s === "prev" ? "이전" : x && x.ct ? `${esc(AN(x.ct))} 회차` : "");
      b.innerHTML = `<span class="dot" aria-hidden="true"></span><span class="tx"><b>${label}</b><span>${md(l.date)} ${dow(l.date)} · ${l.branch !== curBranch ? `<em>${esc(BN(l.branch))}</em> · ` : ""}${l.start} ${LABEL[l.type]} · ${esc(TN(l.trainer))}${x && x.memo ? " · " + esc(x.memo) : ""}</span></span>
        ${st === "unc" ? `<span class="ckb">체크하기 ›</span>` : rn ? `<span class="bd${rn === "초과" ? " x" : /회차$/.test(rn) && !x?.ct ? " n" : ""}">${rn}</span>` : ""}`;
      const who = x && x.by ? A(x.by) : a, lx = x && x.by ? { ...l, ids: [x.by], att: { [x.by]: { s: "present", deduct: true, memo: x.memo, ct: a.id } } } : l;
      if (!future) b.onclick = () => !who ? toast("수업한 선수를 찾을 수 없어요") : canEdit(l) ? openAtt(who, lx) : toast(`${TN(l.trainer)}의 수업이라 출석은 담당 트레이너가 기록해요.`);
      else b.disabled = true;
    }
    lg.appendChild(b);
  });
  box.appendChild(lg);
  box.insertAdjacentHTML("beforeend", `<p class="hint" style="margin:0">수업 줄을 누르면 출석·취소를 기록하고, 결제 줄을 누르면 수정할 수 있어요.</p>`);
}
let lgFxKey = "", lgFxPrev = null, lgFutOpen = false;

/* ---------- 장부 탭: 선수 정보 ---------- */
let ledgerTab = "pay", ledgerMs = [];
try { const t = localStorage.getItem("solid.lgtab"); if (["pay", "ms", "info"].includes(t)) ledgerTab = t; } catch (e) {}
const GEN = { M: "남", F: "여" };
function renderInfo(a, box) {
  const kv = [["이름", a.name], ["성별", a.gender ? GEN[a.gender] : "미입력"], ["나이", a.by ? ageText(a) : "미입력"], ["소속", a.team],
    ["지점", [...(athleteBr[a.id] || [])].map(BN).join(", ")], ["결제 방식", PLAN[a.plan]], ["회당 단가", won(a.price)]];
  if (a.archived) kv.push(["상태", "보관됨"]);
  const d = document.createElement("div"); d.className = "infobox";
  d.innerHTML = kv.map(([k, v]) => `<div class="kv2"><span>${k}</span><b>${esc(v)}</b></div>`).join("") + `<button type="button" class="tabadd" id="infoEdit">수정</button>`;
  box.appendChild(d); $("infoEdit").onclick = () => openAthForm(a);
}

/* ---------- 측정 기록 · 순위 ---------- */
let rankData = null, rankLoading = null;
const DIVN = { elem: "초등부", mid: "중등부", high: "고등부", adult: "성인부" };
const DIVA = { elem: "8~13살", mid: "14~16살", high: "17~19살", adult: "20살 이상" };
const divOf = age => age == null ? null : age <= 13 ? "elem" : age <= 16 ? "mid" : age <= 19 ? "high" : "adult";
const GN = { M: "남자", F: "여자" };
function loadRank() {
  if (rankData) return Promise.resolve(rankData);
  return rankLoading ||= sb.rpc("speed_rankings").then(({ data, error }) => { rankLoading = null; if (error) throw error; rankData = data || { div: {}, age: {} }; return rankData; });
}
const kmh = v => `${Number(v).toFixed(1)} km/h`;
function renderMs(a, box) {
  const add = document.createElement("button"); add.type = "button"; add.className = "tabadd"; add.textContent = "+ 기록 추가";
  add.onclick = () => openMs(a); 
  const ms = ledgerMs || [];
  if (!ms.length) { box.insertAdjacentHTML("beforeend", `<div class="empty">아직 측정 기록이 없어요.<br>무동력 트레드밀 최대 속도를 기록해보세요.</div>`); box.appendChild(add); return; }
  const best = ms.reduce((m, x) => Number(x.speed) > Number(m.speed) ? x : m, ms[0]);
  const card = document.createElement("div"); card.className = "mscard";
  card.innerHTML = `<div class="hint">최고 기록</div><div class="big num">${Number(best.speed).toFixed(1)}<span style="font-size:15px;color:var(--muted)"> km/h</span></div>
    <div class="hint">${md(best.measured_on)} 측정${best.age_at ? ` · ${best.age_at}살` : ""}</div><div class="mslines" id="msLines"><span class="hint">순위 확인 중…</span></div>`;
  box.appendChild(card);
  // 변화 그래프
  if (ms.length >= 2) {
    const pts = ms.slice().reverse(); const vals = pts.map(x => Number(x.speed));
    const lo = Math.floor(Math.min(...vals) - 1), hi = Math.ceil(Math.max(...vals) + 1), W = 320, H = 110, P = 26;
    const X = i => P + (pts.length === 1 ? 0 : i * (W - P * 2) / (pts.length - 1)), Y = v => H - 20 - (v - lo) / (hi - lo || 1) * (H - 40);
    const line = pts.map((x, i) => `${X(i).toFixed(1)},${Y(vals[i]).toFixed(1)}`).join(" ");
    const g = document.createElement("div"); g.className = "mschart";
    g.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="최대 속도 변화">
      <line x1="${P}" x2="${W - P}" y1="${H - 20}" y2="${H - 20}" stroke="var(--line)"/>
      <polyline points="${line}" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linejoin="round"/>
      ${pts.map((x, i) => `<circle cx="${X(i).toFixed(1)}" cy="${Y(vals[i]).toFixed(1)}" r="${i === pts.length - 1 ? 4.5 : 3}" fill="var(--accent)"/>`).join("")}
      <text x="${X(0)}" y="${H - 4}" font-size="11" fill="var(--muted)" text-anchor="start">${md(pts[0].measured_on)}</text>
      <text x="${X(pts.length - 1)}" y="${H - 4}" font-size="11" fill="var(--muted)" text-anchor="end">${md(pts[pts.length - 1].measured_on)}</text>
      <text x="${X(pts.length - 1)}" y="${(Y(vals[vals.length - 1]) - 9).toFixed(1)}" font-size="12" font-weight="700" fill="var(--fg)" text-anchor="end">${vals[vals.length - 1].toFixed(1)}</text>
    </svg>`;
    box.appendChild(g);
  }
  box.appendChild(add);
  const lg = document.createElement("div"); lg.className = "ledger";
  ms.forEach((x, i) => {
    const prev = ms[i + 1]; const diff = prev ? Number(x.speed) - Number(prev.speed) : 0;
    const b = document.createElement("button"); b.type = "button"; b.className = "lr";
    b.innerHTML = `<span class="d">${md(x.measured_on)}<small>${dow(x.measured_on)}</small></span><span class="c"><b>${kmh(x.speed)}${diff > 0 ? ` <span class="up">+${diff.toFixed(1)}</span>` : ""}</b><span>${x.age_at ? x.age_at + "살 · " : ""}${esc(TN(x.trainer_id))}${x.memo ? " · " + esc(x.memo) : ""}</span></span><span class="rn"></span>`;
    b.onclick = () => openMs(a, x); lg.appendChild(b);
  });
  box.appendChild(lg);
  // 순위 줄
  loadRank().then(rd => {
    const el = $("msLines"); if (!el || ledgerId !== a.id) return;
    if (!a.gender) { el.innerHTML = `<span class="hint">성별을 입력하면 순위를 볼 수 있어요</span>`; return; }
    const lines = [];
    const cdiv = a.by ? divOf(THIS_YEAR() - a.by + 1) : null;
    if (cdiv) {
      const arr = rd.div[`${cdiv}|${a.gender}`] || []; const i = arr.findIndex(r => r.id === a.id);
      if (i >= 0) lines.push(`<button type="button" class="msline" data-div="${cdiv}">${DIVN[cdiv]} ${GN[a.gender]} <b>${i + 1}위</b> <span>(${arr.length}명 중)</span></button>`);
    }
    const age = ms[0].age_at;
    if (age) {
      const mine = Math.max(...ms.filter(x => x.age_at === age).map(x => Number(x.speed)));
      const arr = (rd.age[`${a.gender}|${age}`] || []).map(Number);
      if (arr.length < 5) lines.push(`<span class="msline">${age}살 ${GN[a.gender]} · 비교 인원이 아직 적어요 (${arr.length}명)</span>`);
      else { const rank = arr.filter(v => v > mine).length + 1; lines.push(`<span class="msline">${age}살 ${GN[a.gender]} 중 <b>상위 ${Math.max(1, Math.ceil(rank / arr.length * 100))}%</b> <span>(${arr.length}명 중 ${rank}위)</span></span>`); }
    } else lines.push(`<span class="msline">나이를 입력하면 같은 나이와 비교할 수 있어요</span>`);
    el.innerHTML = lines.join("");
    el.querySelectorAll("button.msline").forEach(b => b.onclick = () => { rankG = a.gender; openRank(b.dataset.div); });
  }).catch(() => { const el = $("msLines"); if (el) el.innerHTML = ""; });
}
/* 측정 기록 입력 */
let msA = null, msRow = null;
function openMs(a, m) {
  msA = a; msRow = m || null; $("msErr").textContent = "";
  $("msTitle").textContent = m ? "측정 기록 수정" : `${a.name} 측정 기록`;
  $("msDate").value = m ? m.measured_on : todayIso(); $("msSpeed").value = m ? Number(m.speed).toFixed(1) : ""; $("msMemo").value = m ? m.memo : "";
  $("msDel").hidden = !m; show($("msSheet"));
}
$("msForm").onsubmit = e => { e.preventDefault(); busy($("msForm").querySelector(".primary"), async () => {
  const d = $("msDate").value, v = Number(String($("msSpeed").value).replace(",", "."));
  if (!d) return $("msErr").textContent = "측정일을 입력해주세요.";
  if (!(v >= 5 && v <= 45)) return $("msErr").textContent = "최대 속도 값을 다시 확인해주세요 (5~45 km/h).";
  const row = { athlete_id: msA.id, measured_on: d, speed: Math.round(v * 10) / 10, memo: $("msMemo").value.trim() };
  const { error } = msRow ? await sb.from("measurements").update(row).eq("id", msRow.id) : await sb.from("measurements").insert(row);
  if (error) return $("msErr").textContent = friendly(error);
  close(); toast("측정 기록을 저장했어요"); rankData = null; refresh();
}); };
$("msDel").onclick = () => confirmBtn($("msDel"), "정말 삭제", () => busy($("msDel"), async () => {
  const { error } = await sb.from("measurements").delete().eq("id", msRow.id);
  if (error) return $("msErr").textContent = friendly(error);
  close(); toast("삭제했어요"); rankData = null; refresh();
}));

/* 순위 화면 */
let rankOpen = false, rankDiv = null, rankG = "M";
function openRank(div) {
  if (layer() !== "rank" && layer() !== "rankdiv") history.pushState({ layer: "rank" }, "");
  rankOpen = true; rankDiv = null;
  if (div) { history.pushState({ layer: "rankdiv" }, ""); rankDiv = div; }
  render(); window.scrollTo(0, 0);
}
async function renderRank() {
  $("rkTitle").textContent = rankDiv ? `${DIVN[rankDiv]} 최대 속도 순위` : "최대 속도 순위";
  $("rkSeg").hidden = !rankDiv;
  $("rkM").setAttribute("aria-pressed", rankG === "M"); $("rkF").setAttribute("aria-pressed", rankG === "F");
  const box = $("list"); $("summary").innerHTML = "";
  if (!rankData) {
    box.innerHTML = `${SKEL()}`;
    try { await loadRank(); } catch (e) { box.innerHTML = `<div class="empty">${esc(friendly(e))}</div>`; return; }
    if (!rankOpen) return;
  }
  box.innerHTML = "";
  if (!rankDiv) {
    $("summary").innerHTML = `<span class="hint">전 지점 · 무동력 트레드밀 최대 속도 · 부문을 눌러 순위를 보세요</span>`;
    const g = document.createElement("div"); g.className = "divgrid";
    ["elem", "mid", "high", "adult"].forEach(d => {
      const top = (rankData.div[`${d}|M`] || [])[0];
      const b = document.createElement("button"); b.type = "button"; b.className = "divcard";
      b.innerHTML = `<b>${DIVN[d]}</b><span class="hint">${DIVA[d]}</span><span class="dtop">${top ? `1위 ${Number(top.speed).toFixed(1)}` : "기록 없음"}</span>`;
      b.onclick = () => { history.pushState({ layer: "rankdiv" }, ""); rankDiv = d; render(); window.scrollTo(0, 0); };
      g.appendChild(b);
    });
    box.appendChild(g); return;
  }
  const arr = rankData.div[`${rankDiv}|${rankG}`] || [];
  $("summary").innerHTML = `<span>${DIVN[rankDiv]} ${GN[rankG]} ${arr.length}명</span><span class="hint">${DIVA[rankDiv]} · 전 지점</span>`;
  if (!arr.length) { box.innerHTML = `<div class="empty">아직 ${DIVN[rankDiv]} ${GN[rankG]} 기록이 없어요.</div>`; return; }
  const lg = document.createElement("div"); lg.className = "ledger rank";
  const MED = ["🥇", "🥈", "🥉"]; let prev = null, shown = 0;
  arr.forEach((r, i) => {
    const sp = Number(r.speed); const rk = prev === sp ? shown : i + 1; prev = sp; shown = rk;
    const row = document.createElement(r.open ? "button" : "div"); row.className = "lr rkrow"; if (r.open) row.type = "button";
    row.innerHTML = `<span class="rk">${rk <= 3 ? MED[rk - 1] : ""}<b>${rk}</b></span><span class="c"><b>${esc(r.name)}</b><span>${esc(r.team || "")}${r.branch ? " · " + esc(r.branch) : ""}</span></span><span class="rn num">${sp.toFixed(1)}</span>`;
    if (r.open) row.onclick = () => { rankOpen = false; rankDiv = null; ledgerTab = "ms"; tab = "roll"; openLedger(r.id); };
    lg.appendChild(row);
  });
  box.appendChild(lg);
}
$("rankBtn").onclick = () => { rankG = "M"; openRank(); };
$("rkBack").onclick = () => history.back();
$("rkM").onclick = () => { rankG = "M"; renderRank(); };
$("rkF").onclick = () => { rankG = "F"; renderRank(); };

/* ---------- 관리 화면 (앱 관리자) ---------- */
let mgrOpen = false, mgrTab = "branch", mgrDetail = null, mgrFilter = "all";
const homeBranch = t => t.position === "ceo" ? null : [...(trainerBr[t.id] || [])][0] || null;
const isMgr = (t, b) => !!(managerBr[t.id] && managerBr[t.id].has(b));
function openMgr() { if (layer() !== "mgr" && layer() !== "mgrd") history.pushState({ layer: "mgr" }, ""); mgrOpen = true; mgrDetail = null; render(); window.scrollTo(0, 0); }
function openMgrDetail(d) { history.pushState({ layer: "mgrd" }, ""); mgrDetail = d; render(); window.scrollTo(0, 0); }
function renderMgr() {
  $("mgTabs").hidden = !!mgrDetail;
  $("mgTabs").querySelectorAll("button").forEach(b => b.setAttribute("aria-selected", b.dataset.k === mgrTab));
  $("summary").innerHTML = ""; const box = $("list"); box.innerHTML = "";
  if (mgrDetail && mgrDetail.kind === "branch") return renderBranchDetail(box, B(mgrDetail.id));
  if (mgrDetail && (mgrDetail.kind === "trainer" || mgrDetail.kind === "new")) return renderTrainerDetail(box, mgrDetail.kind === "new" ? null : T(mgrDetail.id));
  $("mgTitle").textContent = "관리";
  if (mgrTab === "branch") {
    const lg = document.createElement("div"); lg.className = "plist";
    branches.forEach(b => {
      const inB = trainers.filter(t => t.active && t.position !== "ceo" && homeBranch(t) === b.id);
      const mg = inB.filter(t => isMgr(t, b.id)).map(t => t.name);
      const n = athletes.filter(a => !a.archived && inBranch(athleteBr, a.id, b.id)).length;
      const row = document.createElement("button"); row.className = "prow";
      row.innerHTML = `<span class="n">${esc(b.name)}</span><span class="s">관리자 ${mg.length ? esc(mg.join(", ")) : "없음"} · 트레이너 ${inB.length}명 · 선수 ${n}명</span><span class="st"><span class="chev">›</span></span>`;
      row.onclick = () => openMgrDetail({ kind: "branch", id: b.id }); lg.appendChild(row);
    });
    box.appendChild(lg);
    const open = document.createElement("button"); open.type = "button"; open.className = "tabadd"; open.textContent = "+ 지점 추가";
    const add = document.createElement("div"); add.className = "addrow2"; add.hidden = true;
    add.innerHTML = `<input id="mgBrNew" placeholder="새 지점 이름 (예: 강남점)" aria-label="새 지점 이름"><button type="button" id="mgBrAdd">추가</button><button type="button" class="ghost" id="mgBrCancel">취소</button>`;
    box.appendChild(open); box.appendChild(add);
    open.onclick = () => { open.hidden = true; add.hidden = false; $("mgBrNew").focus(); };
    $("mgBrCancel").onclick = () => { add.hidden = true; open.hidden = false; $("mgBrNew").value = ""; };
    $("mgBrAdd").onclick = () => busy($("mgBrAdd"), async () => {
      const name = $("mgBrNew").value.trim(); if (!name) return toast("지점 이름을 입력해주세요", true);
      const { error } = await sb.from("branches").insert({ name }); if (error) return toast(friendly(error), true);
      toast(`${name}을(를) 추가했어요`); refresh();
    });
    return;
  }
  // 트레이너 관리
  const f = document.createElement("select"); f.className = "tpwho"; f.setAttribute("aria-label", "지점 필터");
  f.innerHTML = `<option value="all">전체 지점</option>` + branches.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join("");
  f.value = String(mgrFilter); f.onchange = () => { mgrFilter = f.value === "all" ? "all" : Number(f.value); renderMgr(); };
  box.appendChild(f);
  const lg = document.createElement("div"); lg.className = "ledger";
  const byName = (x, y) => x.name.localeCompare(y.name, "ko");
  const line = (t, showBranch) => {
    const hb = homeBranch(t); const tags = [];
    if (t.position === "ceo") tags.push("전 지점"); else if (showBranch) tags.push(hb ? BN(hb) : "지점 없음");
    if (hb && isMgr(t, hb)) tags.push("지점 관리자"); if (t.role === "admin") tags.push("앱 관리자");
    if (!t.linked) tags.push("가입 전");
    const b = document.createElement("button"); b.type = "button"; b.className = "lr tline" + (t.active ? "" : " muted");
    b.innerHTML = `<span class="d" style="font-family:var(--sans)">${esc(t.name)}</span><span class="c"><b style="font-weight:500">${esc(tags.join(" · "))}</b></span><span class="rn chev">›</span>`;
    b.onclick = () => openMgrDetail({ kind: "trainer", id: t.id }); return b;
  };
  const head = (text, cls) => { const d = document.createElement("div"); d.className = cls; d.textContent = text; lg.appendChild(d); };
  const none = () => { const d = document.createElement("div"); d.className = "lr muted tline"; d.innerHTML = `<span class="d"></span><span class="c"><span>없음</span></span><span class="rn"></span>`; lg.appendChild(d); };
  // 대표
  const ceos = trainers.filter(t => t.active && t.position === "ceo").sort(byName);
  if (ceos.length) { head(`대표`, "grphead"); ceos.forEach(t => lg.appendChild(line(t))); }
  // 지점별: 정직원(지점 관리자 먼저, 가나다) → 강사(가나다)
  branches.filter(b => b.active && (mgrFilter === "all" || b.id === mgrFilter)).forEach(b => {
    head(b.name, "grphead");
    const inB = trainers.filter(t => t.active && t.position !== "ceo" && homeBranch(t) === b.id);
    [["staff", "정직원"], ["instructor", "강사"]].forEach(([k, label]) => {
      const list = inB.filter(t => t.position === k).sort((x, y) => (isMgr(y, b.id) - isMgr(x, b.id)) || byName(x, y));
      head(`${label} ${list.length}명`, "monthbar");
      if (!list.length) none(); else list.forEach(t => lg.appendChild(line(t)));
    });
  });
  // 지점 없는 사람 (예외)
  const lost = trainers.filter(t => t.active && t.position !== "ceo" && !homeBranch(t));
  if (lost.length && mgrFilter === "all") { head("지점 미지정", "grphead"); lost.sort(byName).forEach(t => lg.appendChild(line(t, true))); }
  // 퇴사
  const gone = trainers.filter(t => !t.active && (mgrFilter === "all" || homeBranch(t) === mgrFilter)).sort(byName);
  if (gone.length) { head(`퇴사 ${gone.length}명`, "grphead"); gone.forEach(t => lg.appendChild(line(t, true))); }
  box.appendChild(lg);
  const add = document.createElement("button"); add.type = "button"; add.className = "tabadd"; add.textContent = "+ 트레이너 추가";
  add.onclick = () => openMgrDetail({ kind: "new" }); box.appendChild(add);
}
function renderBranchDetail(box, b) {
  if (!b) { mgrDetail = null; return renderMgr(); }
  $("mgTitle").textContent = b.name;
  const staff = trainers.filter(t => t.active && t.position === "staff" && homeBranch(t) === b.id).sort((x, y) => x.name.localeCompare(y.name, "ko"));
  const inB = trainers.filter(t => t.active && t.position !== "ceo" && homeBranch(t) === b.id);
  const cur = staff.find(t => isMgr(t, b.id));
  const d = document.createElement("div"); d.className = "infobox form";
  d.innerHTML = `<div class="field"><label for="bdName">지점 이름</label><input id="bdName"></div>
    <div class="field"><label for="bdMgr">지점 관리자 (정직원만)</label><select id="bdMgr"><option value="">없음</option>${staff.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join("")}</select></div>
    <button type="button" class="primary" id="bdSave">저장</button>`;
  box.appendChild(d);
  $("bdName").value = b.name; $("bdMgr").value = cur ? String(cur.id) : "";
  $("bdSave").onclick = () => busy($("bdSave"), async () => {
    const name = $("bdName").value.trim(); if (!name) return toast("지점 이름을 입력해주세요", true);
    if (name !== b.name) { const { error } = await sb.from("branches").update({ name }).eq("id", b.id); if (error) return toast(friendly(error), true); }
    const want = Number($("bdMgr").value) || null;
    for (const t of staff) {
      const on = t.id === want;
      if (on !== isMgr(t, b.id)) { const { error } = await sb.from("trainer_branches").update({ is_manager: on }).eq("trainer_id", t.id).eq("branch_id", b.id); if (error) return toast(friendly(error), true); }
    }
    toast("저장했어요"); refresh();
  });
  const lg = document.createElement("div"); lg.className = "ledger";
  lg.innerHTML = `<div class="monthbar">소속 트레이너 ${inB.length}명</div>`;
  inB.sort((x, y) => (x.position === y.position ? x.name.localeCompare(y.name, "ko") : x.position === "staff" ? -1 : 1)).forEach(t => {
    const r = document.createElement("button"); r.type = "button"; r.className = "lr";
    r.innerHTML = `<span class="d" style="font-family:var(--sans)">${esc(t.name)}</span><span class="c"><b style="font-weight:500">${POS[t.position]}${isMgr(t, b.id) ? " · 지점 관리자" : ""}</b></span><span class="rn chev">›</span>`;
    r.onclick = () => openMgrDetail({ kind: "trainer", id: t.id }); lg.appendChild(r);
  });
  box.appendChild(lg);
}
function renderTrainerDetail(box, t) {
  $("mgTitle").textContent = t ? `${t.name} 트레이너` : "트레이너 추가";
  const hb = t ? homeBranch(t) : (mgrFilter !== "all" ? mgrFilter : (branches[0] || {}).id);
  const self = t && t.id === me.id;
  const d = document.createElement("div"); d.className = "infobox form";
  d.innerHTML = `<div class="field"><label for="tdName">이름</label><input id="tdName" placeholder="예: 홍길동"></div>
    <div class="field"><label for="tdEmail">가입 이메일</label><input id="tdEmail" type="email" inputmode="email" ${t && t.linked ? "disabled" : ""}>${t && t.linked ? `<span class="hint">가입을 마쳐서 이메일은 바꿀 수 없어요</span>` : ""}</div>
    <div class="two"><div class="field"><label for="tdPos">직급</label><select id="tdPos"><option value="ceo">대표</option><option value="staff">정직원</option><option value="instructor">강사</option></select></div>
    <div class="field"><label for="tdBr">소속 지점</label><select id="tdBr">${branches.filter(b => b.active).map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join("")}</select></div></div>
    <label class="tdmgr" id="tdMgrBox"><input type="checkbox" id="tdMgr"> 소속 지점의 지점 관리자</label>
    <p class="err" id="tdErr" role="alert"></p>
    <button type="button" class="primary" id="tdSave">${t ? "저장" : "추가"}</button>`;
  box.appendChild(d);
  $("tdName").value = t ? t.name : ""; $("tdEmail").value = t ? t.email : "";
  $("tdPos").value = t ? t.position : "staff"; if (hb) $("tdBr").value = String(hb);
  $("tdMgr").checked = !!(t && hb && isMgr(t, hb));
  const sync = () => {
    const p = $("tdPos").value; const ceo = p === "ceo";
    $("tdBr").disabled = ceo; if (ceo) { if (![...$("tdBr").options].some(o => o.value === "all")) $("tdBr").insertAdjacentHTML("afterbegin", `<option value="all">전 지점</option>`); $("tdBr").value = "all"; }
    else { const o = $("tdBr").querySelector('option[value="all"]'); if (o) { o.remove(); $("tdBr").value = String(hb || (branches[0] || {}).id); } }
    $("tdMgrBox").hidden = p !== "staff"; if (p !== "staff") $("tdMgr").checked = false;
  };
  $("tdPos").onchange = sync; sync();
  if (self) { $("tdPos").disabled = true; }
  $("tdSave").onclick = () => busy($("tdSave"), async () => {
    const name = $("tdName").value.trim().replace(/\s*트레이너$/, ""), email = $("tdEmail").value.trim().toLowerCase(), pos = $("tdPos").value;
    if (!name) return $("tdErr").textContent = "이름을 입력해주세요.";
    if ((!t || !t.linked) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return $("tdErr").textContent = "가입할 이메일을 정확히 입력해주세요.";
    const br = pos === "ceo" ? null : Number($("tdBr").value);
    const { data, error } = await sb.rpc("admin_save_trainer", { p_id: t ? t.id : null, p_name: name, p_email: email || null, p_position: pos, p_branch: br, p_manager: $("tdMgr").checked });
    if (error) return $("tdErr").textContent = /duplicate|unique/i.test(error.message) ? "이미 등록된 이메일이에요." : error.message.replace(/^.*?: /, "");
    toast(t ? "저장했어요" : `${name} 트레이너를 추가했어요. 이 이메일로 '처음 가입'하면 돼요.`);
    if (!t) { mgrDetail = { kind: "trainer", id: data }; history.replaceState({ layer: "mgrd" }, ""); }
    refresh();
  });
  if (!t) return;
  // 계정 관리
  const acts = document.createElement("div"); acts.className = "infobox form";
  acts.innerHTML = `<div class="monthbar" style="padding:0">계정</div>
    ${!t.linked ? `<span class="hint">아직 가입 전이에요. 위 이메일로 '처음 가입'하면 연결돼요.</span>`
      : self ? `<span class="hint">본인 비밀번호는 설정(⚙️) → 비밀번호 변경에서 바꿀 수 있어요.</span>`
      : `<button type="button" class="secondary" id="tdPwOpen">비밀번호 초기화</button>
         <div id="tdPwBox" hidden style="display:grid;gap:6px"><span class="hint">아래 임시 비밀번호로 바뀌어요. 버튼을 누르기 전에는 바뀌지 않아요.</span>
         <div class="pwbox"><input type="text" id="tdPw" autocomplete="off" aria-label="임시 비밀번호"><button type="button" id="tdPwGo">이 값으로 바꾸기</button></div></div>`}
    ${self ? "" : `<div style="display:flex;gap:8px"><button type="button" class="secondary" id="tdAct">${t.active ? "퇴사 처리" : "복귀"}</button><button type="button" class="secondary danger" id="tdDel">삭제</button></div>`}`;
  box.appendChild(acts);
  if ($("tdPwOpen")) $("tdPwOpen").onclick = () => {
    const box = $("tdPwBox"); box.hidden = !box.hidden;
    $("tdPwOpen").textContent = box.hidden ? "비밀번호 초기화" : "닫기";
    if (!box.hidden && !$("tdPw").value) $("tdPw").value = "solid" + String(Math.floor(1000 + Math.random() * 9000));
  };
  if ($("tdPw")) {
    $("tdPwGo").onclick = () => confirmBtn($("tdPwGo"), "정말 초기화", () => busy($("tdPwGo"), async () => {
      const v = $("tdPw").value.trim(); if (v.length < 6) return toast("임시 비밀번호는 6자 이상으로 정해주세요", true);
      const { error } = await sb.rpc("admin_reset_password", { p_id: t.id, p_password: v });
      if (error) return toast(error.message.replace(/^.*?: /, ""), true);
      toast(`${t.name} 님 임시 비밀번호: ${v} — 알려드린 뒤 로그인해서 바꾸라고 안내해주세요.`);
    }));
  }
  if ($("tdAct")) $("tdAct").onclick = () => confirmBtn($("tdAct"), t.active ? "정말 퇴사 처리" : "정말 복귀", () => busy($("tdAct"), async () => {
    const { error } = await sb.from("trainers").update({ active: !t.active }).eq("id", t.id);
    if (error) return toast(friendly(error), true); toast(t.active ? "퇴사 처리했어요" : "복귀했어요"); refresh();
  }));
  if ($("tdDel")) $("tdDel").onclick = () => confirmBtn($("tdDel"), "정말 삭제", () => busy($("tdDel"), async () => {
    const { error } = await sb.rpc("delete_trainer", { p_id: t.id });
    if (error) return toast(error.message.replace(/^.*?: /, ""), true);
    toast(`${t.name} 트레이너를 삭제했어요`); history.back(); refresh();
  }));
}
$("mgrBtn").onclick = () => { salOpen = false; salWho = null; lvOpen = false; lvWho = null; openMgr(); };
$("mgBack").onclick = () => history.back();
$("mgTabs").querySelectorAll("button").forEach(b => b.onclick = () => { mgrTab = b.dataset.k; renderMgr(); });

/* ---------- 고정표 ---------- */
let templates = [], tplOpen = false, tplWd = 1, tplMode = false, tplTrainer = null;
const WD = ["일", "월", "화", "수", "목", "금", "토"];
const WD_ORDER = [1, 2, 3, 4, 5, 6, 0];
const tplOf = (wd, tid) => templates.filter(t => t.branch === curBranch && t.wd === wd && t.trainer === tid).sort((a, b) => toMin(a.start) - toMin(b.start));
const tplHere = wd => tplOf(wd, tplTrainer);
const myTpl = wd => tplOf(wd, me.id);
const tplWho = t => t.type === "team" ? `${t.team} · ${t.grade}` : t.ids.map(id => (A(id) || {}).name).filter(Boolean).join(", ") || "(선수 없음)";
function openTpl() {
  if (layer() !== "tpl") history.pushState({ layer: "tpl" }, "");
  tplOpen = true; tplWd = cur.getDay(); tplTrainer = me.id; render(); window.scrollTo(0, 0);
}
function leaveTpl() { if (layer() === "tpl") history.back(); else { tplOpen = false; render(); } }
function renderTpl() {
  const mgr = isManagerOf(curBranch);
  if (!mgr) tplTrainer = me.id;
  $("tpTitle").textContent = `${tplTrainer === me.id ? "내 고정표" : `${TN(tplTrainer)} 고정표`} · ${BN(curBranch)}`;
  const who = $("tpWho"); who.hidden = !mgr;
  if (mgr) {
    const others = trainers.filter(t => t.id !== me.id && t.active && inBranch(trainerBr, t.id, curBranch)).sort((x, y) => x.name.localeCompare(y.name, "ko"));
    who.innerHTML = `<option value="${me.id}">나 (${esc(me.name)})</option>` + others.map(t => `<option value="${t.id}">${esc(t.name)} 트레이너</option>`).join("");
    if (![me.id, ...others.map(t => t.id)].includes(tplTrainer)) tplTrainer = me.id;
    who.value = String(tplTrainer);
  }
  const days = $("tpDays"); days.innerHTML = "";
  WD_ORDER.forEach(w => {
    const n = tplHere(w).length; const b = document.createElement("button"); b.type = "button";
    b.setAttribute("aria-pressed", w === tplWd); b.innerHTML = `${WD[w]}${n ? `<small>${n}</small>` : ""}`;
    b.onclick = () => { tplWd = w; renderTpl(); }; days.appendChild(b);
  });
  const list = tplHere(tplWd);
  $("summary").innerHTML = `<span>${WD[tplWd]}요일 고정 수업 ${list.length}개</span><span class="hint">스케줄에서 불러오기를 누르면 그날 수업으로 만들어져요</span>`;
  const box = $("list"); box.innerHTML = "";
  if (!list.length) { box.innerHTML = `<div class="empty">${WD[tplWd]}요일 고정 수업이 없어요.<br>아래 <b>+ 고정 수업 추가</b>로 등록해보세요.</div>`; return; }
  const sec = document.createElement("section"); sec.className = "section";
  list.forEach(t => {
    const can = canEdit({ trainer: t.trainer, branch: t.branch });
    const el = document.createElement("div"); el.className = `lesson ${t.type}`;
    el.innerHTML = `<div class="time">${t.start}<small>~ ${toTime(toMin(t.start) + DUR[t.type])}</small></div>
      <div class="body"><div class="row1"><span class="chip ${t.type}">${LABEL[t.type]}</span><span class="meta">${esc(TN(t.trainer))}</span>${can ? `<button class="edit">수정</button>` : ""}</div><div class="whoT"></div></div>`;
    el.querySelector(".whoT").textContent = tplWho(t);
    const e = el.querySelector(".edit"); if (e) e.onclick = () => openLesson(t, "tpl");
    sec.appendChild(el);
  });
  box.appendChild(sec);
}
$("tplBtn").onclick = openTpl;
$("tpWho").onchange = e => { tplTrainer = Number(e.target.value); renderTpl(); };
$("tpBack").onclick = leaveTpl;

/* 스케줄: 고정 수업 불러오기 */
const sameSet = (a, b) => a.length === b.length && a.every(x => b.includes(x));
const tplExists = (t, day) => day.some(l => l.trainer === t.trainer && l.start === t.start && l.type === t.type &&
  (t.type === "team" ? l.team === t.team && l.grade === t.grade : sameSet(l.ids, t.ids.filter(id => A(id) && !A(id).archived))));
function loadBtn(d, all) {
  const wd = parse(d).getDay();
  const mine = myTpl(wd);
  if (!mine.length) return null;
  const left = mine.filter(t => !tplExists(t, all));
  const b = document.createElement("button"); b.type = "button"; b.className = "loadbtn";
  if (!left.length) { b.textContent = "고정 수업 모두 불러옴"; b.disabled = true; }
  else { b.innerHTML = `<span>＋ ${WD[wd]}요일 내 고정 수업 ${left.length}개</span><b>불러오기 ›</b>`; b.onclick = () => openLoad(d, mine, all); }
  return b;
}
let loadItems = [], loadDate = null;
function openLoad(d, mine, all) {
  loadDate = d; loadItems = mine.map(t => ({ t, exists: tplExists(t, all), on: !tplExists(t, all) }));
  $("ldTitle").textContent = `${md(d)} (${dow(d)}) 내 고정 수업 불러오기`; $("ldErr").textContent = "";
  drawLoad(); show($("loadSheet"));
}
function drawLoad() {
  const box = $("ldList"); box.innerHTML = "";
  loadItems.forEach(it => {
    const t = it.t; const row = document.createElement("label"); row.className = "ldrow" + (it.exists ? " off" : "");
    row.innerHTML = `<input type="checkbox" ${it.on ? "checked" : ""} ${it.exists ? "disabled" : ""}><span class="ldt">${t.start}</span><span class="ldc"><b></b><span>${LABEL[t.type]} · ${esc(TN(t.trainer))}${it.exists ? " · 이미 있음" : ""}</span></span>`;
    row.querySelector("b").textContent = tplWho(t);
    row.querySelector("input").onchange = e => { it.on = e.target.checked; drawLoadBtn(); };
    box.appendChild(row);
  });
  drawLoadBtn();
}
function drawLoadBtn() { const n = loadItems.filter(i => i.on && !i.exists).length; $("ldGo").textContent = n ? `${n}개 추가` : "추가할 수업 없음"; $("ldGo").disabled = !n; }
$("ldGo").onclick = () => busy($("ldGo"), async () => {
  const todo = loadItems.filter(i => i.on && !i.exists); let done = 0;
  for (const { t } of todo) {
    const row = { type: t.type, branch_id: curBranch, trainer_id: t.trainer, date: loadDate, start_time: t.start, team: t.type === "team" ? t.team : null, grade: t.type === "team" ? t.grade : null };
    const { data, error } = await sb.from("lessons").insert(row).select("id").single();
    if (error) { $("ldErr").textContent = friendly(error); break; }
    const ids = t.type === "team" ? [] : t.ids.filter(id => A(id) && !A(id).archived);
    if (ids.length) { const { error: e2 } = await sb.from("lesson_athletes").insert(ids.map(a => ({ lesson_id: data.id, athlete_id: a }))); if (e2) { $("ldErr").textContent = friendly(e2); break; } }
    done++;
  }
  if (done) { if (done === todo.length) close(); toast(`고정 수업 ${done}개를 추가했어요`); refresh(); }
});

/* 출석부 아이콘에 미체크 수 badge */
function drawUncBadge() {
  const btn = $("tabR"); let b = btn.querySelector(".nbadge");
  const n = me && curBranch ? athletesHere().reduce((s, a) => s + ((stats[a.id] || {}).unchecked || 0), 0) : 0;
  if (!b) { b = document.createElement("span"); b.className = "nbadge"; (btn.querySelector(".dt b") || btn).appendChild(b); }
  b.textContent = n > 99 ? "99+" : String(n); b.hidden = !n;
  btn.setAttribute("aria-label", n ? `출석부 · 미체크 ${n}건` : "출석부");
  // 메뉴 버튼에도 점 표시
  const mb = $("gearBtn"); let d = mb.querySelector(".ndot");
  if (!d) { d = document.createElement("span"); d.className = "ndot"; mb.appendChild(d); }
  d.hidden = !n; mb.setAttribute("aria-label", n ? `메뉴 · 출석 미체크 ${n}건` : "메뉴");
}
/* 메뉴에서 지금 보는 화면 표시 */
function markMenu() {
  const cur = lvOpen ? (lvList ? "lvAllBtn" : "lvBtn") : salOpen ? (salList ? "salAllBtn" : "salBtn") : mgrOpen ? "mgrBtn" : tab === "sched" ? "tabS" : "tabR";
  document.querySelectorAll("#gearMenu .dsec button").forEach(b => b.setAttribute("aria-pressed", b.id === cur));
}
function render() {
  drawUncBadge(); markMenu();
  $("scrTitle").textContent = lvOpen ? (lvList ? "트레이너 연차" : "내 연차") : salOpen ? (salList ? "트레이너 급여" : "내 급여") : mgrOpen ? "트레이너 관리" : tab === "sched" ? "스케줄" : "출석부";
  markMenu();
  $("hSal").hidden = !salOpen; $("hLv").hidden = !lvOpen;
  $("lvBtn").hidden = !me || me.position === "ceo"; $("lvAllBtn").hidden = !(isSuper() || managedBranches().length);
  if (lvOpen) { ["hSal", "hMgr", "hRank", "hWork", "hTpl", "hSched", "hList", "hLedger"].forEach(id => $(id).hidden = true); $("fab").hidden = true; renderLv(); return; }
  $("salBtn").hidden = !me || me.position === "ceo"; $("salAllBtn").hidden = !(isSuper() || managedBranches().length);
  if (salOpen) { ["hLv", "hMgr", "hRank", "hWork", "hTpl", "hSched", "hList", "hLedger"].forEach(id => $(id).hidden = true); $("fab").hidden = true; renderSal(); return; }
  $("hMgr").hidden = !mgrOpen;
  if (mgrOpen) { ["hRank", "hWork", "hTpl", "hSched", "hList", "hLedger"].forEach(id => $(id).hidden = true); $("fab").hidden = true; renderMgr(); return; }
  $("hRank").hidden = !rankOpen;
  $("hWork").hidden = !workOpen; $("hTpl").hidden = !tplOpen || workOpen;
  $("hSched").hidden = tab !== "sched" || workOpen || tplOpen; $("hList").hidden = !(tab === "roll" && !ledgerId) || workOpen || tplOpen || rankOpen; $("hLedger").hidden = !(tab === "roll" && ledgerId) || workOpen || tplOpen || rankOpen;
  $("fab").hidden = tab === "roll" && !!ledgerId; $("fab").textContent = tab === "sched" ? "+ 수업 추가" : "+ 선수 등록";
  $("mgrBtn").hidden = !isAdmin(); $("expBtn").hidden = !managedBranches().length;
  if (rankOpen) { $("fab").hidden = true; renderRank(); return; }
  if (workOpen) { $("fab").hidden = true; renderWork(); return; }
  if (tplOpen) { $("fab").hidden = false; $("fab").textContent = "+ 고정 수업 추가"; renderTpl(); return; }
  if (tab === "sched") renderSched(); else if (ledgerId) renderLedger(); else renderList();
}

/* ---------- 시트 공통 ---------- */
let openSheetEl = null;
/* 휴대폰 뒤로가기: 창을 열거나 선수 장부로 들어갈 때 기록을 하나 쌓고, 뒤로가기를 누르면 그 기록을 되돌림 */
let ignorePop = false;
const layer = () => history.state && history.state.layer;
function hideSheet() { if (openSheetEl) openSheetEl.hidden = true; openSheetEl = null; $("scrim").hidden = true; if (updatePending) setTimeout(tryReload, 300); else if (livePending) setTimeout(liveApply, 300); }
function show(el) {
  const wasOpen = !!openSheetEl;
  if (openSheetEl) openSheetEl.hidden = true; openSheetEl = el; $("scrim").hidden = false; el.hidden = false;
  if (!wasOpen) history.pushState({ layer: "sheet" }, "");
}
// next: 창을 닫으면서 다른 화면(예: 새 선수 장부)으로 바로 넘어갈 때
function close(next) {
  if (!openSheetEl) return;
  hideSheet();
  if (layer() === "sheet") {
    if (next) history.replaceState({ layer: next }, "");
    else { ignorePop = true; history.back(); }
  }
}
function leaveLedger() { if (layer() === "ledger") history.back(); else { ledgerId = null; if (ledgerFrom === "sched") tab = "sched"; ledgerFrom = null; render(); } }
window.addEventListener("popstate", () => {
  if (ignorePop) { ignorePop = false; return; }
  if (openSheetEl) { hideSheet(); return; }
  if (lvOpen) {
    if (layer() === "lvd") return;
    if (layer() === "lv") { if (lvList && lvWho) { lvWho = null; render(); } return; }
    lvOpen = false; lvWho = null; lvData = null; render(); return;
  }
  if (salOpen) {
    if (layer() === "sald") return;
    if (layer() === "sal") { if (salList && salWho) { salWho = null; render(); } return; }
    salOpen = false; salWho = null; salData = null; render(); return;
  }
  if (mgrDetail && layer() !== "mgrd") { mgrDetail = null; if (layer() === "mgr") { render(); return; } }
  if (mgrOpen && layer() !== "mgr" && layer() !== "mgrd") { mgrOpen = false; mgrDetail = null; render(); return; }
  if (rankDiv && layer() !== "rankdiv") { rankDiv = null; if (layer() === "rank") { render(); return; } }
  if (rankOpen && layer() !== "rank" && layer() !== "rankdiv") { rankOpen = false; rankDiv = null; render(); return; }
  if (workOpen && layer() !== "work") { workOpen = false; render(); return; }
  if (tplOpen && layer() !== "tpl") { tplOpen = false; render(); return; }
  if (ledgerId && layer() !== "ledger") { ledgerId = null; if (ledgerFrom === "sched") tab = "sched"; ledgerFrom = null; render(); }
});
$("scrim").onclick = () => close(); document.querySelectorAll("[data-close]").forEach(b => b.onclick = () => close());
function confirmBtn(btn, label, fn) {
  if (btn.dataset.c !== "1") { btn.dataset.c = "1"; const o = btn.textContent; btn.textContent = label; setTimeout(() => { btn.dataset.c = ""; btn.textContent = o; }, 3000); return; }
  btn.dataset.c = ""; fn();
}
const press = (sel, attr, val) => document.querySelectorAll(sel).forEach(b => b.setAttribute("aria-pressed", b.dataset[attr] === val));
async function busy(btn, fn) { if (btn.disabled) return; btn.disabled = true; btn.classList.add("busy"); btn.setAttribute("aria-busy", "true"); try { await fn(); } finally { btn.disabled = false; btn.classList.remove("busy"); btn.removeAttribute("aria-busy"); } }

/* ---------- 출석 상태 ---------- */
let atA = null, atL = null, atS = "", atCt = null;
function setAt(v) { atS = v; press("#atOpts button", "v", v); $("atDed").hidden = v !== "same"; if (v === "same" && !$("atDeduct").dataset.touched) $("atDeduct").checked = true; $("atProxy").hidden = v !== "proxy"; $("atRound").hidden = v === "proxy"; if (v === "proxy") drawProxy(); }
/* 다른 선수 회차로 출석: 차감할 회차권 선수 고르기 */
function drawProxy() {
  const pk = $("atPicked"), r = $("atRes"), x = atL && atA ? atL.att[atA.id] : null;
  if (atCt) {
    const b = A(atCt), left = b ? status(b).left : 0, already = x && x.ct === atCt;
    pk.className = "roundinfo" + (left - (already ? 0 : 1) < 0 ? " bad" : "");
    pk.innerHTML = `${esc(AN(atCt))} 회차권에서 차감 · ${already ? `남은 ${left}회 (이 수업 반영됨)` : `남은 ${left}회 → ${left - 1}회`} <button type="button" class="linkbtn" id="atUnpick">다시 고르기</button>`;
    $("atUnpick").onclick = () => { atCt = null; drawProxy(); $("atFind").focus(); };
    $("atFind").hidden = true; r.hidden = true; return;
  }
  pk.className = "roundinfo"; pk.textContent = ""; $("atFind").hidden = false; r.hidden = false;
  const q = $("atFind").value.trim();
  const list = athletes.filter(a => a.plan === "pass" && !a.archived && a.id !== atA.id && match(a, q)).sort((a, b) => a.name.localeCompare(b.name, "ko")).slice(0, q ? 8 : 0);
  r.innerHTML = "";
  if (!q) { r.innerHTML = `<div class="none">회차권 주인(예: 동생) 이름을 검색해주세요.</div>`; return; }
  if (!list.length) { r.innerHTML = `<div class="none">맞는 회차권 선수가 없어요.</div>`; return; }
  list.forEach(a => {
    const st = status(a), b = document.createElement("button"); b.type = "button";
    b.innerHTML = `<b>${esc(a.name)}</b><span>${esc(a.team)} · 남은 ${st.left}회</span>`;
    b.onclick = () => { atCt = a.id; $("atFind").value = ""; drawProxy(); }; r.appendChild(b);
  });
}
$("atFind").oninput = drawProxy;
/* 출석 창 → 그 선수 장부 (스케줄에서 왔으면 뒤로가기 시 스케줄로) */
function goLedger() {
  const a = atA; if (!a) return;
  ledgerTab = "pay";
  if (ledgerId) { close(); if (ledgerId !== a.id) { ledgerId = a.id; ledgerLessons = null; render(); window.scrollTo(0, 0); loadLedger(a.id).then(() => { if (ledgerId === a.id) render(); }).catch(e => toast(friendly(e), true)); } return; }
  ledgerFrom = tab === "sched" ? "sched" : null;
  close("ledger"); tab = "roll"; openLedger(a.id);
}
$("atLedger").onclick = goLedger; $("atRound").onclick = goLedger;
document.querySelectorAll("#atOpts button").forEach(b => b.onclick = () => setAt(b.dataset.v));
$("atDeduct").onchange = () => $("atDeduct").dataset.touched = "1";
function openAtt(a, l) {
  atA = a; atL = l; const x = l.att[a.id]; $("atErr").textContent = "";
  $("atTitle").textContent = `${a.name} · ${md(l.date)} (${dow(l.date)})`;
  $("atSub").textContent = `${l.start}~${endOf(l)} · ${LABEL[l.type]} · ${TN(l.trainer)}`;
  $("atDeduct").checked = x ? x.deduct : true; $("atDeduct").dataset.touched = x && x.s === "same" ? "1" : "";
  $("atMemo").value = x ? x.memo : ""; atCt = x && x.ct ? x.ct : null; $("atFind").value = ""; setAt(x ? (x.ct ? "proxy" : x.s) : ""); show($("attSheet"));
  fillRoundInfo(a, l);
}
/* 출석 창 위쪽: "이번 출석 시" 회차와 남은 횟수 */
async function fillRoundInfo(a, l) {
  const box = $("atRound"); box.textContent = "회차 확인 중…"; box.className = "roundinfo";
  try {
    const ls = (await fetchAthleteLessons(a.id)).sort(sortL);
    if (atL !== l || atA !== a) return; // 그사이 다른 창을 염
    // 이 수업을 '출석'으로 가정해서 계산
    const sim = ls.map(x => x.id === l.id ? { ...x, att: { ...x.att, [a.id]: { s: "present", deduct: true, memo: "" } } } : x);
    if (!sim.some(x => x.id === l.id)) sim.push({ ...l, att: { [a.id]: { s: "present", deduct: true, memo: "" } } });
    sim.sort(sortL);
    const map = rounds(a, sim);
    const used = sim.filter(x => charged(x.att[a.id])).length;
    const now = map[l.id] || "";
    let text = "", cls = "";
    if (a.plan === "pass") {
      const total = paysOf(a).filter(p => p.kind === "pass" || p.kind === "trial" || p.kind === "carry").reduce((n, p) => n + p.count - (p.used || 0), 0);
      const left = total - used;
      if (now === "초과" || !total) { text = `결제된 회차가 없어요 · 출석하면 ${total ? -left + "회 초과" : "초과"}`; cls = "bad"; }
      else { text = `이번 출석 시 ${now === "체험" ? "체험수업" : now} · 남은 ${left}회`; cls = left === 0 ? "bad" : left === 1 ? "warn" : ""; if (left === 0) text += " (재등록 필요)"; }
    } else if (a.plan === "monthly") {
      text = `이번 출석 시 ${now} · 월 정산`;
    } else {
      const paidL = new Set(paysOf(a).filter(p => p.kind === "visit").map(p => p.lessonId));
      const unpaid = sim.filter(x => charged(x.att[a.id]) && !paidL.has(x.id)).length;
      text = `이번 출석 시 ${now} · 미결제 ${unpaid}건`; cls = unpaid ? "warn" : "";
    }
    box.textContent = text; box.className = "roundinfo " + cls;
  } catch (e) { box.textContent = ""; }
}
$("atSave").onclick = () => busy($("atSave"), async () => {
  if (atS === "proxy" && !atCt) return $("atErr").textContent = "차감할 선수를 검색해서 골라주세요.";
  const row = !atS ? { status: null, deduct: false, memo: "", charge_to: null }
    : atS === "proxy" ? { status: "present", deduct: true, memo: $("atMemo").value.trim(), charge_to: atCt }
    : { status: atS, deduct: atS === "present" ? true : atS === "same" ? $("atDeduct").checked : false, memo: $("atMemo").value.trim(), charge_to: null };
  const px = atL.att[atA.id], prev = px ? { status: px.s, deduct: px.deduct, memo: px.memo || "", charge_to: px.ct || null } : { status: null, deduct: false, memo: "", charge_to: null };
  const lid = atL.id, aid = atA.id, nm = atA.name;
  const { error } = await sb.from("lesson_athletes").update(row).eq("lesson_id", lid).eq("athlete_id", aid);
  if (error) return $("atErr").textContent = friendly(error);
  const what = !atS ? "미체크로 바꿨어요" : atS === "proxy" ? `${AN(atCt)} 회차로 출석` : `${ST[atS]}${atS === "same" ? (row.deduct ? "(차감)" : "(미차감)") : ""} 저장`;
  close(); refresh();
  snack(`${nm} · ${what}`, "되돌리기", async () => {
    const { error: e2 } = await sb.from("lesson_athletes").update(prev).eq("lesson_id", lid).eq("athlete_id", aid);
    if (e2) return toast(friendly(e2), true);
    toast("되돌렸어요"); refresh();
  });
});

/* ---------- 결제 기록 ---------- */
let pA = null, pEdit = null, pKind = "pass", pMethod = "카드";
function showTotal() {
  const base = Number($("pPrice").value) || 0, vat = vatOf(base, pMethod);
  $("pTotal").innerHTML = vat
    ? `<div class="kv"><span>금액</span><span>${won(base)}</span></div><div class="kv"><span>부가세 10%</span><span>+ ${won(vat)}</span></div><div class="kv tot"><span>받을 금액</span><span>${won(base + vat)}</span></div>`
    : `<div class="kv tot"><span>받을 금액</span><span>${won(base)}</span></div><div class="kv"><span>현금은 부가세 없음</span><span></span></div>`;
}
const chargedIn = (m) => (ledgerLessons || []).filter(l => l.date.startsWith(m) && charged(l.att[pA.id])).length;
function setKind(k) {
  pKind = k; press("#pKinds button", "k", k);
  $("pCountBox").hidden = k !== "pass"; $("pMonthBox").hidden = k !== "month"; $("pLessonBox").hidden = k !== "visit";
  const carry = k === "carry";
  $("pCarryBox").hidden = !carry; $("pPriceBox").hidden = $("pMethodBox").hidden = $("pTotal").hidden = carry;
  $("pDateLbl").textContent = carry ? "기준일 (이 날짜 이후 수업부터)" : "결제일";
  if (carry) carryHint();
  if (!pEdit) {
    if (k === "trial" || k === "visit") $("pPrice").value = pA.price;
    if (k === "pass") $("pPrice").value = $("pCount").value ? pA.price * Number($("pCount").value) : "";
    if (k === "month") monthCalc();
  }
  if (k === "visit") fillLessons();
  showTotal();
}
function carryHint() {
  const t = Number($("pCarryTotal").value), u = Number($("pCarryUsed").value);
  $("pCarryHint").textContent = t > 0 && u >= 0 && u < t ? `남은 ${t - u}회 · 앱에서 다음 출석이 ${u + 1}/${t}회차로 기록돼요.` : "종이 출석부 기준으로 넣어주세요. 앱에서 다음 출석부터 이어서 세요.";
}
$("pCarryTotal").addEventListener("input", carryHint); $("pCarryUsed").addEventListener("input", carryHint);
function monthCalc() {
  const m = $("pMonth").value; const n = m ? chargedIn(m) : 0;
  $("pMonthHint").textContent = m ? `${Number(m.slice(5))}월 차감 ${n}회 × ${won(pA.price)} = ${won(n * pA.price)}` : "";
  if (!pEdit) $("pPrice").value = n * pA.price; showTotal();
}
function fillLessons() {
  const paid = new Set(payments.filter(p => p.aid === pA.id && p.kind === "visit" && p !== pEdit).map(p => p.lessonId));
  const ls = (ledgerLessons || []).slice().sort(sortL).filter(l => charged(l.att[pA.id]) && (!paid.has(l.id) || (pEdit && pEdit.lessonId === l.id)));
  $("pLesson").innerHTML = ls.length ? ls.map(l => `<option value="${l.id}">${md(l.date)} (${dow(l.date)}) ${l.start} ${LABEL[l.type]}</option>`).join("") : `<option value="">결제할 수업이 없어요</option>`;
  if (pEdit && pEdit.lessonId) $("pLesson").value = pEdit.lessonId;
}
document.querySelectorAll("#pKinds button").forEach(b => b.onclick = () => setKind(b.dataset.k));
document.querySelectorAll("#pMethods button").forEach(b => b.onclick = () => { pMethod = b.dataset.m; press("#pMethods button", "m", pMethod); showTotal(); });
document.querySelectorAll("#pCountBox .presets button").forEach(b => b.onclick = () => { $("pCount").value = b.dataset.c; if (!pEdit) $("pPrice").value = pA.price * Number(b.dataset.c); showTotal(); });
$("pMonth").oninput = monthCalc; $("pPrice").addEventListener("input", showTotal);
function openPay(a, p) {
  pA = a; pEdit = p || null; $("pErr").textContent = ""; $("pDel").hidden = !p;
  $("pTitle").textContent = p ? "결제 기록 수정" : `${a.name} 결제 기록`;
  $("pDate").value = p ? p.date : todayIso(); $("pCount").value = p && p.kind === "pass" ? p.count : "";
  const st = status(a);
  $("pMonth").value = p && p.month ? p.month : (a.plan === "monthly" && st.open && st.open[0]) || thisMonth();
  $("pPrice").value = p ? p.price : ""; $("pMemo").value = p ? p.memo : "";
  $("pCarryTotal").value = p && p.kind === "carry" ? p.count : ""; $("pCarryUsed").value = p && p.kind === "carry" ? p.used : "";
  pMethod = p && p.method !== "이월" ? p.method : "카드"; press("#pMethods button", "m", pMethod);
  setKind(p ? p.kind : a.plan === "monthly" ? "month" : a.plan === "visit" ? "visit" : "pass");
  showTotal(); show($("paySheet"));
}
$("pDel").onclick = () => confirmBtn($("pDel"), "정말 삭제", () => busy($("pDel"), async () => {
  const { error } = await sb.from("payments").delete().eq("id", pEdit.id);
  if (error) return $("pErr").textContent = friendly(error);
  close(); toast("삭제했어요"); refresh();
}));
$("pForm").onsubmit = e => { e.preventDefault(); busy($("pForm").querySelector(".primary"), async () => {
  const price = Number($("pPrice").value);
  const v = { athlete_id: pA.id, branch_id: pEdit ? (pEdit.branch || curBranch) : curBranch, kind: pKind, date: $("pDate").value, price, vat: vatOf(price, pMethod), method: pMethod, memo: $("pMemo").value.trim(), count: 1, month: null, lesson_id: null };
  if (!v.date) return $("pErr").textContent = "날짜를 입력해주세요.";
  if (pKind === "carry") {
    const t = Number($("pCarryTotal").value), u = Number($("pCarryUsed").value);
    if (!(t > 0)) return $("pErr").textContent = "회차권 총 횟수를 입력해주세요.";
    if ($("pCarryUsed").value === "" || !(u >= 0) || u >= t) return $("pErr").textContent = "이미 한 횟수는 0 이상, 총 횟수보다 작게 입력해주세요.";
    Object.assign(v, { count: t, used: u, price: 0, vat: 0, method: "이월" });
  } else v.used = 0;
  if (pKind !== "carry" && $("pPrice").value === "" || !(price >= 0)) return $("pErr").textContent = "금액을 입력해주세요.";
  if (pKind === "pass") { v.count = Number($("pCount").value); if (!(v.count > 0)) return $("pErr").textContent = "횟수를 입력해주세요."; }
  if (pKind === "month") { v.month = $("pMonth").value; if (!v.month) return $("pErr").textContent = "정산 월을 선택해주세요."; v.count = chargedIn(v.month); }
  if (pKind === "visit") { v.lesson_id = Number($("pLesson").value); if (!v.lesson_id) return $("pErr").textContent = "결제할 수업을 선택해주세요."; }
  const { error } = pEdit ? await sb.from("payments").update(v).eq("id", pEdit.id) : await sb.from("payments").insert(v);
  if (error) return $("pErr").textContent = friendly(error);
  close(); toast("저장했어요"); refresh();
}); };

/* ---------- 수업 등록·수정 ---------- */
let editing = null, fType = "personal", picked = [];
function fillTrainers(sel) {
  const b = editing ? editing.branch : curBranch, pick = isManagerOf(b);
  const list = pick ? trainers.filter(t => (t.active && inBranch(trainerBr, t.id, b)) || t.id === sel) : trainers.filter(t => t.id === me.id || t.id === sel);
  $("fTrainer").innerHTML = list.map(t => `<option value="${t.id}">${esc(t.name)} 트레이너${t.active ? "" : " (퇴사)"}</option>`).join("");
  $("fTrainer").value = sel || (list.some(t => t.id === me.id) ? me.id : (list[0] || {}).id); $("fTrainer").disabled = !pick;
}
function setType(t) {
  fType = t; press("#types button", "t", t);
  $("boxPick").hidden = t === "team"; $("boxTeam").hidden = t !== "team";
  $("pickLbl").textContent = t === "group" ? "선수 (여러 명 선택)" : "선수";
  if (t === "personal" && picked.length > 1) picked = picked.slice(0, 1);
  drawPicked(); updEnd();
}
function updEnd() { const s = $("fStart").value; $("fEnd").textContent = s ? toTime(toMin(s) + DUR[fType]) : "--:--"; }
function drawPicked() {
  const box = $("picked"); box.innerHTML = "";
  picked.forEach(id => {
    const a = A(id); if (!a) return; const s = document.createElement("span"); s.className = "tag"; s.textContent = a.name;
    const x = document.createElement("button"); x.type = "button"; x.textContent = "×"; x.setAttribute("aria-label", `${a.name} 빼기`);
    x.onclick = () => { picked = picked.filter(p => p !== id); drawPicked(); }; s.appendChild(x); box.appendChild(s);
  });
  const full = fType === "personal" && picked.length === 1; $("fFind").hidden = full; drawResults(full);
}
function drawResults(hide) {
  const r = $("results"); r.innerHTML = ""; if (hide) { r.hidden = true; return; } r.hidden = false;
  const q = $("fFind").value.trim(); const tr = Number($("fTrainer").value);
  const last = a => recent[`${a.id}-${tr}`] || "";
  const pool = editing && editing.branch !== curBranch ? athletes.filter(a => inBranch(athleteBr, a.id, editing.branch)) : athletesHere();
  let list = pool.filter(a => !picked.includes(a.id) && match(a, q));
  list.sort((x, y) => last(y).localeCompare(last(x)) || x.name.localeCompare(y.name, "ko"));
  list = list.slice(0, q ? 8 : 5);
  if (!list.length) { r.innerHTML = `<div class="none">이 지점에 맞는 선수가 없어요. 다른 지점 선수라면 선수 정보에서 이 지점을 추가해주세요.</div>`; return; }
  if (!q) { const h = document.createElement("div"); h.className = "none"; h.textContent = `${TN(tr)} 최근 수업 선수`; r.appendChild(h); }
  list.forEach(a => {
    const b = document.createElement("button"); b.type = "button"; b.innerHTML = `<b>${esc(a.name)}</b><span>${esc(a.team)}${a.by ? " · " + ageText(a) : ""}</span>`;
    b.onclick = () => { picked.push(a.id); $("fFind").value = ""; drawPicked(); if (fType === "group") $("fFind").focus(); }; r.appendChild(b);
  });
}
$("fFind").oninput = () => drawResults(false);
$("fTrainer").onchange = () => drawResults(fType === "personal" && picked.length === 1);
document.querySelectorAll("#types button").forEach(b => b.onclick = () => setType(b.dataset.t));
$("fStart").oninput = updEnd;
/* 학년: 1~3학년 버튼(여러 개) + 기타 직접 입력. 저장 형태 "1학년", "1·2학년", "1·2학년 U15" */
let grades = new Set(), gradeEtc = false;
function drawGrades() {
  document.querySelectorAll("#fGrades button").forEach(b => b.setAttribute("aria-pressed", b.dataset.g === "etc" ? gradeEtc : grades.has(b.dataset.g)));
  $("fGrade").hidden = !gradeEtc;
}
function setGrades(text) {
  grades = new Set(); gradeEtc = false; $("fGrade").value = "";
  let t = String(text || "").trim();
  const m = t.match(/^([1-3](?:\s*[,·.\/]\s*[1-3])*)\s*학년\s*(.*)$/);
  if (m) { m[1].split(/[,·.\/]/).forEach(x => grades.add(x.trim())); t = m[2].trim(); }
  if (t) { gradeEtc = true; $("fGrade").value = t; }
  drawGrades();
}
function gradeText() {
  const nums = ["1", "2", "3"].filter(g => grades.has(g));
  const etc = $("fGrade").value.trim();
  if (gradeEtc && !etc) return null;
  return [nums.length ? `${nums.join("·")}학년` : "", gradeEtc ? etc : ""].filter(Boolean).join(" ");
}
document.querySelectorAll("#fGrades button").forEach(b => b.onclick = () => {
  if (b.dataset.g === "etc") { gradeEtc = !gradeEtc; drawGrades(); if (gradeEtc) $("fGrade").focus(); }
  else { grades.has(b.dataset.g) ? grades.delete(b.dataset.g) : grades.add(b.dataset.g); drawGrades(); }
});
function openLesson(l, mode) {
  tplMode = mode === "tpl";
  editing = l || null; $("lTitle").textContent = (tplMode ? "고정 수업 " : "수업 ") + (l ? "수정" : "추가"); $("lDel").hidden = !l; $("lErr").textContent = "";
  $("fDateBox").hidden = tplMode; $("fWdBox").hidden = !tplMode;
  $("fWd").value = String(l && tplMode ? l.wd : tplWd);
  fillTrainers(l ? l.trainer : tplMode ? tplTrainer : null); $("fDate").value = l && !tplMode ? l.date : iso(cur); $("fStart").value = l ? l.start : "";
  picked = l ? [...l.ids] : []; $("fFind").value = "";
  $("fTeam").value = l && l.type === "team" ? l.team : ""; setGrades(l && l.type === "team" ? l.grade : "");
  setType(l ? l.type : "personal"); show($("lessonSheet"));
}
$("lDel").onclick = () => confirmBtn($("lDel"), "정말 삭제", () => busy($("lDel"), async () => {
  const { error } = await sb.from(tplMode ? "lesson_templates" : "lessons").delete().eq("id", editing.id);
  if (error) return $("lErr").textContent = friendly(error);
  close(); toast("삭제했어요"); refresh();
}));
$("lForm").onsubmit = e => { e.preventDefault(); busy($("lForm").querySelector(".primary"), async () => {
  if (!$("fTrainer").value) return $("lErr").textContent = "이 지점에 배정된 트레이너가 없어요. 트레이너 관리에서 지점을 배정해주세요.";
  const row = { type: fType, branch_id: editing ? editing.branch : curBranch, trainer_id: Number($("fTrainer").value), date: $("fDate").value, start_time: $("fStart").value, team: null, grade: null };
  if (tplMode) { delete row.date; if (!row.start_time) return $("lErr").textContent = "시작 시간을 입력해주세요."; }
  else if (!row.date || !row.start_time) return $("lErr").textContent = "날짜와 시작 시간을 입력해주세요.";
  if (fType === "personal" && picked.length !== 1) return $("lErr").textContent = "선수를 1명 선택해주세요.";
  if (fType === "group" && picked.length < 2) return $("lErr").textContent = "그룹 수업은 선수를 2명 이상 선택해주세요.";
  if (fType === "team") { row.team = $("fTeam").value.trim(); row.grade = gradeText(); if (row.grade === null) return $("lErr").textContent = "기타 학년 내용을 입력해주세요."; if (!row.team || !row.grade) return $("lErr").textContent = !row.team ? "학교 또는 팀을 입력해주세요." : "학년을 선택해주세요."; }
  const ids = fType === "team" ? [] : [...picked];
  if (tplMode) {
    const trow = { ...row, weekday: Number($("fWd").value), athlete_ids: ids };
    const { error } = editing ? await sb.from("lesson_templates").update(trow).eq("id", editing.id) : await sb.from("lesson_templates").insert(trow);
    if (error) return $("lErr").textContent = friendly(error);
    tplWd = trow.weekday; close(); toast("고정표에 저장했어요"); refresh(); return;
  }
  let lid;
  if (editing) {
    const { error } = await sb.from("lessons").update(row).eq("id", editing.id);
    if (error) return $("lErr").textContent = friendly(error);
    lid = editing.id;
    const removed = editing.ids.filter(id => !ids.includes(id)), added = ids.filter(id => !editing.ids.includes(id));
    if (removed.length) { const { error: e2 } = await sb.from("lesson_athletes").delete().eq("lesson_id", lid).in("athlete_id", removed); if (e2) return $("lErr").textContent = friendly(e2); }
    if (added.length) { const { error: e3 } = await sb.from("lesson_athletes").insert(added.map(a => ({ lesson_id: lid, athlete_id: a }))); if (e3) return $("lErr").textContent = friendly(e3); }
  } else {
    const { data, error } = await sb.from("lessons").insert(row).select("id").single();
    if (error) return $("lErr").textContent = friendly(error);
    lid = data.id;
    if (ids.length) {
      const { error: e2 } = await sb.from("lesson_athletes").insert(ids.map(a => ({ lesson_id: lid, athlete_id: a })));
      if (e2) { await sb.from("lessons").delete().eq("id", lid); return $("lErr").textContent = friendly(e2); }
    }
  }
  cur = parse(row.date); close(); toast("저장했어요"); refresh();
}); };

/* ---------- 트레이너 관리 (관리자) ---------- */
function drawTrainers() {
  const box = $("trList"); box.innerHTML = "";
  trainers.forEach(t => {
    const r = document.createElement("div"); r.className = "trow" + (t.active ? "" : " off");
    const self = me && t.id === me.id;
    r.innerHTML = `<div style="display:grid;gap:4px;min-width:0"><input aria-label="트레이너 이름">${t.linked ? "" : `<input class="temail" type="email" inputmode="email" aria-label="가입할 이메일">`}<span class="hint">${t.linked ? esc(t.email) + " · " : ""}${t.role === "admin" ? "전체 관리자" : managerBr[t.id] && managerBr[t.id].size ? "지점 관리자" : "트레이너"} · ${!t.active ? "퇴사" : t.linked ? "가입 완료" : "가입 전"}</span>${t.role === "admin" ? "" : `<div class="brchips"></div><div class="brchips mgrchips"></div>`}</div>${self ? "" : `<div style="display:grid;gap:6px">${t.role === "admin" ? `<button type="button" class="trole">전체 관리자 해제</button>` : ""}${t.linked ? `<button type="button" class="tpw">비밀번호 초기화</button>` : ""}<button type="button" class="tact">${t.active ? "퇴사 처리" : "복귀"}</button><button type="button" class="tdel" style="color:var(--danger)">삭제</button></div>`}`;
    const chips = r.querySelector(".brchips");
    if (chips) branches.filter(b => b.active).forEach(br => {
      const c = document.createElement("button"); c.type = "button"; c.className = "brchip"; c.textContent = br.name;
      c.setAttribute("aria-pressed", inBranch(trainerBr, t.id, br.id));
      c.onclick = () => busy(c, async () => {
        const on = inBranch(trainerBr, t.id, br.id);
        const { error } = on ? await sb.from("trainer_branches").delete().eq("trainer_id", t.id).eq("branch_id", br.id)
                             : await sb.from("trainer_branches").insert({ trainer_id: t.id, branch_id: br.id });
        if (error) return $("trErr").textContent = friendly(error);
        (trainerBr[t.id] ||= new Set())[on ? "delete" : "add"](br.id); if (on && managerBr[t.id]) managerBr[t.id].delete(br.id); drawTrainers(); dayCache = {}; render();
      });
      chips.appendChild(c);
    });
    const mchips = r.querySelector(".mgrchips");
    if (mchips) branches.filter(b => b.active && inBranch(trainerBr, t.id, b.id)).forEach(br => {
      const on = !!(managerBr[t.id] && managerBr[t.id].has(br.id));
      const c = document.createElement("button"); c.type = "button"; c.className = "brchip mgr"; c.textContent = `${br.name} 지점 관리자`;
      c.setAttribute("aria-pressed", on);
      c.onclick = () => busy(c, async () => {
        const { error } = await sb.from("trainer_branches").update({ is_manager: !on }).eq("trainer_id", t.id).eq("branch_id", br.id);
        if (error) return $("trErr").textContent = friendly(error);
        (managerBr[t.id] ||= new Set())[on ? "delete" : "add"](br.id); drawTrainers();
        toast(on ? `${t.name} 님의 ${br.name} 지점 관리자를 해제했어요` : `${t.name} 님을 ${br.name} 지점 관리자로 지정했어요`);
      });
      mchips.appendChild(c);
    });
    const inp = r.querySelector("input"); inp.value = t.name;
    inp.onchange = async () => {
      const v = inp.value.trim().replace(/\s*트레이너$/, ""); if (!v) { inp.value = t.name; return; }
      const { error } = await sb.from("trainers").update({ name: v }).eq("id", t.id);
      if (error) { $("trErr").textContent = friendly(error); inp.value = t.name; return; }
      t.name = v; toast("이름을 바꿨어요"); render();
    };
    const em = r.querySelector(".temail");
    if (em) {
      em.value = t.email;
      em.onchange = async () => {
        const v = em.value.trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) { $("trErr").textContent = "이메일 형식을 확인해주세요."; em.value = t.email; return; }
        const { error } = await sb.from("trainers").update({ email: v }).eq("id", t.id);
        if (error) { $("trErr").textContent = /duplicate|unique/i.test(error.message) ? "이미 등록된 이메일이에요." : friendly(error); em.value = t.email; return; }
        t.email = v; $("trErr").textContent = ""; toast("이메일을 바꿨어요");
      };
    }
    const rb = r.querySelector(".trole");
    if (rb) rb.onclick = () => confirmBtn(rb, "정말 해제", () => busy(rb, async () => {
      const role = "trainer";
      const { error } = await sb.from("trainers").update({ role }).eq("id", t.id);
      if (error) return $("trErr").textContent = friendly(error);
      t.role = role; $("trErr").textContent = ""; drawTrainers();
      toast(role === "admin" ? `${t.name} 님이 관리자가 됐어요 (전 지점 관리)` : `${t.name} 님의 관리자 권한을 해제했어요`);
    }));
    const pw = r.querySelector(".tpw");
    if (pw) pw.onclick = () => {
      const box = r.querySelector(".pwbox");
      if (box) { box.remove(); return; }
      const d = document.createElement("div"); d.className = "pwbox";
      d.innerHTML = `<input type="text" autocomplete="off" aria-label="임시 비밀번호" placeholder="임시 비밀번호 (6자 이상)"><button type="button">설정</button>`;
      const inp2 = d.querySelector("input"), go = d.querySelector("button");
      inp2.value = "solid" + String(Math.floor(1000 + Math.random() * 9000));
      go.onclick = () => busy(go, async () => {
        const v = inp2.value.trim();
        if (v.length < 6) return $("trErr").textContent = "임시 비밀번호는 6자 이상으로 정해주세요.";
        const { error } = await sb.rpc("admin_reset_password", { p_id: t.id, p_password: v });
        if (error) return $("trErr").textContent = error.message.replace(/^.*?: /, "");
        $("trErr").textContent = ""; d.remove();
        toast(`${t.name} 님 임시 비밀번호: ${v} — 알려드린 뒤 로그인해서 바꾸라고 안내해주세요.`);
      });
      r.querySelector("div").appendChild(d); inp2.select();
    };
    const del = r.querySelector(".tdel");
    if (del) del.onclick = () => confirmBtn(del, "정말 삭제", () => busy(del, async () => {
      const { error } = await sb.rpc("delete_trainer", { p_id: t.id });
      if (error) return $("trErr").textContent = error.message.replace(/^.*?: /, "");
      trainers = trainers.filter(x => x.id !== t.id); delete trainerBr[t.id];
      $("trErr").textContent = ""; drawTrainers(); toast(`${t.name} 트레이너를 삭제했어요`); render();
    }));
    const b = r.querySelector(".tact");
    if (b) b.onclick = () => busy(b, async () => {
      const { error } = await sb.from("trainers").update({ active: !t.active }).eq("id", t.id);
      if (error) return $("trErr").textContent = friendly(error);
      t.active = !t.active; $("trErr").textContent = ""; drawTrainers(); render();
    });
    box.appendChild(r);
  });
}
function drawBranches() {
  const box = $("brList"); box.innerHTML = "";
  branches.forEach(br => {
    const r = document.createElement("div"); r.className = "trow";
    const n = athletes.filter(a => inBranch(athleteBr, a.id, br.id)).length, tn = trainers.filter(t => inBranch(trainerBr, t.id, br.id)).length;
    r.innerHTML = `<div style="display:grid;gap:2px;min-width:0"><input aria-label="지점 이름"><span class="hint">트레이너 ${tn}명 · 선수 ${n}명</span></div>`;
    const inp = r.querySelector("input"); inp.value = br.name;
    inp.onchange = async () => {
      const v = inp.value.trim(); if (!v) { inp.value = br.name; return; }
      const { error } = await sb.from("branches").update({ name: v }).eq("id", br.id);
      if (error) { $("trErr").textContent = friendly(error); inp.value = br.name; return; }
      br.name = v; drawBranchSel(); drawTrainers(); toast("지점 이름을 바꿨어요"); render();
    };
    box.appendChild(r);
  });
}
$("brAdd").onclick = () => busy($("brAdd"), async () => {
  const name = $("brNew").value.trim(); if (!name) return $("trErr").textContent = "지점 이름을 입력해주세요.";
  const { data, error } = await sb.from("branches").insert({ name }).select("id,name,active").single();
  if (error) return $("trErr").textContent = friendly(error);
  branches.push(data); $("brNew").value = ""; $("trErr").textContent = "";
  drawBranches(); drawBranchSel(); drawTrainers(); toast(`${name}을(를) 추가했어요. 트레이너에게 지점을 배정해주세요.`);
});
$("trAdd").onclick = () => busy($("trAdd"), async () => {
  const name = $("trNew").value.trim().replace(/\s*트레이너$/, ""); const email = $("trEmail").value.trim().toLowerCase();
  if (!name) return $("trErr").textContent = "이름을 입력해주세요.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return $("trErr").textContent = "가입할 이메일을 정확히 입력해주세요.";
  const { data: newId, error } = await sb.rpc("create_trainer", { p_name: name, p_email: email, p_branch_ids: curBranch ? [curBranch] : [] });
  if (error) return $("trErr").textContent = /duplicate|unique/i.test(error.message) ? "이미 등록된 이메일이에요." : friendly(error);
  trainers.push({ id: newId, name, email, role: "trainer", active: true, linked: false });
  if (curBranch) (trainerBr[newId] ||= new Set()).add(curBranch); $("trNew").value = ""; $("trEmail").value = ""; $("trErr").textContent = "";
  drawTrainers(); toast(`${name} 트레이너를 ${BN(curBranch)}에 등록했어요. 이 이메일로 '처음 가입'하면 돼요.`);
});

/* ---------- 선수 등록·수정 ---------- */
let aEditing = null, fPlan = "pass", aBr = new Set(), aGender = null;
function setGender(g) { aGender = g; press("#aGenders button", "x", g || ""); }
document.querySelectorAll("#aGenders button").forEach(b => b.onclick = () => setGender(b.dataset.x));
function drawAthBranches() {
  const box = $("aBranches"); box.innerHTML = "";
  const list = myBranches(); $("aBrBox").hidden = list.length < 2 && !(aEditing && (athleteBr[aEditing.id] || new Set()).size > 1);
  list.forEach(br => {
    const c = document.createElement("button"); c.type = "button"; c.className = "brchip"; c.textContent = br.name;
    c.setAttribute("aria-pressed", aBr.has(br.id));
    c.onclick = () => { aBr.has(br.id) ? aBr.delete(br.id) : aBr.add(br.id); drawAthBranches(); };
    box.appendChild(c);
  });
}
function setPlan(p) { fPlan = p; press("#plans button", "p", p); }
document.querySelectorAll("#plans button").forEach(b => b.onclick = () => setPlan(b.dataset.p));
function birthHint() {
  const v = Number($("aBirth").value);
  $("aAgeHint").textContent = v >= 1 && v <= 100 ? `${yy(byOf(v))}년생으로 저장돼요. 내년엔 ${v + 1}살로 자동 표시돼요.` : "입력하면 출생연도로 저장돼서, 해가 바뀌면 나이가 자동으로 한 살씩 올라가요.";
}
$("aBirth").addEventListener("input", birthHint);
function openAthForm(a) {
  aEditing = a || null; $("aErr").textContent = "";
  $("afTitle").textContent = a ? "선수 정보 수정" : "선수 등록";
  $("aName").value = a ? a.name : ""; $("aTeam").value = a ? a.team : ""; $("aPrice").value = a ? a.price : "";
  $("aBirth").value = a && a.by ? ageOf(a.by) : ""; birthHint();
  aBr = new Set(a ? [...(athleteBr[a.id] || [])] : [curBranch]); drawAthBranches();
  setPlan(a ? a.plan : "pass"); setGender(a ? a.gender : null);
  const mg = !!a && canManageAthlete(a);
  $("aManage").hidden = !mg;
  if (mg) {
    $("aArchive").textContent = a.archived ? "복원하기" : "보관하기";
    const hasRec = paysOf(a).length > 0 || (ledgerId === a.id && ledgerLessons ? ledgerLessons.length > 0 : true);
    $("aDelete").hidden = hasRec;
    $("aManageHint").textContent = a.archived ? "복원하면 선수 목록과 수업 검색에 다시 나와요." : hasRec ? "기록이 있는 선수는 보관만 할 수 있어요. 보관해도 지난 출석·결제 기록은 남아요." : "기록이 없는 선수라 완전히 삭제할 수도 있어요.";
  }
  show($("athForm"));
}
$("aArchive").onclick = () => confirmBtn($("aArchive"), aEditing && aEditing.archived ? "정말 복원" : "정말 보관", () => busy($("aArchive"), async () => {
  const to = !aEditing.archived;
  const { error } = await sb.from("athletes").update({ archived: to }).eq("id", aEditing.id);
  if (error) return $("aErr").textContent = error.message.replace(/^.*?: /, "");
  close(); toast(to ? `${aEditing.name} 선수를 보관했어요` : `${aEditing.name} 선수를 복원했어요`); refresh();
}));
$("aDelete").onclick = () => confirmBtn($("aDelete"), "정말 삭제", () => busy($("aDelete"), async () => {
  const { error } = await sb.rpc("delete_athlete", { p_id: aEditing.id });
  if (error) return $("aErr").textContent = error.message.replace(/^.*?: /, "");
  const name = aEditing.name; close(); if (ledgerId) leaveLedger(); toast(`${name} 선수를 삭제했어요`); refresh();
}));
$("aForm").onsubmit = e => { e.preventDefault(); busy($("aForm").querySelector(".primary"), async () => {
  const name = $("aName").value.trim(), team = $("aTeam").value.trim() || "개인", price = Number($("aPrice").value), ageIn = $("aBirth").value;
  if (!name) return $("aErr").textContent = "이름을 입력해주세요.";
  if ($("aPrice").value === "" || !(price >= 0)) return $("aErr").textContent = "회당 단가를 입력해주세요.";
  if (ageIn !== "" && !(Number(ageIn) >= 1 && Number(ageIn) <= 100)) return $("aErr").textContent = "나이는 1~100 사이 숫자로 입력해주세요.";
  if (!aBr.size) return $("aErr").textContent = "지점을 하나 이상 선택해주세요.";
  if (!aGender) return $("aErr").textContent = "성별을 선택해주세요.";
  const row = { name, team, plan: fPlan, price, birth_year: ageIn === "" ? null : byOf(Number(ageIn)), gender: aGender };
  if (aEditing) {
    const { error } = await sb.from("athletes").update(row).eq("id", aEditing.id);
    if (error) return $("aErr").textContent = friendly(error);
    const before = athleteBr[aEditing.id] || new Set();
    const add = [...aBr].filter(b => !before.has(b)), del = [...before].filter(b => !aBr.has(b) && myBranches().some(x => x.id === b));
    if (add.length) { const { error: e2 } = await sb.from("athlete_branches").insert(add.map(b => ({ athlete_id: aEditing.id, branch_id: b }))); if (e2) return $("aErr").textContent = friendly(e2); }
    if (del.length) { const { error: e3 } = await sb.from("athlete_branches").delete().eq("athlete_id", aEditing.id).in("branch_id", del); if (e3) return $("aErr").textContent = friendly(e3); }
  } else {
    const { data: newId, error } = await sb.rpc("create_athlete", { p_name: name, p_team: team, p_plan: fPlan, p_price: price, p_birth_year: row.birth_year, p_branch_ids: [...aBr], p_gender: aGender });
    if (error) return $("aErr").textContent = friendly(error);
    ledgerId = newId; ledgerLessons = [];
    close("ledger"); toast("저장했어요"); refresh(); return;
  }
  close(); toast("저장했어요"); refresh();
}); };

/* ---------- 이벤트 ---------- */
function shift(n) { cur.setDate(cur.getDate() + n); render(); }
$("prev").onclick = () => shift(-7); $("next").onclick = () => shift(7);
$("todayBtn").onclick = () => { cur = parse(todayIso()); render(); };
// 노트북 브라우저: 날짜·월 칸 어디를 눌러도 달력이 열리게
document.querySelectorAll('input[type="date"], input[type="month"]').forEach(inp => inp.addEventListener("click", () => { try { inp.showPicker(); } catch (e) {} }));
$("datePick").onchange = e => { if (e.target.value) { cur = parse(e.target.value); render(); } };
$("vTrainer").onclick = () => setView("trainer"); $("vTime").onclick = () => setView("time"); $("vMine").onclick = () => setView("mine");
$("tabS").onclick = () => { ledgerFrom = null; salOpen = false; salWho = null; lvOpen = false; lvWho = null; mgrOpen = false; mgrDetail = null; rankOpen = false; rankDiv = null; if (tplOpen) leaveTpl(); if (workOpen) leaveWork(); if (ledgerId) leaveLedger(); tab = "sched"; render(); };
$("tabR").onclick = () => { ledgerFrom = null; salOpen = false; salWho = null; lvOpen = false; lvWho = null; mgrOpen = false; mgrDetail = null; rankOpen = false; rankDiv = null; if (tplOpen) leaveTpl(); if (workOpen) leaveWork(); if (ledgerId) leaveLedger(); tab = "roll"; render(); };
$("backBtn").onclick = leaveLedger;
$("aSearch").oninput = renderList;
$("branchSel").onchange = e => { setBranch(Number(e.target.value)); if (ledgerId) leaveLedger(); render(); };
$("fab").onclick = () => tplOpen ? openLesson(null, "tpl") : tab === "sched" ? openLesson() : openAthForm();
// 다른 트레이너가 바꾼 내용을 반영: 앱으로 돌아올 때 새로고침
let lastLoad = Date.now();
/* ---------- 실시간 반영 ----------
 * 다른 트레이너가 데이터를 바꾸면 신호를 받아 화면을 다시 불러옴.
 * 입력 창이 열려 있으면 미뤘다가 닫을 때 반영. 짧은 시간 여러 변경은 한 번에 처리. */
let liveCh = null, livePending = false, liveTimer = null;
function liveApply() {
  livePending = false;
  if (openSheetEl) { livePending = true; return; }
  if (Date.now() - lastRefresh < 2000) return; // 방금 내가 저장하면서 이미 새로 불러옴
  refresh();
}
function onLive() { clearTimeout(liveTimer); liveTimer = setTimeout(liveApply, 1200); }
function startLive() {
  stopLive();
  liveCh = sb.channel("solid-live").on("postgres_changes", { event: "*", schema: "public" }, onLive).subscribe();
}
function stopLive() { if (liveCh) { sb.removeChannel(liveCh); liveCh = null; } }

/* ---------- 자동 업데이트 ----------
 * 앱 파일(index.html, app.js, style.css)의 버전 표시(ETag)를 처음 열 때 기억해두고,
 * 앱으로 돌아올 때와 5분마다 바뀌었는지 확인. 바뀌었으면 입력 창이 닫혀 있을 때 새로고침. */
const APP_FILES = ["/", "/app.js", "/style.css", "/changelog.js"];
let baseTags = null, updatePending = false;
async function fileTags() {
  const tags = await Promise.all(APP_FILES.map(async f => {
    const r = await fetch(f, { method: "HEAD", cache: "no-store" });
    return r.headers.get("etag") || r.headers.get("last-modified") || "";
  }));
  return tags.join("|");
}
function busyTyping() {
  const el = document.activeElement;
  // 입력 창이 열려 있거나, 로그인 칸 등에 입력 중일 때 (검색창·지점 선택은 제외)
  return !!openSheetEl || (!!el && /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && el.id !== "aSearch" && el.id !== "branchSel");
}
function tryReload() {
  if (!updatePending) return;
  if (busyTyping()) return; // 입력 중이면 창을 닫을 때까지 기다림
  location.reload();
}
async function checkUpdate() {
  try {
    const t = await fileTags();
    if (!t.replace(/\|/g, "")) return; // 버전 정보를 못 받으면 건너뜀
    if (baseTags === null) { baseTags = t; return; }
    if (t !== baseTags) { updatePending = true; tryReload(); }
  } catch (e) { /* 오프라인 등은 무시 */ }
}
checkUpdate();
document.addEventListener("focusout", () => { if (updatePending) setTimeout(tryReload, 300); });
setInterval(() => { if (!document.hidden) checkUpdate(); }, 5 * 60 * 1000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkUpdate(); });
document.addEventListener("visibilitychange", () => { if (!document.hidden && me && Date.now() - lastLoad > 30000) { lastLoad = Date.now(); refresh(); } });

/* ---------- 로그인 ---------- */
let mode = "login";
function setMode(m) {
  mode = m; $("modeLogin").setAttribute("aria-pressed", m === "login"); $("modeSignup").setAttribute("aria-pressed", m === "signup");
  $("authTitle").textContent = m === "login" ? "로그인" : "처음 가입"; $("authBtn").textContent = m === "login" ? "로그인" : "가입하기";
  $("signupNote").hidden = $("pwHint").hidden = m !== "signup"; $("authPw").autocomplete = m === "login" ? "current-password" : "new-password";
  $("authErr").textContent = ""; $("authOk").textContent = "";
}
$("modeLogin").onclick = () => setMode("login"); $("modeSignup").onclick = () => setMode("signup");
$("authForm").onsubmit = e => { e.preventDefault(); busy($("authBtn"), async () => {
  const email = $("authEmail").value.trim().toLowerCase(), password = $("authPw").value;
  $("authErr").textContent = ""; $("authOk").textContent = "";
  if (!email || !password) return $("authErr").textContent = "이메일과 비밀번호를 입력해주세요.";
  if (mode === "signup") {
    if (password.length < 6) return $("authErr").textContent = "비밀번호는 6자 이상으로 정해주세요.";
    const { data, error } = await sb.auth.signUp({ email, password });
    if (error) return $("authErr").textContent = /Database error|등록되지 않은/.test(error.message) ? "등록되지 않은 이메일이에요. 관리자에게 트레이너 등록을 요청하세요." : /already/i.test(error.message) ? "이미 가입한 이메일이에요. 로그인해주세요." : /not allowed/i.test(error.message) ? "지금은 가입이 막혀 있어요. 관리자에게 수파베이스 가입 허용 설정을 확인해달라고 해주세요." : error.message;
    if (!data.session) { $("authOk").textContent = "가입했어요. 이메일로 온 확인 링크를 누른 뒤 로그인해주세요."; setMode("login"); return; }
  } else {
    const { error } = await sb.auth.signInWithPassword({ email, password });
    if (error) return $("authErr").textContent = /Invalid login/i.test(error.message) ? "이메일 또는 비밀번호가 맞지 않아요." : /not confirmed/i.test(error.message) ? "이메일 확인이 아직 안 됐어요. 메일함의 확인 링크를 눌러주세요." : error.message;
  }
}); };
$("logoutBtn").onclick = async () => { await sb.auth.signOut(); };
/* 버전·업데이트 내역 */
const LOG = window.SOLID_CHANGELOG || [];
const APP_VERSION = (LOG[0] || {}).v || "";
$("verNum").textContent = APP_VERSION;
$("verBtn").onclick = () => {
  $("verList").innerHTML = LOG.map((r, i) => {
    const [y, m, d] = r.d.split("-").map(Number);
    return `<div class="verrow${i === 0 ? " cur" : ""}"><div class="vh"><b>${esc(r.v)}</b>${i === 0 ? `<span class="chip ok">현재</span>` : ""}<span class="hint">${y}.${m}.${d}</span></div><ul>${r.items.map(t => `<li>${esc(t)}</li>`).join("")}</ul></div>`;
  }).join("");
  show($("verSheet"));
};
/* ---------- 급여 (내 급여 · 트레이너 급여) ---------- */
let salOpen = false, salList = false, salWho = null, salMonth = null, salData = null, salTok = 0;
const ym = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
const monthEnd = d => iso(new Date(d.getFullYear(), d.getMonth() + 1, 0));
const canEditPay = tid => !!me && (me.id === tid || isAdmin());
const salViewable = () => trainers.filter(t => t.position !== "ceo" && (t.id === me.id || isSuper() || [...(trainerBr[t.id] || [])].some(b => isManagerOf(b))));
function openSal(list) {
  if (layer() !== "sal" && layer() !== "sald") history.pushState({ layer: "sal" }, "");
  lvOpen = false; lvWho = null;
  mgrOpen = false; mgrDetail = null; donutState = null;
  salOpen = true; salList = list; salWho = list ? null : me.id; salFilter = "all";
  const n = new Date(); salMonth = salMonth || new Date(n.getFullYear(), n.getMonth(), 1);
  render(); window.scrollTo(0, 0);
}
function openSalWho(tid) { history.pushState({ layer: "sald" }, ""); salWho = tid; salFilter = "all"; render(); window.scrollTo(0, 0); }
function salShift(n) { salMonth = new Date(salMonth.getFullYear(), salMonth.getMonth() + n, 1); salData = null; salShowAll = false; render(); }
$("salBtn").onclick = () => openSal(false);
$("salAllBtn").onclick = () => openSal(true);
$("slBack").onclick = () => history.back();
$("slPrev").onclick = () => salShift(-1); $("slNext").onclick = () => salShift(1);
$("slPick").onchange = e => { const v = e.target.value; if (!v) return; const [y, m] = v.split("-").map(Number); salMonth = new Date(y, m - 1, 1); salData = null; render(); };

// 그 달에 적용되는 설정: 적용 시작 월이 그 달 이전인 것 중 가장 최근
const salSettingFor = (rows, tid, mStart) => rows.filter(r => r.trainer_id === tid && r.from_month <= mStart).sort((a, b) => b.from_month.localeCompare(a.from_month))[0] || null;
function salCalc(t, st, lessons, regs) {
  const inst = t.position === "instructor";
  const pg = lessons.filter(l => l.type !== "team"), tm = lessons.filter(l => l.type === "team");
  const heads = pg.reduce((s, l) => s + l.counted, 0);
  const pgN = pg.filter(l => l.counted > 0).length;
  const newR = regs.filter(r => r.kind === "new"), reR = regs.filter(r => r.kind === "re");
  const sum = a => a.reduce((s, r) => s + r.amount, 0);
  const lines = [];
  if (!st) return { st, lines, gross: 0, ded: 0, net: 0, heads, pgN, teamN: tm.length, unchecked: lessons.reduce((s, l) => s + l.unchecked, 0), prev: lessons.reduce((s, l) => s + l.prev, 0) };
  if (!inst) {
    lines.push(["기본급", "", st.base]);
    lines.push(["개인·그룹", `${heads}명 × ${won(st.per_head)}`, heads * st.per_head]);
    lines.push(["단체", `${tm.length}회 × ${won(st.per_team)}`, tm.length * st.per_team]);
  } else {
    const n = pgN + tm.length;
    lines.push(["수업", `${n}회 × ${won(st.per_lesson)}${tm.length ? ` (단체 ${tm.length}회 포함)` : ""}`, n * st.per_lesson]);
  }
  const nS = sum(newR), rS = sum(reR);
  lines.push(["신규 등록", `${newR.length}건 · ${won(nS)} × ${Number(st.new_pct)}%`, Math.round(nS * st.new_pct / 100)]);
  lines.push(["재등록", `${reR.length}건 · ${won(rS)} × ${Number(st.re_pct)}%`, Math.round(rS * st.re_pct / 100)]);
  const gross = lines.reduce((s, l) => s + l[2], 0);
  const dv = Number(st.ded_value);
  const ded = st.ded_kind === "3.3" ? Math.round(gross * 33 / 1000) : st.ded_kind === "pct" ? Math.round(gross * dv * 100 / 10000) : st.ded_kind === "fixed" ? Math.round(dv) : 0;
  const dedLabel = st.ded_kind === "3.3" ? "3.3%" : st.ded_kind === "pct" ? `${dv}%` : st.ded_kind === "fixed" ? "고정 금액" : "없음";
  return { st, lines, gross, ded, dedLabel, net: gross - ded, heads, pgN, teamN: tm.length, unchecked: lessons.reduce((s, l) => s + l.unchecked, 0), prev: lessons.reduce((s, l) => s + l.prev, 0) };
}
async function salLoad() {
  const from = iso(salMonth), to = monthEnd(salMonth), key = `${from}|${salList ? "all" : salWho}`;
  if (salData && salData.key === key && !salData.stale) return salData;
  const tok = ++salTok;
  const who = salList ? null : salWho;
  const [ls, st, rg] = await Promise.all([
    sb.rpc("pay_lessons", { p_from: from, p_to: to, p_trainer: who }),
    (() => { let q = sb.from("pay_settings").select("*").order("from_month"); if (who) q = q.eq("trainer_id", who); return q; })(),
    (() => { let q = sb.from("pay_regs").select("*").gte("date", from).lte("date", to).order("date"); if (who) q = q.eq("trainer_id", who); return q; })(),
  ]);
  const err = ls.error || st.error || rg.error; if (err) throw err;
  if (tok !== salTok) return null;
  let prev = null;
  if (who) { // 지난달 비교용
    const pm = new Date(salMonth.getFullYear(), salMonth.getMonth() - 1, 1), pf = iso(pm), pt = monthEnd(pm);
    const [pl, pr] = await Promise.all([sb.rpc("pay_lessons", { p_from: pf, p_to: pt, p_trainer: who }), sb.from("pay_regs").select("*").gte("date", pf).lte("date", pt).eq("trainer_id", who)]);
    if (!pl.error && !pr.error) prev = { lessons: pl.data || [], regs: pr.data || [], mStart: pf };
  }
  if (tok !== salTok) return null;
  salData = { key, lessons: ls.data || [], settings: st.data || [], regs: rg.data || [], prev };
  return salData;
}
async function renderSal() {
  $("slMonth").textContent = `${salMonth.getFullYear()}년 ${salMonth.getMonth() + 1}월`;
  const n = new Date(); $("slSub").textContent = ym(salMonth) === ym(n) ? "이번 달 · 예상" : "";
  $("slPick").value = ym(salMonth);
  const box = $("list"); $("summary").innerHTML = "";
  const showList = salList && !salWho;
  const t = salWho ? T(salWho) : null;
  $("slTitle").textContent = showList ? "트레이너 급여" : t && t.id === me.id ? "내 급여" : `${t ? t.name : ""} 트레이너 급여`;
  $("slSub2").textContent = t && !showList ? [POS[t.position], homeBranch(t) ? BN(homeBranch(t)) : ""].filter(Boolean).join(" · ") : "";
  $("hSal").querySelector(".back").hidden = !t || (!salList && t.id === me.id); // 메뉴에서 연 내 급여는 위쪽 제목만
  if (!salData || salData.key !== `${iso(salMonth)}|${salList ? "all" : salWho}`) box.innerHTML = `${SKEL()}`;
  let d; try { d = await salLoad(); } catch (e) { box.innerHTML = `<div class="empty">${esc(friendly(e))}</div>`; return; }
  if (!d || !salOpen) return;
  const mStart = iso(salMonth);
  if (showList) return renderSalList(box, d, mStart);
  renderSalOne(box, d, t, mStart);
}
function renderSalList(box, d, mStart) {
  box.innerHTML = "";
  const pool = salViewable().filter(t => t.active || d.lessons.some(l => l.trainer_id === t.id));
  const lg = document.createElement("div"); lg.className = "ledger";
  const rank = (t, b) => isMgr(t, b) ? 0 : t.position === "staff" ? 1 : 2;
  const netOf = t => salCalc(t, salSettingFor(d.settings, t.id, mStart), d.lessons.filter(l => l.trainer_id === t.id), d.regs.filter(r => r.trainer_id === t.id)).net;
  const maxNet = Math.max(1, ...pool.map(netOf));
  const row = t => {
    const c = salCalc(t, salSettingFor(d.settings, t.id, mStart), d.lessons.filter(l => l.trainer_id === t.id), d.regs.filter(r => r.trainer_id === t.id));
    const hb = homeBranch(t);
    const r = document.createElement("button"); r.type = "button"; r.className = "lr tline" + (t.active ? "" : " muted");
    const tags = [POS[t.position], hb && isMgr(t, hb) ? "지점 관리자" : "", t.active ? "" : "퇴사"].filter(Boolean).join(" · ");
    r.innerHTML = `<span class="d" style="font-family:var(--sans)">${esc(t.name)}</span><span class="c"><b>${c.st ? won(c.net) : "급여 설정 없음"}</b><span>${esc(tags)}${c.st ? ` · 세전 ${won(c.gross)}` : ""}${c.unchecked ? ` · 미체크 ${c.unchecked}명` : ""}</span>${c.st ? `<span class="dbar" aria-hidden="true"><i style="width:${Math.max(2, c.net / maxNet * 100)}%"></i></span>` : ""}</span><span class="rn chev">›</span>`;
    r.onclick = () => openSalWho(t.id); lg.appendChild(r);
  };
  const head = txt => { const h = document.createElement("div"); h.className = "grphead"; h.textContent = txt; lg.appendChild(h); };
  let total = 0, any = false;
  branches.filter(b => b.active).forEach(b => {
    const inB = pool.filter(t => homeBranch(t) === b.id).sort((x, y) => (!x.active - !y.active) || (rank(x, b.id) - rank(y, b.id)) || x.name.localeCompare(y.name, "ko"));
    if (!inB.length) return; any = true; head(b.name); inB.forEach(row);
  });
  const lost = pool.filter(t => !homeBranch(t) || !B(homeBranch(t)) || !B(homeBranch(t)).active).sort((x, y) => x.name.localeCompare(y.name, "ko"));
  if (lost.length) { any = true; head("지점 미지정"); lost.forEach(row); }
  pool.forEach(t => { const c = salCalc(t, salSettingFor(d.settings, t.id, mStart), d.lessons.filter(l => l.trainer_id === t.id), d.regs.filter(r => r.trainer_id === t.id)); total += c.net; });
  $("summary").innerHTML = `<span>${pool.length}명 · 실수령 예상 합계 ${won(total)}</span><span class="hint">${isAdmin() ? "이름을 눌러 내역을 보고 고칠 수 있어요" : "보기 전용이에요 · 이름을 눌러 내역을 볼 수 있어요"}</span>`;
  if (!any) { box.innerHTML = `<div class="empty">볼 수 있는 트레이너가 없어요.</div>`; return; }
  box.appendChild(lg);
}
/* 실수령 숫자 올라가기 (같은 사람·같은 달은 한 번만) */
let countKey = "";
function countUp(el, key) {
  if (!el || countKey === key) return; countKey = key;
  if (window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const to = Number(el.dataset.to) || 0, t0 = performance.now(), dur = 700;
  const step = now => { const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3); el.textContent = won(Math.round(to * e)); if (k < 1 && el.isConnected) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
/* 설정이 없을 때: 흐린 미리보기 + 가운데 버튼 */
function ghostEmpty(kind, title, desc, btn, onClick) {
  const el = document.createElement("div"); el.className = "ghostbox";
  const ghost = kind === "pay"
    ? `<div class="g-row"><div class="g-donut"></div><div class="g-lines"><i></i><i style="width:80%"></i><i style="width:60%"></i></div></div><div class="g-net"></div><div class="g-kp"><i></i><i></i><i></i></div>`
    : `<div class="g-hero"><i style="width:40%"></i><i style="width:25%;height:22px"></i><i style="width:90%"></i></div><div class="g-tl"><i></i><i style="width:70%"></i><i></i><i style="width:55%"></i></div>`;
  el.innerHTML = `<div class="g-ghost" aria-hidden="true">${ghost}</div><div class="g-ov"><h3></h3><p></p>${btn ? `<button type="button" class="g-btn"></button>` : ""}</div>`;
  el.querySelector("h3").textContent = title; el.querySelector("p").textContent = desc;
  if (btn) { const b = el.querySelector(".g-btn"); b.textContent = btn; b.onclick = onClick; }
  return el;
}
let donutState = null;
const man = v => { const x = Math.round(v / 1000) / 10; return `${x}만`; };
function renderSalOne(box, d, t, mStart) {
  box.innerHTML = "";
  if (!t) { box.innerHTML = `<div class="empty">트레이너를 찾을 수 없어요.</div>`; return; }
  const lessons = d.lessons.filter(l => l.trainer_id === t.id), regs = d.regs.filter(r => r.trainer_id === t.id);
  const st = salSettingFor(d.settings, t.id, mStart);
  const c = salCalc(t, st, lessons, regs), can = canEditPay(t.id), hb = homeBranch(t), inst = t.position === "instructor";
  if (!st) {
    box.appendChild(ghostEmpty("pay", "설정하면 이렇게 보여요", can ? "기본급·단가·공제를 넣어주세요" : "본인이나 앱 관리자가 입력하면 계산돼요", can ? "급여 설정하기" : null, () => openSalSet(t, null, mStart)));
  } else {
    // 도넛: 기본급 · 수업 수당 · 인센티브 (차례로 그려지기 · 가운데 숫자 올라가기 · 눌러서 강조 · 달 바꾸면 모양 바뀌기)
    const base = inst ? 0 : st.base, inc = c.lines.filter(l => /등록/.test(l[0])).reduce((x, l) => x + l[2], 0), lesson = c.gross - base - inc;
    const segs = [["기본급", base, "#1f5fd6"], ["수업 수당", lesson, "#7fa8f5"], ["인센티브", inc, "#0e7a4f"]];
    const r = 56, C = +(2 * Math.PI * r).toFixed(2), GAP = 2;
    let acc = 0; const geo = segs.map(([, v]) => { const len = c.gross ? Math.max(0, v) / c.gross * C : 0; const g = { len: Math.max(0, len - (len > GAP ? GAP : 0)), off: -acc }; acc += len; return g; });
    const dkey = `${t.id}|${mStart}`, prevD = donutState && donutState.who === t.id ? donutState : null;
    const mode = !prevD ? "draw" : prevD.key !== dkey ? "morph" : "none";
    const top = document.createElement("div"); top.className = "sdonut";
    const start = i => mode === "morph" ? prevD.geo[i] : mode === "draw" ? { len: 0, off: geo[i].off } : geo[i];
    top.innerHTML = `<div class="dc"><svg viewBox="0 0 150 150" role="img" aria-label="세전 ${won(c.gross)} 구성"><circle cx="75" cy="75" r="${r}" fill="none" stroke="#edf1f7" stroke-width="20"/>${segs.map(([, , col], i) => `<circle class="arc" data-i="${i}" cx="75" cy="75" r="${r}" fill="none" stroke="${col}" stroke-width="20" style="stroke-dasharray:${start(i).len.toFixed(1)} ${C};stroke-dashoffset:${start(i).off.toFixed(1)}"/>`).join("")}</svg><div class="c"><span id="dLab">세전</span><b id="dVal">${mode === "draw" ? "0만" : man(c.gross)}</b></div></div>
      <div class="dl">${segs.map(([n, v, col], i) => v > 0 ? `<button type="button" data-i="${i}"><span style="--c:${col}">${n}</span><b>${man(v)}</b></button>` : "").join("")}<div class="neg"><span style="--c:var(--danger)">공제 ${esc(c.dedLabel)}</span><b>−${man(c.ded)}</b></div></div>`;
    box.appendChild(top);
    const arcs = [...top.querySelectorAll(".arc")], reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const setArc = (el, g) => { el.style.strokeDasharray = `${g.len.toFixed(1)} ${C}`; el.style.strokeDashoffset = `${g.off.toFixed(1)}`; };
    if (mode !== "none") {
      if (reduce) arcs.forEach((el, i) => setArc(el, geo[i]));
      else requestAnimationFrame(() => requestAnimationFrame(() => arcs.forEach((el, i) => {
        el.style.transition = (mode === "draw" ? `stroke-dasharray .6s cubic-bezier(.3,.8,.3,1) ${i * 0.32}s` : "stroke-dasharray .6s ease-in-out, stroke-dashoffset .6s ease-in-out") + ", stroke-width .2s, opacity .2s";
        setArc(el, geo[i]);
      })));
      // 가운데 숫자 올라가기 (그려지는 동안)
      const dv = top.querySelector("#dVal"), from = mode === "morph" ? prevD.gross : 0, t0 = performance.now(), dur = mode === "draw" ? 1250 : 600;
      if (!reduce) { const step = now => { const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3); if (!dv.isConnected || selI != null) return; dv.textContent = man(from + (c.gross - from) * e); if (k < 1) requestAnimationFrame(step); }; requestAnimationFrame(step); }
      else dv.textContent = man(c.gross);
    }
    donutState = { who: t.id, key: dkey, geo, gross: c.gross };
    // 눌러서 강조: 조각이나 범례를 누르면 그 항목만 두껍게, 가운데에 그 금액
    let selI = null;
    const pick = i => {
      selI = selI === i ? null : i;
      top.classList.toggle("sel", selI != null);
      arcs.forEach((el, k) => el.classList.toggle("on", k === selI));
      top.querySelectorAll(".dl button").forEach(bt => bt.classList.toggle("on", Number(bt.dataset.i) === selI));
      $("dLab").textContent = selI == null ? "세전" : segs[selI][0]; $("dVal").textContent = man(selI == null ? c.gross : segs[selI][1]);
    };
    arcs.forEach(el => el.addEventListener("click", () => pick(Number(el.dataset.i))));
    top.querySelectorAll(".dl button").forEach(bt => bt.onclick = () => pick(Number(bt.dataset.i)));
    const net = document.createElement("div"); net.className = "snet";
    net.innerHTML = `<span>실수령 예상</span><b data-to="${c.net}">${won(c.net)}</b>`;
    box.appendChild(net);
    countUp(net.querySelector("b[data-to]"), `${t.id}|${mStart}`);
    // 핵심 숫자 + 지난달 비교
    const pv = d.prev && d.prev.mStart ? salCalc(t, salSettingFor(d.settings, t.id, d.prev.mStart) || st, d.prev.lessons.filter(l => l.trainer_id === t.id), d.prev.regs.filter(r => r.trainer_id === t.id)) : null;
    const diff = (a, b, unit) => b == null ? "" : a === b ? `<small class="same">지난달 같음</small>` : `<small class="${a > b ? "up" : "down"}">지난달 ${a > b ? "+" : "−"}${Math.abs(a - b)}${unit}</small>`;
    const regN = regs.length, regAmt = c.lines.filter(l => /등록/.test(l[0])).reduce((x, l) => x + l[2], 0);
    const kp = document.createElement("div"); kp.className = "skpis";
    kp.innerHTML = inst
      ? `<div><span>수업</span><b>${c.pgN + c.teamN}회</b>${diff(c.pgN + c.teamN, pv && pv.pgN + pv.teamN, "회")}</div><div><span>단체 포함</span><b>${c.teamN}회</b>${diff(c.teamN, pv && pv.teamN, "회")}</div><div><span>신규·재등록</span><b>${regN}건</b>${regAmt ? `<small class="up">+${won(regAmt)}</small>` : `<small class="same">없음</small>`}</div>`
      : `<div><span>개인·그룹</span><b>${c.heads}명</b>${diff(c.heads, pv && pv.heads, "명")}</div><div><span>단체</span><b>${c.teamN}회</b>${diff(c.teamN, pv && pv.teamN, "회")}</div><div><span>신규·재등록</span><b>${regN}건</b>${regAmt ? `<small class="up">+${won(regAmt)}</small>` : `<small class="same">없음</small>`}</div>`;
    box.appendChild(kp);
  }
  const notes = [];
  if (c.unchecked) notes.push(`미체크 ${c.unchecked}명 · 출석 체크하면 반영돼요`);
  if (c.prev) notes.push(`이전 결제분 ${c.prev}명은 급여에서 빠져요`);
  if (notes.length) { const nb = document.createElement("div"); nb.className = "snote"; nb.textContent = notes.join(" · "); box.appendChild(nb); }
  if (can) {
    const bar = document.createElement("div"); bar.className = "sacts";
    bar.innerHTML = st ? `<button type="button" class="lvab" id="slSet">급여 설정</button><button type="button" class="lvab pr" id="slReg">+ 등록 추가</button>` : `<button type="button" class="lvab" id="slReg" style="grid-column:1/-1">+ 등록 추가</button>`;
    box.appendChild(bar);
    if ($("slSet")) $("slSet").onclick = () => openSalSet(t, st, mStart);
    $("slReg").onclick = () => openSalReg(t, null, st);
  }
  if (st) { const fm = st.from_month.slice(0, 7).split("-"); const h = document.createElement("div"); h.className = "hint"; h.textContent = `${fm[0]}년 ${Number(fm[1])}월부터 적용된 설정으로 계산했어요 · 개인·그룹 1명당 ${won(st.per_head || 0)} · 공제 ${c.dedLabel}`; if (inst) h.textContent = `${fm[0]}년 ${Number(fm[1])}월부터 적용된 설정 · 수업 1회당 ${won(st.per_lesson)} · 공제 ${c.dedLabel}`; box.appendChild(h); }
  // 수업 + 등록을 날짜순 한 목록으로
  const items = [...(salFilter !== "r" ? lessons.map(l => ({ k: "l", date: l.date, t: String(l.start_time).slice(0, 5), l })) : []), ...(salFilter !== "l" ? regs.map(r => ({ k: "r", date: r.date, t: "99", r })) : [])].sort((a, b) => b.date.localeCompare(a.date) || b.t.localeCompare(a.t)); // 최신순
  { const td = todayIso(), past = items.filter(i => i.date <= td), fut = items.filter(i => i.date > td).reverse(); items.length = 0; items.push(...past, ...(fut.length ? [{ k: "h", n: fut.length }] : []), ...fut); } // 지난 수업 최신순 → 앞으로 예정은 아래
  const sec = document.createElement("div"); sec.className = "ssec";
  // 전체 / 수업 / 등록 골라 보기 (filter chips)
  const FC = [["all", "전체", lessons.length + regs.length], ["l", "수업", lessons.length], ["r", "등록", regs.length]];
  sec.innerHTML = `<div class="sfc" role="group" aria-label="목록 골라 보기">${FC.map(([k, n, c]) => `<button type="button" data-f="${k}" aria-pressed="${salFilter === k}">${n} <b>${c}</b></button>`).join("")}</div>${items.length > 8 ? `<button type="button" class="linkbtn" id="salAll">${salShowAll ? "접기" : "전체 보기 ›"}</button>` : ""}`;
  sec.querySelectorAll(".sfc button").forEach(b => b.onclick = () => { if (salFilter === b.dataset.f) return; salFilter = b.dataset.f; salShowAll = false; render(); });
  box.appendChild(sec);
  const ll = document.createElement("div"); ll.className = "slist";
  if (!items.length) ll.innerHTML = `<div class="hint" style="padding:10px 0">${salFilter === "r" ? "이 달 등록 기록이 없어요." : "이 달 수업이 없어요."}</div>`;
  (salShowAll ? items : items.slice(0, 8)).forEach(it => {
    if (it.k === "h") { const h = document.createElement("div"); h.className = "sfut"; h.textContent = `앞으로 예정 ${it.n}개`; ll.appendChild(h); return; }
    const el = document.createElement(it.k === "r" && can ? "button" : "div"); if (el.tagName === "BUTTON") el.type = "button";
    const day = `<span class="d"><b>${Number(it.date.slice(8))}</b><span>${dow(it.date)}</span></span>`;
    if (it.k === "r") {
      const r = it.r, pct = st ? Number(r.kind === "new" ? st.new_pct : st.re_pct) : 0;
      el.className = "sli";
      el.innerHTML = `${day}<span class="tx"><b>${r.kind === "new" ? "신규 등록" : "재등록"}${r.athlete ? ` · ${esc(r.athlete)}` : ""}</b><span>${won(r.amount)} × ${pct}%${r.memo ? ` · ${esc(r.memo)}` : ""}</span></span><span class="tag g">+${won(Math.round(r.amount * pct / 100))}</span>`;
      if (can) el.onclick = () => openSalReg(t, r, st);
    } else {
      const l = it.l, ok = l.type === "team" || l.counted > 0;
      el.className = "sli" + (ok ? "" : " muted");
      const kind = LABEL[l.type] + (l.branch_id !== hb ? ` · ${BN(l.branch_id)}` : "");
      const who = l.type === "team" ? [l.team, l.grade].filter(Boolean).join(" ") : [l.names, l.same_free ? `당일취소(미차감) ${l.same_free}` : "", l.prior ? `사전취소 ${l.prior}` : "", l.prev ? `이전 결제분 ${l.prev}` : "", l.unchecked ? `미체크 ${l.unchecked}` : ""].filter(Boolean).join(" · ");
      const tag = l.type === "team" ? "1회" : inst ? (l.counted ? "1회" : "미반영") : `${l.counted}명`;
      el.innerHTML = `${day}<span class="tx"><b>${String(l.start_time).slice(0, 5)} ${esc(kind)}</b><span>${esc(who) || "&nbsp;"}</span></span><span class="tag${ok ? "" : " off"}">${tag}</span>`;
    }
    ll.appendChild(el);
  });
  box.appendChild(ll);
  if ($("salAll")) $("salAll").onclick = () => { salShowAll = !salShowAll; render(); };
}
let salShowAll = false, salFilter = "all";
/* 급여 설정 창 */
let ssT = null, ssRow = null, ssD = "none";
function setSsDed(k) {
  ssD = k; press("#ssDed button", "d", k);
  const v = $("ssDedV"); v.hidden = k === "none" || k === "3.3";
  v.placeholder = k === "pct" ? "공제 % (예: 9.4)" : "매달 공제 금액 (원)";
}
document.querySelectorAll("#ssDed button").forEach(b => b.onclick = () => { setSsDed(b.dataset.d); if (!$("ssDedV").hidden) $("ssDedV").focus(); });
function ssFill() {
  const m = $("ssFrom").value + "-01";
  ssRow = salData ? salData.settings.find(r => r.trainer_id === ssT.id && r.from_month === m) || null : null;
  $("ssDel").hidden = !ssRow;
}
function openSalSet(t, cur, mStart) {
  ssT = t; const inst = t.position === "instructor";
  $("ssSub").textContent = `${t.name} 트레이너 · ${POS[t.position]}`;
  $("ssStaff").hidden = inst; $("ssInst").hidden = !inst;
  $("ssFrom").value = mStart.slice(0, 7);
  const c = cur || {};
  $("ssBase").value = c.base ?? ""; $("ssHead").value = c.per_head ?? ""; $("ssTeam").value = c.per_team ?? ""; $("ssLesson").value = c.per_lesson ?? "";
  $("ssNew").value = c.new_pct != null ? Number(c.new_pct) : ""; $("ssRe").value = c.re_pct != null ? Number(c.re_pct) : "";
  setSsDed(c.ded_kind || "none"); $("ssDedV").value = c.ded_value != null && Number(c.ded_value) ? Number(c.ded_value) : "";
  $("ssErr").textContent = ""; ssFill(); show($("salSetSheet"));
}
$("ssFrom").onchange = ssFill;
$("ssForm").onsubmit = e => { e.preventDefault(); busy($("ssForm").querySelector(".primary"), async () => {
  const fm = $("ssFrom").value; if (!fm) return $("ssErr").textContent = "적용 시작 월을 골라주세요.";
  const num = id => { const v = $(id).value.trim(); return v === "" ? 0 : Number(v); };
  const row = { trainer_id: ssT.id, from_month: fm + "-01", base: num("ssBase"), per_head: num("ssHead"), per_team: num("ssTeam"), per_lesson: num("ssLesson"),
    new_pct: num("ssNew"), re_pct: num("ssRe"), ded_kind: ssD, ded_value: ssD === "pct" || ssD === "fixed" ? num("ssDedV") : 0, updated_by: me.id, updated_at: new Date().toISOString() };
  if (Object.values(row).some(v => typeof v === "number" && (isNaN(v) || v < 0))) return $("ssErr").textContent = "숫자를 0 이상으로 입력해주세요.";
  if (row.new_pct > 100 || row.re_pct > 100 || (ssD === "pct" && row.ded_value > 100)) return $("ssErr").textContent = "%는 100 이하로 입력해주세요.";
  if (ssD === "pct" && !row.ded_value) return $("ssErr").textContent = "공제 %를 입력해주세요.";
  if (ssD === "fixed" && !row.ded_value) return $("ssErr").textContent = "공제 금액을 입력해주세요.";
  [["base", "per_head", "per_team", "per_lesson"]].flat().forEach(k => row[k] = Math.round(row[k]));
  const { error } = await sb.from("pay_settings").upsert(row, { onConflict: "trainer_id,from_month" });
  if (error) return $("ssErr").textContent = friendly(error);
  close(); toast("급여 설정을 저장했어요"); salData = null; render();
}); };
$("ssDel").onclick = () => confirmBtn($("ssDel"), "정말 삭제", () => busy($("ssDel"), async () => {
  if (!ssRow) return;
  const { error } = await sb.from("pay_settings").delete().eq("id", ssRow.id);
  if (error) return toast(friendly(error), true);
  close(); toast("설정을 삭제했어요"); salData = null; render();
}));
/* 신규·재등록 창 */
let srT = null, srRow = null, srK = "new", srSt = null;
function setSrKind(k) { srK = k; press("#srKinds button", "k", k); srHint(); }
function srHint() {
  const a = Number($("srAmt").value) || 0, pct = srSt ? Number(srK === "new" ? srSt.new_pct : srSt.re_pct) : null;
  $("srHint").textContent = pct == null ? "급여 설정에서 %를 정하면 인센티브가 계산돼요." : a ? `인센티브 ${won(Math.round(a * pct / 100))} (${pct}%)` : `설정한 ${srK === "new" ? "신규" : "재등록"} ${pct}%로 계산돼요.`;
}
document.querySelectorAll("#srKinds button").forEach(b => b.onclick = () => setSrKind(b.dataset.k));
$("srAmt").oninput = srHint;
function openSalReg(t, r, st) {
  srT = t; srRow = r; srSt = st;
  $("srTitle").textContent = r ? "등록 수정" : "등록 추가";
  $("srAth").value = r ? r.athlete : ""; $("srAmt").value = r ? r.amount : ""; $("srMemo").value = r ? r.memo : "";
  const today = todayIso(), ms = iso(salMonth), me2 = monthEnd(salMonth);
  $("srDate").value = r ? r.date : today >= ms && today <= me2 ? today : ms;
  $("srDel").hidden = !r; $("srErr").textContent = "";
  setSrKind(r ? r.kind : "new"); show($("salRegSheet"));
}
$("srForm").onsubmit = e => { e.preventDefault(); busy($("srForm").querySelector(".primary"), async () => {
  const amt = Number($("srAmt").value), date = $("srDate").value;
  if (!$("srAmt").value || isNaN(amt) || amt < 0) return $("srErr").textContent = "결제 금액을 입력해주세요.";
  if (!date) return $("srErr").textContent = "날짜를 골라주세요.";
  const row = { trainer_id: srT.id, kind: srK, athlete: $("srAth").value.trim(), amount: Math.round(amt), date, memo: $("srMemo").value.trim() };
  const { error } = srRow ? await sb.from("pay_regs").update(row).eq("id", srRow.id) : await sb.from("pay_regs").insert(row);
  if (error) return $("srErr").textContent = friendly(error);
  close(); toast(srRow ? "등록을 수정했어요" : "등록을 추가했어요"); salData = null;
  const [y, m] = date.split("-").map(Number); if (y !== salMonth.getFullYear() || m !== salMonth.getMonth() + 1) toast(`${m}월 급여에 들어가요`);
  render();
}); };
$("srDel").onclick = () => confirmBtn($("srDel"), "정말 삭제", () => busy($("srDel"), async () => {
  const { error } = await sb.from("pay_regs").delete().eq("id", srRow.id);
  if (error) return toast(friendly(error), true);
  close(); toast("등록을 삭제했어요"); salData = null; render();
}));
/* ---------- 연차 (내 연차 · 트레이너 연차) ---------- */
// 저장은 분 단위. 1일 = 8시간 = 480분
const DAYMIN = 480;
let lvOpen = false, lvList = false, lvWho = null, lvOff = 0, lvData = null, lvTok = 0;
const lvDays = m => { const v = Math.round(m / DAYMIN * 100) / 100; return String(v); };
const lvHM = m => { const h = Math.floor(Math.abs(m) / 60), mi = Math.abs(m) % 60; return `${h ? h + "시간" : ""}${h && mi ? " " : ""}${mi ? mi + "분" : ""}` || "0분"; };
const canEditLv = tid => !!me && (me.id === tid || isAdmin());
const addYears = (isoD, n) => { const [y, m, d] = isoD.split("-").map(Number); const t = new Date(y + n, m - 1, d); return iso(t); };
const minusDay = isoD => { const [y, m, d] = isoD.split("-").map(Number); return iso(new Date(y, m - 1, d - 1)); };
// 계약 기록으로 연차 기간 만들기: 계약 월 1일부터 1년씩, 다음 계약이 시작되면 전날에 끝남
function lvPeriods(contracts) {
  const cs = contracts.slice().sort((a, b) => a.start_month.localeCompare(b.start_month)), today = todayIso(), out = [];
  cs.forEach((c, i) => {
    const next = cs[i + 1] ? cs[i + 1].start_month : null;
    for (let k = 0; ; k++) {
      const from = addYears(c.start_month, k); if (next && from >= next) break; if (from > today && out.length) break;
      let to = minusDay(addYears(c.start_month, k + 1)), cut = false;
      if (next && to >= next) { to = minusDay(next); cut = true; }
      out.push({ from, to, cut, base: c.base_days, cid: c.id });
      if (from > today) break;
    }
  });
  let cur = out.findIndex(p => p.from <= today && p.to >= today); if (cur < 0) cur = out.length - 1;
  return { list: out, cur };
}
function lvPeriod(contracts, off) {
  const ps = lvPeriods(contracts); const i = ps.cur + off;
  return i >= 0 && i < ps.list.length ? { ...ps.list[i], k: i, first: i === 0 } : null;
}
// 일요일 빼고 날짜 세기
const workDaysBetween = (a, b) => { let n = 0; const [y1, m1, d1] = a.split("-").map(Number); const t = new Date(y1, m1 - 1, d1); while (iso(t) <= b) { if (t.getDay() !== 0) n++; t.setDate(t.getDate() + 1); } return n; };
function lvCalc(st, logs, per) {
  const inP = logs.filter(l => per && l.date >= per.from && l.date <= per.to);
  const base = (per ? per.base : 12) * DAYMIN;
  const bonus = inP.filter(l => l.kind === "bonus").reduce((s, l) => s + l.minutes, 0);
  const used = inP.filter(l => l.kind !== "bonus").reduce((s, l) => s + l.minutes, 0);
  return { inP, base, bonus, used, total: base + bonus, left: base + bonus - used };
}
function openLv(list) {
  if (layer() !== "lv" && layer() !== "lvd") history.pushState({ layer: "lv" }, "");
  salOpen = false; salWho = null; mgrOpen = false; mgrDetail = null;
  lvOpen = true; lvList = list; lvWho = list ? null : me.id; lvOff = 0; lvData = null; lvFx = { key: "" }; render(); window.scrollTo(0, 0);
}
function openLvWho(tid) { history.pushState({ layer: "lvd" }, ""); lvWho = tid; lvOff = 0; lvFx = { key: "" }; render(); window.scrollTo(0, 0); }
$("lvBtn").onclick = () => openLv(false);
$("lvAllBtn").onclick = () => openLv(true);
$("lvBack").onclick = () => history.back();
$("lvPrev").onclick = () => { lvOff--; render(); };
$("lvNext").onclick = () => { if (lvOff < 0) { lvOff++; render(); } };
async function lvLoad() {
  if (lvData && !lvData.stale) return lvData;
  const tok = ++lvTok;
  const [st, lg] = await Promise.all([sb.from("leave_contracts").select("*").order("start_month"), fetchAll("leave_logs", "*", q => q.order("date", { ascending: false }))]);
  if (st.error) throw st.error;
  if (tok !== lvTok) return null;
  lvData = { settings: st.data || [], logs: lg || [] }; return lvData;
}
async function renderLv() {
  const box = $("list"); $("summary").innerHTML = "";
  const showList = lvList && !lvWho, t = lvWho ? T(lvWho) : null;
  $("lvTitle").textContent = showList ? "트레이너 연차" : t && t.id === me.id ? "내 연차" : `${t ? t.name : ""} 트레이너 연차`;
  $("lvSub2").textContent = t && !showList ? [POS[t.position], homeBranch(t) ? BN(homeBranch(t)) : ""].filter(Boolean).join(" · ") : "";
  $("hLv").querySelector(".lvper").hidden = showList;
  $("hLv").querySelector(".back").hidden = !lvWho || (!lvList && lvWho === me.id); // 메뉴에서 연 내 연차는 위쪽 제목만
  if (!lvData) box.innerHTML = SKEL();
  let d; try { d = await lvLoad(); } catch (e) { box.innerHTML = `<div class="empty">${esc(friendly(e))}</div>`; return; }
  if (!d || !lvOpen) return;
  if (showList) return renderLvList(box, d);
  renderLvOne(box, d, t);
}
function renderLvList(box, d) {
  box.innerHTML = "";
  const pool = salViewable().filter(t => t.active);
  const lg = document.createElement("div"); lg.className = "ledger";
  const rank = (t, b) => isMgr(t, b) ? 0 : t.position === "staff" ? 1 : 2;
  const row = t => {
    const cs = d.settings.filter(s => s.trainer_id === t.id), st = cs.length ? cs : null, per = st && lvPeriod(cs, 0), c = lvCalc(st, d.logs.filter(l => l.trainer_id === t.id), per);
    const r = document.createElement("button"); r.type = "button"; r.className = "lr tline";
    r.innerHTML = `<span class="d" style="font-family:var(--sans)">${esc(t.name)}</span><span class="c"><b>${st ? `남은 ${lvDays(c.left)}일 <small style="color:var(--muted);font-weight:500">/ ${lvDays(c.total)}일</small>` : "계약 기록 없음"}</b><span>${esc(POS[t.position])}${st ? ` · 사용 ${lvDays(c.used)}일` : ""}</span>${st ? `<span class="dbar" aria-hidden="true"><i style="width:${c.total ? Math.max(0, Math.min(100, c.left / c.total * 100)) : 0}%"></i></span>` : ""}</span><span class="rn chev">›</span>`;
    r.onclick = () => openLvWho(t.id); lg.appendChild(r);
  };
  const head = txt => { const h = document.createElement("div"); h.className = "grphead"; h.textContent = txt; lg.appendChild(h); };
  branches.filter(b => b.active).forEach(b => {
    const inB = pool.filter(t => homeBranch(t) === b.id).sort((x, y) => rank(x, b.id) - rank(y, b.id) || x.name.localeCompare(y.name, "ko"));
    if (inB.length) { head(b.name); inB.forEach(row); }
  });
  $("summary").innerHTML = `<span>${pool.length}명 · 지금 연차 기간 기준</span><span class="hint">${isAdmin() ? "이름을 눌러 기록을 보고 고칠 수 있어요" : "보기 전용이에요"}</span>`;
  box.appendChild(lg);
}
function renderLvOne(box, d, t) {
  box.innerHTML = "";
  if (!t) { box.innerHTML = `<div class="empty">트레이너를 찾을 수 없어요.</div>`; return; }
  const cs = d.settings.filter(s => s.trainer_id === t.id), st = cs.length ? cs : null, can = canEditLv(t.id);
  const per = st && lvPeriod(cs, lvOff);
  $("lvPeriod").textContent = per ? `${per.from.replace(/-/g, ".")} ~ ${per.to.replace(/-/g, ".")}` : "연차 기간 없음";
  $("lvPsub").textContent = ""; // 기간 옆 설명은 넣지 않음 (화면 넓어짐 방지)
  $("lvNext").disabled = lvOff >= 0; $("lvPrev").disabled = !per || per.first;
  $("hLv").querySelector(".lvper").hidden = !st; // 계약이 없으면 기간 줄 숨김
  if (!st) {
    box.appendChild(ghostEmpty("leave", "계약을 넣으면 이렇게 보여요", can ? "계약 연도와 월을 넣으면 연차가 계산돼요" : "본인이나 앱 관리자가 입력하면 계산돼요", can ? "연차 설정하기" : null, () => openLvSet(t)));
    return;
  }
  const c = lvCalc(st, d.logs.filter(l => l.trainer_id === t.id), per);
  const ended = per.to < todayIso();
  const uA = c.inP.filter(l => l.kind === "annual").reduce((x, l) => x + l.minutes, 0), uH = c.inP.filter(l => l.kind === "hour").reduce((x, l) => x + l.minutes, 0);
  const pc = m => c.total ? Math.max(0, Math.min(100, m / c.total * 100)) : 0;
  // 파란 카드 (쌓인 막대) + 효과: 숫자 줄어들기, 막대 차례로 채우기, 범례 눌러 강조
  const key = `${t.id}|${per.from}`, prev = lvFx.key === key ? lvFx : null, fresh = !prev;
  if (fresh) lvFocus = null;
  const wA = pc(uA), wH = pc(uH), leftV = Math.max(0, c.left);
  const top = document.createElement("div"); top.className = "lvhero" + (ended ? " ended" : "") + (lvFocus ? " fx-" + lvFocus : "");
  top.innerHTML = `<span class="l">${ended ? "기간이 끝나 없어진 연차" : "남은 연차"}</span><b class="n"><span class="nv">${lvDays(c.left)}</span><small>일</small></b>
    <span class="h"><span class="hv">${lvHM(leftV)}</span>${c.left < 0 ? " 초과" : ""} · 총 ${lvDays(c.total)}일 중${c.bonus ? ` (포상 +${lvDays(c.bonus)}일 포함)` : ""}</span>
    <div class="sbar" role="img" aria-label="연차 ${lvDays(uA)}일, 시간차 ${lvDays(uH)}일 사용, ${lvDays(leftV)}일 남음"><i class="sa" style="background:#fff"></i><i class="sh" style="background:#c9b8ff"></i><i class="sl"></i></div>
    <div class="leg"><button type="button" data-f="annual" style="--c:#fff">연차 ${lvDays(uA)}일</button><button type="button" data-f="hour" style="--c:#c9b8ff">시간차 ${lvDays(uH)}일</button><button type="button" data-f="left" style="--c:rgb(255 255 255/.35)">남음 ${lvDays(leftV)}일</button></div>`;
  top.querySelectorAll(".leg button").forEach(b => { b.setAttribute("aria-pressed", lvFocus === b.dataset.f); b.onclick = () => { lvFocus = lvFocus === b.dataset.f ? null : b.dataset.f; lvFx.quiet = true; renderLvOne(box, d, t); }; });
  const reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const sa = top.querySelector(".sa"), sh = top.querySelector(".sh");
  const quiet = lvFx.quiet; lvFx.quiet = false;
  const changed = prev && prev.left !== c.left;
  if (reduce || quiet || (prev && !changed)) { sa.style.width = wA + "%"; sh.style.width = wH + "%"; }
  else {
    // 처음: 0에서 차례로 / 기록 바뀜: 이전 너비에서 새 너비로
    sa.style.width = (fresh ? 0 : prev.wA) + "%"; sh.style.width = (fresh ? 0 : prev.wH) + "%";
    requestAnimationFrame(() => requestAnimationFrame(() => { top.classList.add("go"); sa.style.width = wA + "%"; sh.style.width = wH + "%"; }));
    lvCount(top, fresh ? c.total : prev.left, c.left);
  }
  const ids = new Set(c.inP.map(l => l.id)), newIds = prev && changed ? c.inP.filter(l => !prev.ids.has(l.id)).map(l => l.id) : [];
  lvFx = { key, left: c.left, wA, wH, ids };
  box.appendChild(top);
  if (can && lvOff === 0) {
    const bar = document.createElement("div"); bar.className = "lvacts";
    bar.innerHTML = `<button type="button" class="lvab pr" id="lvUse">+ 연차 쓰기</button><button type="button" class="lvab" id="lvBonus">포상</button><button type="button" class="lvab" id="lvSet">설정</button>`;
    box.appendChild(bar);
    $("lvUse").onclick = () => openLvUse(t, null, c, per); $("lvBonus").onclick = () => openLvBonus(t, null, per); $("lvSet").onclick = () => openLvSet(t);
  }
  // 타임라인
  const tl = document.createElement("div"); tl.className = "lvtl" + (fresh && !reduce ? " anim" : "");
  const shown = lvFocus === "annual" || lvFocus === "hour" ? c.inP.filter(l => l.kind === lvFocus) : c.inP;
  tl.innerHTML = `<div class="lvsec">${lvFocus === "annual" ? "연차 기록" : lvFocus === "hour" ? "시간차 기록" : "기록"} ${shown.length}건${lvFocus === "annual" || lvFocus === "hour" ? `<button type="button" class="lvall">전체 보기</button>` : ""}</div>`;
  const allB = tl.querySelector(".lvall"); if (allB) allB.onclick = () => { lvFocus = null; lvFx.quiet = true; renderLvOne(box, d, t); };
  if (!shown.length) tl.insertAdjacentHTML("beforeend", `<div class="hint" style="padding:8px 0">이 기간 기록이 없어요.</div>`);
  const today = todayIso(); let n = 0;
  shown.slice().sort((a, b) => b.date.localeCompare(a.date)).forEach(l => {
    const el = document.createElement(can ? "button" : "div"); if (can) el.type = "button";
    el.className = "lvti " + l.kind + (l.date > today ? " fut" : "") + (newIds.includes(l.id) ? " flash" : "");
    if (tl.classList.contains("anim") && n < 14) el.style.setProperty("--d", `${120 + n * 45}ms`); n++;
    const title = l.kind === "bonus" ? `포상 연차 +${lvDays(l.minutes)}일` : l.kind === "annual" ? `연차 ${lvDays(l.minutes)}일` : `시간차 ${lvHM(l.minutes)}`;
    const dt = `${Number(l.date.slice(5, 7))}월 ${Number(l.date.slice(8))}일 (${dow(l.date)})${l.kind === "annual" && l.end_date !== l.date ? ` ~ ${Number(l.end_date.slice(5, 7))}월 ${Number(l.end_date.slice(8))}일` : ""}`;
    const sub = [dt, l.memo, l.kind === "hour" ? `${lvDays(l.minutes)}일` : "", l.date > today ? "예정" : "", l.created_by && l.created_by !== l.trainer_id ? `${(T(l.created_by) || {}).name || ""} 입력` : ""].filter(Boolean).join(" · ");
    el.innerHTML = `<span class="dot" aria-hidden="true"></span><span class="tx"><b>${title}</b><span>${esc(sub)}</span></span><span class="v">${l.kind === "bonus" ? "+" : "−"}${lvDays(l.minutes)}</span>`;
    if (can) el.onclick = () => l.kind === "bonus" ? openLvBonus(t, l, per) : openLvUse(t, l, c, per);
    tl.appendChild(el);
  });
  box.appendChild(tl);
}
/* 연차 화면 효과 상태 */
let lvFx = { key: "" }, lvFocus = null;
function lvCount(top, from, to) {
  const nv = top.querySelector(".nv"), hv = top.querySelector(".hv"), t0 = performance.now(), dur = 900;
  const step = now => {
    const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3), m = Math.round(from + (to - from) * e);
    nv.textContent = lvDays(m); hv.textContent = lvHM(Math.max(0, m));
    if (k < 1 && nv.isConnected) requestAnimationFrame(step);
  };
  nv.textContent = lvDays(from); hv.textContent = lvHM(Math.max(0, from)); requestAnimationFrame(step);
}
/* 연차·시간차 쓰기 */
let luT = null, luRow = null, luK = "annual", luH = 1, luM = 0, luC = null;
function luMinutes() {
  if (luK === "hour") return luH * 60 + luM;
  const a = $("luDate").value, b = $("luEnd").value || a; if (!a || b < a) return 0;
  return workDaysBetween(a, b) * DAYMIN;
}
function luDraw() {
  press("#luKinds button", "k", luK); press("#luMins button", "m", String(luM));
  $("luEndBox").hidden = luK !== "annual"; $("luHourBox").hidden = luK !== "hour"; $("luDateLbl").textContent = luK === "annual" ? "시작일" : "날짜";
  $("luH").textContent = luH; $("luHm").disabled = luH <= 0; $("luHp").disabled = luH >= 8;
  const m = luMinutes(), prev = luRow ? luRow.minutes : 0, after = luC.left + prev - m;
  const h = $("luHint");
  if (!m) { h.className = "roundinfo"; h.textContent = luK === "annual" ? "날짜를 골라주세요" : "시간을 골라주세요"; return; }
  h.className = "roundinfo" + (after < 0 ? " bad" : "");
  h.textContent = `${luK === "annual" ? `${m / DAYMIN}일 (일요일 제외)` : `${lvHM(m)} = ${lvDays(m)}일`} · 남은 연차 ${lvDays(luC.left + prev)}일 → ${lvDays(after)}일${after < 0 ? " (남은 연차를 넘어요)" : ""}`;
}
document.querySelectorAll("#luKinds button").forEach(b => b.onclick = () => { luK = b.dataset.k; luDraw(); });
document.querySelectorAll("#luMins button").forEach(b => b.onclick = () => { luM = Number(b.dataset.m); if (luH === 8) luM = 0; luDraw(); });
$("luHm").onclick = () => { luH = Math.max(0, luH - 1); luDraw(); };
$("luHp").onclick = () => { luH = Math.min(8, luH + 1); if (luH === 8) luM = 0; luDraw(); };
$("luDate").onchange = () => { if (!$("luEnd").value || $("luEnd").value < $("luDate").value) $("luEnd").value = $("luDate").value; luDraw(); };
$("luEnd").onchange = luDraw;
function openLvUse(t, row, c, per) {
  luT = t; luRow = row; luC = c; $("luErr").textContent = "";
  $("luTitle").textContent = row ? "기록 수정" : "연차 쓰기"; $("luSub").textContent = `${t.name} 트레이너 · ${per.from.replace(/-/g, ".")} ~ ${per.to.replace(/-/g, ".")}`;
  luK = row ? row.kind : "annual"; luH = row && row.kind === "hour" ? Math.floor(row.minutes / 60) : 1; luM = row && row.kind === "hour" ? row.minutes % 60 : 0;
  const today = todayIso(); $("luDate").value = row ? row.date : today; $("luEnd").value = row ? row.end_date : today;
  $("luDate").min = $("luEnd").min = per.from; $("luDate").max = $("luEnd").max = per.to;
  $("luMemo").value = row ? row.memo : ""; $("luDel").hidden = !row; luDraw(); show($("lvUseSheet"));
}
$("luForm").onsubmit = e => { e.preventDefault(); busy($("luForm").querySelector(".primary"), async () => {
  const m = luMinutes(), date = $("luDate").value;
  if (!date) return $("luErr").textContent = "날짜를 골라주세요.";
  if (!m) return $("luErr").textContent = luK === "annual" ? "일요일만 고르셨어요. 날짜를 다시 골라주세요." : "시간을 골라주세요.";
  const row = { trainer_id: luT.id, kind: luK, date, end_date: luK === "annual" ? ($("luEnd").value || date) : date, minutes: m, memo: $("luMemo").value.trim() };
  const { error } = luRow ? await sb.from("leave_logs").update(row).eq("id", luRow.id) : await sb.from("leave_logs").insert({ ...row, created_by: me.id });
  if (error) return $("luErr").textContent = friendly(error);
  close(); toast(luRow ? "기록을 고쳤어요" : `${luK === "annual" ? "연차" : "시간차"}를 기록했어요`); if (lvData) lvData.stale = true; workCache = {}; render();
}); };
$("luDel").onclick = () => confirmBtn($("luDel"), "정말 삭제", () => busy($("luDel"), async () => {
  const { error } = await sb.from("leave_logs").delete().eq("id", luRow.id);
  if (error) return toast(friendly(error), true);
  close(); toast("삭제했어요"); if (lvData) lvData.stale = true; workCache = {}; render();
}));
/* 포상 연차 */
let lbT = null, lbRow = null;
function openLvBonus(t, row, per) {
  lbT = t; lbRow = row; $("lbErr").textContent = ""; $("lbTitle").textContent = row ? "포상 연차 수정" : "포상 연차 추가";
  $("lbDays").value = row ? row.minutes / DAYMIN : 1; $("lbDate").value = row ? row.date : todayIso(); $("lbDate").min = per.from; $("lbDate").max = per.to;
  $("lbMemo").value = row ? row.memo : ""; $("lbDel").hidden = !row; show($("lvBonusSheet"));
}
$("lbForm").onsubmit = e => { e.preventDefault(); busy($("lbForm").querySelector(".primary"), async () => {
  const dd = Number($("lbDays").value), date = $("lbDate").value;
  if (!dd || dd <= 0) return $("lbErr").textContent = "일수를 입력해주세요."; if (!date) return $("lbErr").textContent = "받은 날짜를 골라주세요.";
  if (!$("lbMemo").value.trim()) return $("lbErr").textContent = "사유를 적어주세요.";
  const row = { trainer_id: lbT.id, kind: "bonus", date, end_date: date, minutes: Math.round(dd * DAYMIN), memo: $("lbMemo").value.trim() };
  const { error } = lbRow ? await sb.from("leave_logs").update(row).eq("id", lbRow.id) : await sb.from("leave_logs").insert({ ...row, created_by: me.id });
  if (error) return $("lbErr").textContent = friendly(error);
  close(); toast("포상 연차를 기록했어요"); if (lvData) lvData.stale = true; render();
}); };
$("lbDel").onclick = () => confirmBtn($("lbDel"), "정말 삭제", () => busy($("lbDel"), async () => {
  const { error } = await sb.from("leave_logs").delete().eq("id", lbRow.id);
  if (error) return toast(friendly(error), true);
  close(); toast("삭제했어요"); if (lvData) lvData.stale = true; render();
}));
/* 연차 설정: 계약 기록 추가·삭제 */
let lsT = null;
const ymText = d => `${d.slice(0, 4)}년 ${Number(d.slice(5, 7))}월`;
function lsDraw() {
  const cs = (lvData ? lvData.settings : []).filter(c => c.trainer_id === lsT.id).sort((a, b) => a.start_month.localeCompare(b.start_month));
  const ps = lvPeriods(cs), curC = ps.list[ps.cur] ? ps.list[ps.cur].cid : null;
  $("lsList").innerHTML = cs.length ? cs.map(c => `<div class="lsRow"><b>${ymText(c.start_month)}</b><span>${c.base_days}일${c.id === curC ? " · 지금 계약" : ""}</span><button type="button" class="linkbtn" data-del="${c.id}">삭제</button></div>`).join("") : `<div class="hint">아직 계약 기록이 없어요.</div>`;
  $("lsList").querySelectorAll("[data-del]").forEach(b => b.onclick = () => confirmBtn(b, "정말 삭제", () => busy(b, async () => {
    const { error } = await sb.from("leave_contracts").delete().eq("id", Number(b.dataset.del));
    if (error) return $("lsErr").textContent = friendly(error);
    lvData = null; await lvLoad(); lsDraw(); render(); toast("계약 기록을 지웠어요");
  })));
  // 추가 미리보기
  const sm = `${$("lsY").value}-${pad(Number($("lsM").value))}-01`, pv = $("lsPrev");
  if (cs.some(c => c.start_month === sm)) { pv.className = "roundinfo bad"; pv.textContent = "이미 있는 계약 월이에요."; return; }
  const before = lvPeriods(cs).list.find(p => p.from < sm && p.to >= sm);
  pv.className = "roundinfo";
  pv.textContent = before ? `${before.from.replace(/-/g, ".")} 기간이 ${minusDay(sm).replace(/-/g, ".")}에 끝나고, ${sm.replace(/-/g, ".")}부터 새로 ${Number($("lsBase").value) || 0}일이 생겨요.` : `${sm.replace(/-/g, ".")}부터 1년씩 ${Number($("lsBase").value) || 0}일이 생겨요.`;
}
async function openLvSet(t) {
  lsT = t; $("lsErr").textContent = ""; $("lsSub").textContent = `${t.name} 트레이너`;
  const n = new Date(); $("lsY").value = n.getFullYear(); $("lsM").value = n.getMonth() + 1; $("lsBase").value = 12;
  if (!lvData) await lvLoad(); lsDraw(); show($("lvSetSheet"));
}
["lsY", "lsM", "lsBase"].forEach(id => $(id).addEventListener("input", lsDraw));
$("lsAddBtn").onclick = () => busy($("lsAddBtn"), async () => {
  $("lsErr").textContent = "";
  const sm = `${$("lsY").value}-${pad(Number($("lsM").value))}-01`, base = Number($("lsBase").value);
  if (isNaN(base) || base < 0) return $("lsErr").textContent = "기본 연차를 0 이상으로 입력해주세요.";
  if (lvData && lvData.settings.some(c => c.trainer_id === lsT.id && c.start_month === sm)) return $("lsErr").textContent = "이미 있는 계약 월이에요.";
  const { error } = await sb.from("leave_contracts").insert({ trainer_id: lsT.id, start_month: sm, base_days: Math.round(base) });
  if (error) return $("lsErr").textContent = friendly(error);
  lvData = null; await lvLoad(); lsDraw(); render(); toast(`${ymText(sm)} 계약을 추가했어요`);
});
/* 톱니바퀴 설정 메뉴 */
function setGear(open) { $("gearMenu").hidden = !open; $("gearBtn").setAttribute("aria-expanded", open); }
$("gearBtn").onclick = e => { e.stopPropagation(); setGear($("gearMenu").hidden); };
$("gearMenu").addEventListener("click", e => { if (e.target.closest("button")) setGear(false); });
document.addEventListener("click", e => { if (!$("gearMenu").hidden && !e.target.closest(".gearwrap")) setGear(false); });
document.addEventListener("keydown", e => { if (e.key === "Escape") setGear(false); });
/* ---------- 데이터 내보내기 (관리자) ---------- */
let expScope = "cur"; // "all" 또는 지점 번호
function expRange(r) {
  const t = new Date(); let a, b;
  if (r === "this") { a = new Date(t.getFullYear(), t.getMonth(), 1); b = new Date(t.getFullYear(), t.getMonth() + 1, 0); }
  if (r === "last") { a = new Date(t.getFullYear(), t.getMonth() - 1, 1); b = new Date(t.getFullYear(), t.getMonth(), 0); }
  if (r === "year") { a = new Date(t.getFullYear(), 0, 1); b = new Date(t.getFullYear(), 11, 31); }
  $("expFrom").value = iso(a); $("expTo").value = iso(b);
}
document.querySelectorAll("#expPresets button").forEach(b => b.onclick = () => expRange(b.dataset.r));
$("expBranch").onchange = e => { expScope = e.target.value === "all" ? "all" : Number(e.target.value); };
$("expBtn").onclick = () => {
  const list = managedBranches(); if (!list.length) return;
  expRange("this"); expScope = list.some(b => b.id === curBranch) ? curBranch : list[0].id;
  $("expBranch").innerHTML = (isSuper() ? `<option value="all">전 지점</option>` : "") + list.map(b => `<option value="${b.id}">${esc(b.name)}${b.id === curBranch ? " (지금 지점)" : ""}</option>`).join("");
  $("expBranch").value = String(expScope);
  $("expPay").checked = false; // 급여·연차는 매번 꺼진 채로 시작
  $("expErr").textContent = ""; show($("expSheet"));
};
/* ---------- 엑셀 꾸미기 (xlsx-js-style) ---------- */
const XC = { blue: "1F5FD6", navy: "13213A", mu: "5D6B84", line: "DCE3EC", stripe: "F6F8FC", sub: "E8F0FF", tot: "D6E2F7", ok: "067647", red: "C4320A", or: "B54708", orBg: "FEF3DC", pur: "6A43D6" };
const XF = (o = {}) => ({ name: "맑은 고딕", sz: 10, color: { rgb: XC.navy }, ...o });
const XB = c => ({ top: { style: "thin", color: { rgb: c || XC.line } }, bottom: { style: "thin", color: { rgb: c || XC.line } }, left: { style: "thin", color: { rgb: c || XC.line } }, right: { style: "thin", color: { rgb: c || XC.line } } });
const X_MONEY = /금액|합계|기본급|단가|수당|인센티브|공제|실수령|카드|계좌이체|현금|부가세|가격/;
const X_DAYS = /^(기본|포상|총|연차 사용|시간차 사용|남음\(일\)|사용\(일\))$/;
function xStyle(ws0, o) {
  const raw = XLSX.utils.sheet_to_json(ws0, { header: 1, raw: true, defval: null, blankrows: true });
  const merges0 = ws0["!merges"] || [], OFF = 3;
  const ncol = Math.max(1, ...raw.map(r => r.length), (o.widths || []).length);
  const aoa = [[`솔리드 피지컬 트레이닝 · ${o.name}`], [o.sub], [], ...raw];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const enc = (r, c) => XLSX.utils.encode_cell({ r, c });
  const cell = (r, c) => { const k = enc(r, c); return ws[k] || (ws[k] = { t: "s", v: "" }); };
  const setS = (r, c, st) => { const x = cell(r, c); x.s = { ...(x.s || {}), ...st }; };
  const val = (r, c) => (aoa[r] || [])[c];
  // 기본 글꼴
  for (let r = 0; r < aoa.length; r++) for (let c = 0; c < (aoa[r] || []).length; c++) if (val(r, c) != null) setS(r, c, { font: XF(), alignment: { vertical: "center" } });
  // 제목
  setS(0, 0, { font: XF({ sz: 15, bold: true }) }); setS(1, 0, { font: XF({ sz: 10, color: { rgb: XC.mu } }) });
  const merges = [{ s: { r: 0, c: 0 }, e: { r: 0, c: Math.max(0, ncol - 1) } }, { s: { r: 1, c: 0 }, e: { r: 1, c: Math.max(0, ncol - 1) } }, ...merges0.map(m => ({ s: { r: m.s.r + OFF, c: m.s.c }, e: { r: m.e.r + OFF, c: m.e.c } }))];
  const rows = [{ hpt: 28 }, { hpt: 18 }, { hpt: 8 }];
  const H = (o.headers || []).map(r => r + OFF), S = (o.sections || []).map(r => r + OFF), N = (o.notes || []).map(r => r + OFF);
  const wide = r => merges.push({ s: { r, c: 0 }, e: { r, c: Math.max(0, ncol - 1) } });
  N.forEach(r => { setS(r, 0, { font: XF({ italic: true, color: { rgb: XC.mu } }) }); wide(r); });
  S.forEach(r => { setS(r, 0, { font: XF({ sz: 12, bold: true }) }); rows[r] = { hpt: 22 }; wide(r); });
  let filterRef = null;
  // 표: 머리줄부터 빈 줄 또는 다음 머리줄 전까지
  H.forEach((h, hi) => {
    const cols = []; for (let c = 0; c < ncol; c++) if (val(h, c) != null && val(h, c) !== "") cols.push(c);
    if (!cols.length) return;
    rows[h] = { hpt: 24 };
    cols.forEach(c => setS(h, c, { fill: { fgColor: { rgb: XC.blue } }, font: XF({ bold: true, color: { rgb: "FFFFFF" } }), alignment: { horizontal: "center", vertical: "center", wrapText: true }, border: XB(XC.blue) }));
    // 묶음 시트(지점별): 트레이너 이름·요약 줄
    if (o.blocks) cols.forEach(c => { if (val(h - 2, c) != null) setS(h - 2, c, { font: XF({ sz: 12, bold: true }), fill: { fgColor: { rgb: XC.sub } } }); if (val(h - 1, c) != null) setS(h - 1, c, { font: XF({ color: { rgb: XC.mu } }) }); });
    const fmt = {}; cols.forEach(c => { const t = String(val(h, c)); fmt[c] = X_DAYS.test(t) ? "days" : X_MONEY.test(t) ? "money" : "num"; });
    const end = Math.min(aoa.length, H[hi + 1] != null ? H[hi + 1] : aoa.length);
    const span = o.blocks ? null : [cols[0], cols[cols.length - 1]];
    let r = h + 1, k = 0, last = h;
    for (; r < end; r++) {
      const row = aoa[r] || [], filled = row.map((v, c) => v != null && v !== "" ? c : -1).filter(c => c >= 0);
      if (!filled.length || S.includes(r) || N.includes(r)) continue;
      last = r;
      const first = row[filled[0]];
      const isTotal = typeof first === "string" && /합계/.test(first) && !o.blocks;
      const isSub = !isTotal && filled.length === 1 && typeof first === "string" && first.includes("·") && !o.blocks;
      const grand = isTotal && /^(합계|.*전체 합계)$/.test(first);
      const hasIn = b => { for (let c = b; c < b + 6; c++) if (val(r, c) != null && val(r, c) !== "") return true; return false; };
      const cc = o.blocks ? cols.filter(c => hasIn(c - (c % 7))) : (() => { const a = []; for (let c = span[0]; c <= span[1]; c++) a.push(c); return a; })();
      cc.forEach(c => {
        const v = val(r, c), st = { border: XB() };
        if (isSub) Object.assign(st, { fill: { fgColor: { rgb: XC.sub } }, font: XF({ bold: true }) });
        else if (grand) Object.assign(st, { fill: { fgColor: { rgb: XC.navy } }, font: XF({ bold: true, color: { rgb: "FFFFFF" } }) });
        else if (isTotal) Object.assign(st, { fill: { fgColor: { rgb: XC.tot } }, font: XF({ bold: true }) });
        else if (k % 2) st.fill = { fgColor: { rgb: XC.stripe } };
        if (typeof v === "number") {
          const f = fmt[c] || "num";
          st.numFmt = f === "money" ? '#,##0"원"' : f === "days" ? (Number.isInteger(v) ? '0"일"' : '0.0#"일"') : "#,##0";
          st.alignment = { horizontal: "right", vertical: "center" };
        } else if (typeof v === "string" && !isSub && !isTotal) {
          const fc = /^(출석|이전 결제분)/.test(v) ? XC.ok : /^당일취소/.test(v) ? XC.red : /^(사전취소|급여 설정 없음|계약 없음|보관|퇴사)/.test(v) ? XC.mu : /^(초과|재등록이 필요)/.test(v) ? XC.red : /^(신규|연차)$/.test(v) ? XC.blue : /^(재등록|시간차|포상)$/.test(v) ? XC.pur : null;
          if (/^미체크/.test(v)) Object.assign(st, { fill: { fgColor: { rgb: XC.orBg } }, font: XF({ bold: true, color: { rgb: XC.or } }) });
          else if (fc) st.font = XF({ bold: fc !== XC.mu, color: { rgb: fc } });
        }
        setS(r, c, st);
      });
      if (isSub) merges.push({ s: { r, c: span[0] }, e: { r, c: span[1] } });
      if (isTotal) { let e = filled[0]; while (e + 1 <= span[1] && (val(r, e + 1) == null || val(r, e + 1) === "")) e++; if (e > filled[0] && e < span[1]) merges.push({ s: { r, c: filled[0] }, e: { r, c: e } }); }
      if (!isSub && !isTotal) k++;
    }
    if (o.filter && hi === 0 && span) filterRef = `${enc(h, span[0])}:${enc(last, span[1])}`;
  });
  // 요약: 항목-값 줄
  if (o.kv) {
    let money = false;
    for (let r = OFF; r < aoa.length; r++) {
      const row = aoa[r] || [], f = row.filter(v => v != null && v !== "");
      if (H.includes(r) || H.some(h => r > h)) break;
      if (f.length === 1 && typeof row[0] === "string") { if (r === OFF && o.skipFirst) { setS(r, 0, { font: XF({ sz: 12, bold: true }) }); continue; } money = /결제/.test(row[0]); setS(r, 0, { font: XF({ sz: 12, bold: true, color: { rgb: XC.blue } }), border: { bottom: { style: "medium", color: { rgb: XC.blue } } } }); setS(r, 1, { border: { bottom: { style: "medium", color: { rgb: XC.blue } } } }); rows[r] = { hpt: 22 }; continue; }
      if (f.length === 2) {
        const tot = /^합계$/.test(row[0]);
        setS(r, 0, { font: XF({ color: { rgb: tot ? XC.navy : XC.mu }, bold: tot }), border: XB(), fill: tot ? { fgColor: { rgb: XC.tot } } : undefined });
        setS(r, 1, { font: XF({ bold: true }), border: XB(), alignment: { horizontal: "right" }, numFmt: typeof row[1] === "number" ? (money ? '#,##0"원"' : '#,##0') : undefined, fill: tot ? { fgColor: { rgb: XC.tot } } : undefined });
      }
    }
  }
  ws["!merges"] = merges; ws["!rows"] = rows;
  ws["!cols"] = o.widths ? o.widths.map(w => ({ wch: w })) : ws0["!cols"];
  if (filterRef) ws["!autofilter"] = { ref: filterRef };
  return { ws, meta: { freeze: o.freeze && H.length ? H[0] + 1 : 0, tab: o.tab || null } };
}
// 파일로 저장: 머리줄 고정·시트 탭 색은 xlsx 안의 글을 직접 고쳐서 넣음
function xWrite(wb, meta, filename) {
  const out = XLSX.write(wb, { type: "array", bookType: "xlsx", compression: true });
  let data = out;
  try {
    const CFB = XLSX.CFB, z = CFB.read(new Uint8Array(out), { type: "array" });
    meta.forEach((m, i) => {
      if (!m.freeze && !m.tab) return;
      const f = CFB.find(z, `/xl/worksheets/sheet${i + 1}.xml`); if (!f) return;
      let x = new TextDecoder().decode(f.content);
      if (m.freeze) x = x.replace(/<sheetView workbookViewId="0"[^>]*\/>/, `<sheetView workbookViewId="0"><pane ySplit="${m.freeze}" topLeftCell="A${m.freeze + 1}" activePane="bottomLeft" state="frozen"/></sheetView>`);
      if (m.tab) x = x.replace(/<dimension/, `<sheetPr><tabColor rgb="FF${m.tab}"/></sheetPr><dimension`);
      f.content = new TextEncoder().encode(x); f.size = f.content.length;
    });
    data = CFB.write(z, { fileType: "zip", type: "array", compression: true });
  } catch (e) { data = out; }
  const url = URL.createObjectURL(new Blob([data], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const a = document.createElement("a"); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
let xlsxReady = null;
function loadXlsx() {
  if (window.XLSX) return Promise.resolve();
  return xlsxReady ||= new Promise((ok, no) => {
    const sc = document.createElement("script"); sc.src = "https://cdn.jsdelivr.net/npm/xlsx-js-style@1.2.0/dist/xlsx.bundle.js";
    sc.onload = ok; sc.onerror = () => { xlsxReady = null; no(new Error("엑셀 도구를 불러오지 못했어요. 인터넷 연결을 확인해주세요.")); };
    document.head.appendChild(sc);
  });
}
$("expForm").onsubmit = e => { e.preventDefault(); busy($("expGo"), async () => {
  const from = $("expFrom").value, to = $("expTo").value;
  if (!from || !to) return $("expErr").textContent = "기간을 선택해주세요.";
  if (from > to) return $("expErr").textContent = "시작일이 종료일보다 늦어요.";
  $("expErr").textContent = ""; $("expGo").textContent = "만드는 중…";
  try {
    await loadXlsx();
    if (expScope === "all" && !isSuper()) throw new Error("전 지점 내보내기는 대표·앱 관리자만 할 수 있어요");
    if (expScope !== "all" && !isManagerOf(expScope)) throw new Error("관리하는 지점만 내보낼 수 있어요");
    const one = expScope !== "all";
    const scope = q => one ? q.eq("branch_id", expScope) : q;
    const [ls, ps, cks] = await Promise.all([
      fetchAll("lessons", "id,type,trainer_id,branch_id,date,start_time,team,grade,lesson_athletes(athlete_id,status,deduct,memo,charge_to)",
        q => scope(q.gte("date", from).lte("date", to)).order("date").order("start_time")),
      fetchAll("payments", "*", q => scope(q.gte("date", from).lte("date", to)).order("date")),
      fetchAll("checkins", "*", q => scope(q.gte("work_date", from).lte("work_date", to)).order("work_date")),
    ]);
    // 트레이너 순서: 대표 → 은평본점·성북점·태릉점(지점 관리자 → 정직원 → 강사, 가나다) → 지점 미지정 → 퇴사
    const brIdx = id => { const i = branches.findIndex(b => b.id === id); return i < 0 ? 999 : i; };
    const tKey = tid => {
      const t = trainers.find(x => x.id === tid);
      if (!t) return [9, 0, 0, ""];
      if (!t.active) return [8, 0, 0, t.name];
      if (t.position === "ceo") return [0, 0, 0, t.name];
      const hb = homeBranch(t);
      if (!hb) return [7, 0, 0, t.name];
      return [1, brIdx(hb), isMgr(t, hb) ? 0 : t.position === "staff" ? 1 : 2, t.name];
    };
    const tCmp = (a, b) => { const x = tKey(a), y = tKey(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return x[3].localeCompare(y[3], "ko"); };
    const lsSorted = ls.slice().sort((a, b) => tCmp(a.trainer_id, b.trainer_id) || (a.trainer_id || 0) - (b.trainer_id || 0) || a.date.localeCompare(b.date) || String(a.start_time).localeCompare(String(b.start_time)));
    const LH = ["트레이너", "날짜", "요일", "지점", "시작", "종료", "종류", "선수/학교", "상태", "차감", "메모"];
    const lessonAoa = [LH];
    let cP = 0, cPv = 0, cS = 0, cSd = 0, cPr = 0, cU = 0;
    let curT, sub = null;
    const flush = () => { if (!sub) return; lessonAoa.push([`${sub.name} 트레이너 · 수업 ${sub.n}개 · 출석 ${sub.p} · 당일취소 ${sub.s} · 사전취소 ${sub.pr}${sub.u ? ` · 미체크 ${sub.u}` : ""}`]); lessonAoa.push([]); };
    lsSorted.forEach(r => {
      const l = mapLesson(r, r.lesson_athletes);
      if (sub === null || l.trainer !== curT) { flush(); curT = l.trainer; sub = { name: TN(l.trainer).replace(/ 트레이너$/, ""), n: 0, p: 0, s: 0, pr: 0, u: 0 }; }
      sub.n++;
      const base = [TN(l.trainer), l.date, dow(l.date), BN(l.branch), l.start, endOf(l), LABEL[l.type]];
      if (l.type === "team") { lessonAoa.push([...base, `${l.team} ${l.grade}`, "", "", ""]); return; }
      l.ids.forEach(id => {
        const x = l.att[id];
        if (!x) { cU++; sub.u++; } else if (x.s === "present" || x.s === "prev") { x.s === "present" ? cP++ : cPv++; sub.p++; } else if (x.s === "prior") { cPr++; sub.pr++; } else { cS++; sub.s++; if (x.deduct) cSd++; }
        lessonAoa.push([...base, (A(id) || {}).name || "(삭제된 선수)", x ? (x.ct ? `출석 (${AN(x.ct)} 회차)` : ST[x.s]) : "미체크", charged(x) ? "차감" : x && x.ct ? `${AN(x.ct)} 차감` : "", x ? x.memo : ""]);
      });
    });
    flush();
    const KIND = { trial: "체험수업", pass: "회차권", month: "월 정산", visit: "1회 결제", carry: "이전 회차 이어서" };
    const byMethod = {};
    const payRows = ps.map(mapPay).map(p => {
      const total = p.price + p.vat; if (p.kind !== "carry") byMethod[p.method] = (byMethod[p.method] || 0) + total;
      return { 결제일: p.date, 지점: BN(p.branch), 선수: (A(p.aid) || {}).name || "(삭제된 선수)", 항목: KIND[p.kind], 횟수: p.kind === "carry" ? `${p.count}회 중 ${p.used}회 사용` : p.kind === "pass" || p.kind === "month" ? p.count : "", "정산 월": p.month || "", "금액(부가세 별도)": p.price, 부가세: p.vat, "받은 금액": total, 결제수단: p.method, 메모: p.memo };
    });
    const pool = one ? athletes.filter(a => inBranch(athleteBr, a.id, expScope)) : athletes;
    const athRows = pool.slice().sort((x, y) => x.name.localeCompare(y.name, "ko")).map(a => ({
      이름: a.name, 소속: a.team, 나이: a.by ? ageOf(a.by) : "", 출생연도: a.by || "", 지점: [...(athleteBr[a.id] || [])].map(BN).join(", "), 결제방식: PLAN[a.plan], 회당단가: a.price, 현재상태: status(a).chip[1] }));
    // ---- 급여 · 등록 내역 · 연차 (체크했을 때만) ----
    const withPay = $("expPay").checked;
    const months = []; { const [y0, m0] = from.split("-").map(Number), [y1, m1] = to.split("-").map(Number); for (let d = new Date(y0, m0 - 1, 1); d <= new Date(y1, m1 - 1, 1); d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) months.push(iso(d)); }
    const scopeT = trainers.filter(t => t.position === "ceo" ? !one : one ? homeBranch(t) === expScope : true).filter(t => t.active).sort((a, b) => tCmp(a.id, b.id));
    const scopeIds = new Set(scopeT.map(t => t.id));
    let payL = [], paySt = [], payRg = [], lvSt = [], lvLg = [];
    if (withPay) {
      const pf = months[0], [ly, lm] = months[months.length - 1].split("-").map(Number), pt = monthEnd(new Date(ly, lm - 1, 1));
      const [a1, a2, a3, a4, a5] = await Promise.all([
        sb.rpc("pay_lessons", { p_from: pf, p_to: pt, p_trainer: null }),
        sb.from("pay_settings").select("*").order("from_month"),
        sb.from("pay_regs").select("*").gte("date", pf).lte("date", pt).order("date"),
        sb.from("leave_contracts").select("*").order("start_month"),
        fetchAll("leave_logs", "*", q => q.order("date")),
      ]);
      const er = a1.error || a2.error || a3.error || a4.error; if (er) throw er;
      payL = (a1.data || []).filter(r => scopeIds.has(r.trainer_id)); paySt = a2.data || []; payRg = (a3.data || []).filter(r => scopeIds.has(r.trainer_id));
      lvSt = a4.data || []; lvLg = (a5 || []).filter(r => scopeIds.has(r.trainer_id));
    }
    const regsIn = payRg.filter(r => r.date >= from && r.date <= to);
    // 요약: 두 달 이상이면 월별 표
    const monthAoa = [];
    if (months.length > 1) {
      const H = ["월", "수업 수", "출석", "당일취소", "사전취소", "미체크", "카드", "계좌이체", "현금", "결제 합계", ...(withPay ? ["신규", "재등록"] : [])];
      const tot = H.slice(1).map(() => 0);
      monthAoa.push([], ["월별"], H);
      months.forEach(m0 => {
        const k = m0.slice(0, 7), mls = ls.filter(r => r.date.slice(0, 7) === k);
        let p = 0, sd = 0, pr = 0, u = 0;
        mls.forEach(r => { if (r.type === "team") return; (r.lesson_athletes || []).forEach(x => { if (!x.status) u++; else if (x.status === "present" || x.status === "prev") p++; else if (x.status === "prior") pr++; else sd++; }); });
        const mp = ps.map(mapPay).filter(x => x.date.slice(0, 7) === k && x.kind !== "carry"), by = mth => mp.filter(x => x.method === mth).reduce((a, x) => a + x.price + x.vat, 0);
        const card = by("카드"), bank = by("계좌이체"), cash = by("현금");
        const mr = regsIn.filter(r => r.date.slice(0, 7) === k);
        const row = [mls.length, p, sd, pr, u, card, bank, cash, card + bank + cash, ...(withPay ? [mr.filter(r => r.kind === "new").length, mr.filter(r => r.kind === "re").length] : [])];
        row.forEach((v, i) => tot[i] += v); monthAoa.push([`${k.slice(0, 4)}년 ${Number(k.slice(5))}월`, ...row]);
      });
      monthAoa.push(["합계", ...tot]);
    }
    const sum = [
      ["기간", `${from} ~ ${to}`], ["지점", one ? BN(expScope) : "전 지점"], ["만든 날", todayIso()], [],
      ["결제 합계 (받은 금액)"], ...["카드", "계좌이체", "현금"].map(m => [m, byMethod[m] || 0]), ["합계", Object.values(byMethod).reduce((a, b) => a + b, 0)], [],
      ["출석 현황 (개인·그룹)"], ["출석", cP], ["출석 (이전 결제분)", cPv], ["당일취소", cS], ["  그중 차감", cSd], ["사전취소", cPr], ["미체크", cU], ["수업 수", ls.length],
      ...monthAoa,
    ];
    const wb = XLSX.utils.book_new();
    const META = [], subTitle = `${from} ~ ${to} · ${one ? BN(expScope) : "전 지점"} · ${todayIso()} 만듦`;
    const add = (name, ws, widths, o = {}) => { const r = xStyle(ws, { name, sub: subTitle, widths, ...o }); META.push(r.meta); XLSX.utils.book_append_sheet(wb, r.ws, name); };
    add("요약", XLSX.utils.aoa_to_sheet(sum), [24, 16, 9, 9, 9, 9, 13, 13, 13, 14, 7, 8], { kv: true, tab: "1F5FD6", headers: (() => { const i = sum.findIndex(r => r && r[0] === "월" && r[1] === "수업 수"); return i >= 0 ? [i] : []; })() });
    add("수업·출석", XLSX.utils.aoa_to_sheet(lessonAoa.length > 1 ? lessonAoa : [["안내"], ["이 기간 수업이 없어요"]]), [14, 11, 5, 10, 7, 7, 6, 18, 14, 6, 24], { headers: [0], freeze: true, filter: true, tab: "1F5FD6" });
    // 지점별 시트: 트레이너마다 칸 묶음을 옆으로 나란히
    const SW = 6, BH = ["날짜", "시작", "종류", "선수/학교", "상태", "메모"];
    const byT = new Map();
    lsSorted.forEach(r => { const k = r.trainer_id || 0; if (!byT.has(k)) byT.set(k, []); byT.get(k).push(mapLesson(r, r.lesson_athletes)); });
    const sheets = new Map(); // 시트 이름 → [{t, tid, visitor}]
    const put = (name, e) => { if (!sheets.has(name)) sheets.set(name, []); sheets.get(name).push(e); };
    const actBr = branches.filter(b => b.active && (!one || b.id === expScope));
    sheets.set("대표", []); actBr.forEach(b => sheets.set(b.name, []));
    const tids = new Set([...byT.keys()]);
    trainers.filter(t => t.active && (t.position === "ceo" || !one || homeBranch(t) === expScope)).forEach(t => tids.add(t.id));
    [...tids].sort((a, b) => tCmp(a, b) || a - b).forEach(tid => {
      const t = trainers.find(x => x.id === tid);
      if (t && t.position === "ceo") return put("대표", { t, tid });
      const hb = t ? homeBranch(t) : null;
      if (one) return put(BN(expScope), { t, tid, visitor: hb !== expScope });
      put(hb && sheets.has(BN(hb)) ? BN(hb) : "지점 미지정", { t, tid });
    });
    const blockSheet = list => {
      list = list.slice().sort((a, b) => (!!a.visitor - !!b.visitor) || (!!(a.t && !a.t.active) - !!(b.t && !b.t.active)));
      const aoa = [], merges = [], cols = [];
      const set = (r, c, v) => { (aoa[r] ||= [])[c] = v; };
      list.forEach((e, i) => {
        const c0 = i * (SW + 1), t = e.t, hb = t ? homeBranch(t) : null;
        const ls2 = byT.get(e.tid) || [];
        let n = 0, p = 0, sm = 0, pr = 0, u = 0, row = 3;
        ls2.forEach(l => {
          n++;
          const kind = LABEL[l.type] + ((t && t.position === "ceo") || l.branch !== hb ? ` · ${BN(l.branch)}` : "");
          const base = [l.date, l.start, kind];
          const push = vals => { [...base, ...vals].forEach((v, k) => set(row, c0 + k, v)); row++; };
          if (l.type === "team") return push([`${l.team} ${l.grade}`, "", ""]);
          l.ids.forEach(id => {
            const x = l.att[id];
            if (!x) u++; else if (x.s === "present" || x.s === "prev") p++; else if (x.s === "prior") pr++; else sm++;
            const st = !x ? "미체크" : x.ct ? `출석(${AN(x.ct)} 회차)` : x.s === "same" ? `당일취소(${charged(x) ? "차감" : "미차감"})` : ST[x.s];
            push([(A(id) || {}).name || "(삭제된 선수)", st, x ? x.memo : ""]);
          });
        });
        const tags = t ? [POS[t.position], hb && isMgr(t, hb) ? "지점 관리자" : "", e.visitor && hb ? `${BN(hb)} 소속` : "", t.active ? "" : "퇴사"].filter(Boolean).join(" · ") : "";
        set(0, c0, `${t ? t.name + " 트레이너" : "트레이너 미지정"}${tags ? ` (${tags})` : ""}`);
        set(1, c0, n ? `수업 ${n}개 · 출석 ${p} · 당일취소 ${sm} · 사전취소 ${pr}${u ? ` · 미체크 ${u}` : ""}` : "이 기간 수업 없음");
        BH.forEach((h, k) => set(2, c0 + k, h));
        merges.push({ s: { r: 0, c: c0 }, e: { r: 0, c: c0 + SW - 1 } }, { s: { r: 1, c: c0 }, e: { r: 1, c: c0 + SW - 1 } });
        cols.push(11, 7, 12, 16, 14, 20, 3);
      });
      for (let r = 0; r < aoa.length; r++) aoa[r] ||= [];
      const ws = XLSX.utils.aoa_to_sheet(aoa.length ? aoa : [["이 기간 수업이 없어요"]]);
      ws["!merges"] = merges; ws["!cols"] = cols.map(w => ({ wch: w }));
      return ws;
    };
    sheets.forEach((list, name) => { if (list.length) add(name, blockSheet(list), null, { headers: [2], blocks: true, freeze: true, tab: "0E9384" }); });
    add("결제", XLSX.utils.json_to_sheet(payRows.length ? payRows : [{ 안내: "이 기간 결제가 없어요" }]), [11, 10, 10, 10, 12, 9, 14, 12, 13, 9, 24], { headers: [0], freeze: true, filter: true, tab: "067647" });
    if (withPay) {
      const POSN = t => t.position === "ceo" ? "대표" : t.position === "instructor" ? "강사" : (homeBranch(t) && isMgr(t, homeBranch(t))) ? "지점 관리자" : "정직원";
      const TB = t => t.position === "ceo" ? "전 지점" : BN(homeBranch(t)) || "";
      // 등록 내역
      const RG = [["날짜", "지점", "트레이너", "구분", "선수", "결제 금액", "인센티브율", "인센티브", "메모"]];
      scopeT.forEach(t => {
        const mine = regsIn.filter(r => r.trainer_id === t.id); if (!mine.length) return;
        let inc = 0;
        mine.forEach(r => { const st = salSettingFor(paySt, t.id, r.date.slice(0, 8) + "01"), pct = st ? Number(r.kind === "new" ? st.new_pct : st.re_pct) : 0, v = Math.round(r.amount * pct / 100); inc += v;
          RG.push([r.date, TB(t), t.name, r.kind === "new" ? "신규" : "재등록", r.athlete || "", r.amount, st ? `${pct}%` : "설정 없음", v, r.memo || ""]); });
        RG.push([`${t.name} · 신규 ${mine.filter(r => r.kind === "new").length}건 · 재등록 ${mine.filter(r => r.kind === "re").length}건 · 인센티브 ${inc.toLocaleString("ko-KR")}원`], []);
      });
      add("등록 내역", XLSX.utils.aoa_to_sheet(RG.length > 1 ? RG : [["안내"], ["이 기간 등록 내역이 없어요"]]), [11, 9, 9, 7, 12, 13, 10, 12, 20], { headers: [0], freeze: true, filter: true, tab: "6A43D6" });
      // 급여: 한 사람 × 한 달
      const SH = ["월", "지점", "트레이너", "직급", "기본급", "개인·그룹 인원 (강사: 수업 수)", "인원 단가 (강사: 수업 단가)", "인원 수당 (강사: 수업 수당)", "단체 수업", "단체 단가", "단체 수당", "신규 인센티브", "재등록 인센티브", "세전 합계", "공제", "실수령", "미체크"];
      const SA = [["급여는 달 단위로 계산해요. 기간이 달 중간에서 끝나도 그 달 전체 기준이에요. 미체크 수업은 급여에서 빠져요."], [], SH];
      months.forEach(m0 => {
        const k = m0.slice(0, 7), bySum = new Map(); let any = false;
        scopeT.forEach(t => {
          const st = salSettingFor(paySt, t.id, m0), lsn = payL.filter(r => r.trainer_id === t.id && String(r.date).slice(0, 7) === k), rg = payRg.filter(r => r.trainer_id === t.id && r.date.slice(0, 7) === k);
          if (!st && !lsn.length) return; any = true;
          const c = salCalc(t, st, lsn, rg), L = n => (c.lines.find(x => x[0] === n) || [])[2] || 0, inst = t.position === "instructor";
          const row = !st ? [`${k}`, TB(t), t.name, POSN(t), "급여 설정 없음"] : [k, TB(t), t.name, POSN(t), inst ? "" : st.base,
            inst ? c.pgN + c.teamN : c.heads, inst ? st.per_lesson : st.per_head, inst ? L("수업") : L("개인·그룹"),
            inst ? "" : c.teamN, inst ? "" : st.per_team, inst ? "" : L("단체"), L("신규 등록"), L("재등록"), c.gross, c.ded, c.net, c.unchecked];
          SA.push(row);
          if (st) { const b = TB(t), o = bySum.get(b) || [0, 0, 0]; o[0] += c.gross; o[1] += c.ded; o[2] += c.net; bySum.set(b, o); }
        });
        if (!any) return;
        let g = [0, 0, 0];
        bySum.forEach((o, b) => { SA.push([`${k} ${b} 합계`, "", "", "", "", "", "", "", "", "", "", "", "", o[0], o[1], o[2]]); g = g.map((v, i) => v + o[i]); });
        SA.push([`${k} 전체 합계`, "", "", "", "", "", "", "", "", "", "", "", "", g[0], g[1], g[2]], []);
      });
      add("급여", XLSX.utils.aoa_to_sheet(SA.length > 3 ? SA : [["안내"], ["볼 수 있는 급여 정보가 없어요"]]), [9, 9, 9, 10, 12, 14, 14, 14, 8, 10, 11, 12, 12, 13, 11, 13, 7], { headers: SA.length > 3 ? [2] : [0], notes: [0], freeze: true, filter: true, tab: "6A43D6" });
      // 연차: 위 = 남은 연차(오늘 기준), 아래 = 고른 기간 사용 내역
      const D = m => Math.round(m / DAYMIN * 100) / 100;
      const LV = [[`남은 연차 (${todayIso()} 기준)`], ["지점", "트레이너", "직급", "계약 시작", "지금 기간", "기본", "포상", "총", "연차 사용", "시간차 사용", "남음(일)", "남음(시간)"]];
      scopeT.forEach(t => {
        const cs = lvSt.filter(c => c.trainer_id === t.id);
        if (!cs.length) { LV.push([TB(t), t.name, POSN(t), "계약 없음"]); return; }
        const per = lvPeriod(cs, 0), c = lvCalc(cs, lvLg.filter(l => l.trainer_id === t.id), per);
        const uA = c.inP.filter(l => l.kind === "annual").reduce((a, l) => a + l.minutes, 0), uH = c.inP.filter(l => l.kind === "hour").reduce((a, l) => a + l.minutes, 0);
        LV.push([TB(t), t.name, POSN(t), cs[cs.length - 1].start_month.slice(0, 7), `${per.from} ~ ${per.to}`, D(c.base), D(c.bonus), D(c.total), D(uA), D(uH), D(c.left), lvHM(Math.max(0, c.left))]);
      });
      const lvH2 = LV.length + 2;
      LV.push([], [`사용 내역 (${from} ~ ${to})`], ["트레이너", "구분", "시작일", "종료일", "요일", "사용(일)", "사용(시간)", "사유 · 시간대", "입력한 사람"]);
      let anyLog = false;
      scopeT.forEach(t => {
        const mine = lvLg.filter(l => l.trainer_id === t.id && l.date >= from && l.date <= to); if (!mine.length) return; anyLog = true;
        const KN = { annual: "연차", hour: "시간차", bonus: "포상" };
        mine.forEach(l => LV.push([t.name, KN[l.kind], l.date, l.end_date, dow(l.date) + (l.end_date !== l.date ? `~${dow(l.end_date)}` : ""), D(l.minutes), l.kind === "hour" ? lvHM(l.minutes) : "", l.memo || "", l.created_by && l.created_by !== l.trainer_id ? TN(l.created_by) : ""]));
        const sm = k => D(mine.filter(l => l.kind === k).reduce((a, l) => a + l.minutes, 0));
        LV.push([`${t.name} · 연차 ${sm("annual")}일 · 시간차 ${sm("hour")}일 · 포상 ${sm("bonus")}일`], []);
      });
      if (!anyLog) LV.push(["이 기간 사용 기록이 없어요"]);
      add("연차", XLSX.utils.aoa_to_sheet(LV), [10, 10, 10, 11, 24, 9, 10, 14, 12, 11, 10, 12], { headers: [1, lvH2], sections: [0, lvH2 - 1], freeze: true, tab: "6A43D6" });
    }
    const ckRows = cks.slice().sort((a, b) => tCmp(a.trainer_id, b.trainer_id) || a.trainer_id - b.trainer_id || a.work_date.localeCompare(b.work_date)).map(c => ({ 날짜: c.work_date, 요일: dow(c.work_date), 지점: BN(c.branch_id), 트레이너: TN(c.trainer_id), 출근시간: hm(c.checked_at), 관리자수정: c.edited_by ? "예" : "" }));
    add("출근 기록", XLSX.utils.json_to_sheet(ckRows.length ? ckRows : [{ 안내: "이 기간 출근 기록이 없어요" }]), [11, 5, 10, 14, 9, 9], { headers: [0], freeze: true, filter: true, tab: "5D6B84" });
    const msAll = await fetchAll("measurements", "*", q => q.gte("measured_on", from).lte("measured_on", to).order("measured_on"));
    const poolIds = new Set(pool.map(a => a.id));
    const msRows = msAll.filter(m => poolIds.has(m.athlete_id)).map(m => { const a = A(m.athlete_id) || {}; return { 측정일: m.measured_on, 선수: a.name || "", 성별: a.gender ? GEN[a.gender] : "", "측정 당시 나이": m.age_at || "", "최대 속도(km/h)": Number(m.speed), 소속: a.team || "", 측정트레이너: TN(m.trainer_id), 메모: m.memo }; });
    add("측정 기록", XLSX.utils.json_to_sheet(msRows.length ? msRows : [{ 안내: "이 기간 측정 기록이 없어요" }]), [11, 10, 5, 12, 14, 16, 14, 20], { headers: [0], freeze: true, filter: true, tab: "B54708" });
    add("선수 목록", XLSX.utils.json_to_sheet(athRows.length ? athRows : [{ 안내: "선수가 없어요" }]), [10, 16, 6, 8, 16, 10, 10, 14], { headers: [0], freeze: true, filter: true, tab: "13213A" });
    const tag = one ? BN(expScope) : "전지점";
    xWrite(wb, META, `솔리드_${tag}_${from}_${to}.xlsx`);
    close(); toast("엑셀 파일을 받았어요. 다운로드 폴더를 확인해주세요.");
  } catch (err) { $("expErr").textContent = friendly(err); }
  finally { $("expGo").textContent = "엑셀 받기"; }
}); };

$("pwBtn").onclick = () => { $("pwNew").value = ""; $("pwNew2").value = ""; $("pwErr").textContent = ""; show($("pwSheet")); };
$("pwForm").onsubmit = e => { e.preventDefault(); busy($("pwForm").querySelector(".primary"), async () => {
  const a = $("pwNew").value, b = $("pwNew2").value;
  if (a.length < 6) return $("pwErr").textContent = "비밀번호는 6자 이상으로 정해주세요.";
  if (a !== b) return $("pwErr").textContent = "두 비밀번호가 서로 달라요.";
  const { error } = await sb.auth.updateUser({ password: a });
  if (error) return $("pwErr").textContent = /different from the old|same/i.test(error.message) ? "지금 비밀번호와 다른 비밀번호로 정해주세요." : /weak|short/i.test(error.message) ? "더 복잡한 비밀번호로 정해주세요." : error.message;
  close(); toast("비밀번호를 바꿨어요. 다음 로그인부터 새 비밀번호를 쓰세요.");
}); };

async function enter(session) {
  if (!session) { me = null; stopLive(); $("appView").hidden = true; $("authView").hidden = false; return; }
  const { data, error } = await sb.from("trainers").select("id,name,email,role,position,active,user_id").eq("user_id", session.user.id).maybeSingle();
  if (error || !data || !data.active) {
    await sb.auth.signOut();
    $("authErr").textContent = data && !data.active ? "퇴사 처리된 계정이에요. 관리자에게 문의하세요." : "트레이너로 등록되지 않은 계정이에요.";
    return;
  }
  me = mapTrainer(data);
  $("meLabel").textContent = `${me.name} 트레이너`;
  $("meSub").textContent = "트레이너";
  $("authView").hidden = true; $("appView").hidden = false;
  $("list").innerHTML = `${SKEL()}`;
  try { await loadBase(); } catch (e) { toast(friendly(e), true); }
  lastLoad = Date.now(); render(); startLive();
}
let entered; // undefined → 첫 이벤트(로그인 안 된 상태 포함)는 항상 처리
sb.auth.onAuthStateChange((evt, session) => {
  const uid = session ? session.user.id : null;
  if (uid === entered && evt !== "SIGNED_OUT") return; // 토큰 갱신 등은 무시
  entered = uid; setTimeout(() => enter(session), 0);
});

/* 월 구분줄 sticky 위치용 헤더 높이 */
{ const hd = document.querySelector("header"); const setH = () => document.documentElement.style.setProperty("--hdrH", hd.offsetHeight + "px"); const hro = new ResizeObserver(setH); hro.observe(hd); setH(); }

/* 스케줄 날짜 좌우로 밀기 (swipe) + 당겨서 새로고침 (pull to refresh) */
{
  const menuOpen = () => !$("gearMenu").hidden;
  const onSched = () => me && tab === "sched" && !salOpen && !mgrOpen && !workOpen && !tplOpen && !rankOpen && !openSheetEl && !menuOpen();
  const canPull = () => me && !openSheetEl && !mgrOpen && !menuOpen() && (tab === "sched" || tab === "roll");
  const ptr = document.createElement("div"); ptr.className = "ptr"; ptr.setAttribute("aria-hidden", "true"); ptr.innerHTML = `<span class="ptr-i"></span><span class="ptr-t"></span>`; document.body.appendChild(ptr);
  let sx = 0, sy = 0, st = 0, pulling = false, pd = 0, busyPull = false, skip = false, onStrip = false;
  const setPtr = (h, txt, spin) => { ptr.style.height = h + "px"; ptr.querySelector(".ptr-t").textContent = txt; ptr.classList.toggle("spin", !!spin); ptr.classList.toggle("on", h > 0); };
  document.addEventListener("touchstart", e => {
    if (e.touches.length !== 1) return; const tg = e.target;
    skip = !!tg.closest("input,select,textarea,.sheet,.demobar,.scroll,.lgtabs,.seg,.wdbar,.drawer,.dscrim,.fchips");
    onStrip = !!tg.closest(".wstrip");
    sx = e.touches[0].clientX; sy = e.touches[0].clientY; st = Date.now(); pulling = !skip && window.scrollY <= 0 && canPull() && !busyPull; pd = 0;
  }, { passive: true });
  document.addEventListener("touchmove", e => {
    if (!pulling) return; const dy = e.touches[0].clientY - sy, dx = e.touches[0].clientX - sx;
    if (dy <= 0 || Math.abs(dx) > dy) { pd = 0; setPtr(0, ""); return; }
    pd = Math.min(90, dy / 2); setPtr(pd, pd >= 56 ? "놓으면 새로고침" : "당겨서 새로고침");
  }, { passive: true });
  document.addEventListener("touchend", async e => {
    const t = e.changedTouches[0], dx = t.clientX - sx, dy = t.clientY - sy;
    if (pulling && pd >= 56) {
      pulling = false; busyPull = true; setPtr(48, "새로고침 중…", true);
      try { await refresh(); } finally { busyPull = false; setPtr(0, ""); }
      return;
    }
    pulling = false; if (pd) setPtr(0, "");
    if (!skip && onSched() && Math.abs(dx) > 70 && Math.abs(dy) < 50 && Date.now() - st < 600) {
      const n = (dx < 0 ? 1 : -1) * (onStrip ? 7 : 1); const l = $("list");
      shift(n); l.classList.remove("slide-l", "slide-r"); void l.offsetWidth; l.classList.add(n > 0 ? "slide-l" : "slide-r");
    }
  }, { passive: true });
}

/* 스크롤하면 + 버튼 줄어들기 */
{ let lastY = window.scrollY; addEventListener("scroll", () => { const y = window.scrollY, f = $("fab"); if (Math.abs(y - lastY) < 6) return; f.classList.toggle("mini", y > lastY && y > 80); lastY = y; }, { passive: true }); }
