// Run Board tab: the week grid IS the roster. Two steps for drivers:
//  1. "Approve roster" publishes the week to the driver app (silent: no email, no Got it) — until then drivers can't see that week at all (RLS week_published()).
//  2. "Push changes" (edits made after approval) emails + alerts the affected drivers, who tap Got it.
import { needsConfirm, sb, q, nzNow, today, addDays, dow, dayName, monOf, label, toMin, fmtT, fmt24, fmtTs, fmtTime, ago, esc, $, $$, toast, pill, first, isSort, hours } from "/shared/core.js";
import { addName, segTimes, vanChanges, vanLegs, vanTxt } from "/shared/score.js";
import { S, sheet, opt, nm, fnm, weekBar, wireWeek, loadAll, loadShifts, weekLoaded, render, fn } from "/admin/admin.js";
import { sickSheet, onLongPress } from "/admin/sick.js";
import { actBtns } from "/admin/settle.js";
import { aiCard, wireAi } from "/admin/askclaude.js";
import { briefCard, commsCard, wireBrief, wireComms, commsState, sendAllComms } from "/admin/brief.js";

// back-up used (allowance_outcomes = called_in): shown on the BU slot; loaded per week, re-checked when the board is drawn
const BU = { wk: null, at: 0, by: {} };
function loadBuUsed() { const wk = S.week; if (BU.wk === wk && Date.now() - BU.at < 60e3) return; BU.wk = wk; BU.at = Date.now();
  (async () => { try { if (S.me?.isOwner) await sb.rpc("auto_allowances"); const { data } = await sb.from("allowance_outcomes").select("day,driver,outcome").gte("day", wk).lte("day", addDays(wk, 6));
    const by = Object.fromEntries((data || []).map(o => [o.day + "|" + o.driver, o.outcome])); if (JSON.stringify(by) !== JSON.stringify(BU.by)) { BU.by = by; render(true); } } catch { } })(); }
const buUsed = (day, drv) => BU.by[day + "|" + drv] === "called_in";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const key = s => `${s.day}|${s.run}|${s.slot}`;
/** standing (always-on) tasks for a run on a day: shown on the board but never ticked on a shift */
const standingFor = (run, day) => S.addons.filter(a => a.always && a.runs.includes(run) && !(dayName(day) === "Sat" && a.no_saturday));
const snap = s => s ? { driver: s.driver || null, van: s.van || null, van_changes: vanChanges(s).map(c => ({ van: c.van, at: c.at })), start_at: s.start_at ? s.start_at.slice(0, 5) : null, end_at: s.end_at ? s.end_at.slice(0, 5) : null, addons: [...(s.addons || [])].sort(), trainee: s.trainee || null, trainee_kind: s.trainee ? (s.trainee_kind || "trainee") : null, ...(s.run === "BU" ? { bu_kind: s.bu_kind === "committed" ? "committed" : "voluntary", bu_block: s.bu_kind === "committed" ? (s.bu_block || 5) : null } : {}) } : null;
const canon = o => o ? JSON.stringify([o.driver ?? null, o.van ?? null, vanChanges(o).map(c => [c.van, c.at]), o.start_at ?? null, o.end_at ?? null, [...(o.addons || [])].sort(), o.trainee ?? null, o.trainee ? (o.trainee_kind || "trainee") : null]) : "null"; // jsonb reorders keys, so compare by field
const canonBU = o => o ? JSON.stringify([o.driver ?? null, o.bu_kind ?? "voluntary", o.bu_kind === "committed" ? (o.bu_block ?? 5) : null]) : "null";   // back-up: who, and voluntary / compulsory (the free hours follow the roster)
const same = (a, b, bu) => bu ? canonBU(a) === canonBU(b) : canon(a) === canon(b);

/** other shifts the driver already has that day whose times overlap st–en (minutes). Back-up doesn't count. */
export function clashes(driver, day, st, en, skip = []) {
  if (!driver || st == null || en == null) return [];
  return S.shifts.filter(o => o.day === day && o.driver === driver && o.run !== "BU" && !skip.includes(o.id)).map(o => ({ o, ...segTimes(o, S.runsBy) })).filter(x => x.st != null && x.en != null && x.st < en && st < x.en);
}
export const clashTxt = L => L.map(x => `${x.o.run} ${fmtT(x.st)}–${fmtT(x.en)}`).join(", ");
function weekShifts() { const end = addDays(S.week, 6); return S.shifts.filter(s => s.day >= S.week && s.day <= end); }
function sentBy() { return Object.fromEntries(S.sent.map(x => [x.shift_key, x])); }
export function weekInfo(wk = S.week) { return S.notes.find(x => x.week_start === wk) || null; }
export function isPublished(day) { return !!weekInfo(monOf(day))?.published_at; }
export function pendingChanges() { // diffs vs what drivers have, today onwards, approved weeks only
  const t = today(); const sb_ = sentBy(); const out = []; const seen = new Set();
  for (const s of S.shifts) { if (s.day < t || !isPublished(s.day)) continue; const k = key(s); seen.add(k); const prev = sb_[k]?.snapshot || null; const cur = snap(s); if (!same(prev, cur, s.run === "BU") && (cur.driver || prev?.driver)) out.push({ k, shift: s, before: prev, after: cur }); }
  for (const x of S.sent) { if (seen.has(x.shift_key)) continue; const [day, run, slot] = x.shift_key.split("|"); if (day < t || !x.snapshot?.driver || !isPublished(day)) continue; out.push({ k: x.shift_key, shift: { day, run, slot: +slot }, before: x.snapshot, after: null }); }
  return out;
}
function winTxt(a) { const st = toMin(a?.start_at), en = toMin(a?.end_at); return st != null && en != null ? `${fmtT(st)}–${fmtT(en)}` : ""; }
export function summarize(ch) {
  const d = label(ch.shift.day); const run = S.runsBy[ch.shift.run]?.label || ch.shift.run; const a = ch.after, b = ch.before;
  const addTxt = x => (x?.addons || []).length ? ` · add-ons: ${x.addons.map(addName).join(", ")}` : "";
  if (ch.shift.run === "BU") {   // back-up / on-call: say what is expected and the hours they are free
    const drvA = a?.driver, drvB = b?.driver, works = x => S.shifts.some(o => o.day === ch.shift.day && o.driver === x && o.run !== "BU");
    const kindTxt = x => x?.bu_kind === "committed" ? `compulsory, add-on block up to ${x.bu_block === 10 ? "10" : "5"} hours` : "voluntary, offered on the day";
    if (!drvA && drvB) return { text: `${d}: you are no longer ${works(drvB) ? "back-up" : "on-call"}`, affects: [drvB] };
    const f = buFree(ch.shift.day, drvA); const hrs = f.mins ? `free ${buTxt(f)}` : ""; const role = works(drvA) ? "Back-up" : "On-call";
    const line = role === "On-call" ? `${d}: On-call. Check your phone 6:30 to 7:30am and confirm you're available; any call-in is between 6:30 and 8am${hrs ? ` (${hrs})` : ""}` : `${d}: Back-up (${kindTxt(a)})${hrs ? `, ${hrs}` : ""}`;
    if (drvA && drvB && drvA !== drvB) return { text: line, affects: [drvA, drvB] };
    if (!drvB) return { text: line, affects: [drvA] };
    return { text: `${line} (changed)`, affects: [drvA] };
  }
  if (!a?.driver && b?.driver) return { text: `${d}: no longer on ${run}${b.start_at ? ` ${winTxt(b)}` : ""}`, affects: [b.driver] };
  if (a?.driver && !b?.driver) return { text: `${d}: ${run} ${winTxt(a)}${a.van ? ` (${vanTxt(a)})` : ""}${addTxt(a)}${a.trainee ? (a.trainee_kind === "second" ? ` — with ${fnm(a.trainee)} as support` : ` — training with ${fnm(a.trainee)}`) : ""}`, affects: [a.driver, ...(a.trainee ? [a.trainee] : [])] };
  if (a.driver !== b.driver) return { text: `${d}: ${run} ${winTxt(a)}${a.van ? ` (${vanTxt(a)})` : ""}${addTxt(a)} (was ${fnm(b.driver)})`, affects: [a.driver, b.driver, ...(a.trainee ? [a.trainee] : [])] };
  const bits = []; if (a.start_at !== b.start_at || a.end_at !== b.end_at) bits.push(`now ${winTxt(a)} (was ${winTxt(b)})`); if (vanTxt(a) !== vanTxt(b)) bits.push(`van ${vanTxt(a) || "none"} (was ${vanTxt(b) || "none"})`);
  const added = a.addons.filter(x => !b.addons.includes(x)), removed = b.addons.filter(x => !a.addons.includes(x));
  if (added.length) bits.push(`add-on${added.length > 1 ? "s" : ""} added: ${added.map(addName).join(", ")}`); if (removed.length) bits.push(`add-on${removed.length > 1 ? "s" : ""} removed: ${removed.map(addName).join(", ")}`);
  if (a.trainee !== b.trainee) bits.push(a.trainee ? (a.trainee_kind === "second" ? `${fnm(a.trainee)} as support` : `training with ${fnm(a.trainee)}`) : `no longer with ${fnm(b.trainee)}`);
  else if (a.trainee && (a.trainee_kind || "trainee") !== (b.trainee_kind || "trainee")) bits.push(a.trainee_kind === "second" ? `${fnm(a.trainee)} now support (not training)` : `${fnm(a.trainee)} now training`);
  return { text: `${d}: ${run} — ${bits.join(" · ")}`, affects: [a.driver, ...(a.trainee && a.trainee !== b.trainee ? [a.trainee] : []), ...(b.trainee && a.trainee !== b.trainee ? [b.trainee] : [])] };
}

/* ---------- render ---------- */
export function runBoardTab() { loadBuUsed();
  const isToday = S.rbView !== "week"; // first view is the Day view (opens on today, ‹ › step a day); the "This week" tab is the full grid with week navigation
  if (isToday) { S.rbDay ||= today(); S.week = monOf(S.rbDay); }
  const t = today(); const dv = S.rbDay; const n = nzNow(); const ws = weekShifts(); const sb_ = sentBy(); const pend = pendingChanges(); const pendKeys = new Set(pend.map(p => p.k));
  const awaiting = S.items.filter(i => i.roster_changes.status === "awaiting_approval"); const awKeys = new Set(awaiting.map(i => `${i.day}|${i.run}|${i.after?.slot || 1}`));
  const leaveOn = (drv, day) => S.leave.find(l => l.driver === drv && l.status === "approved" && day >= l.date_from && day <= l.date_to);
  const ackOf = {}; for (const a of S.acks) (ackOf[a.item_id] ??= {})[a.driver] = a;
  const sentItems = S.items.filter(i => i.roster_changes.status === "sent" && i.day >= S.week && i.day <= addDays(S.week, 6));
  const unconf = {}; for (const i of sentItems) for (const d of i.affects) { const a = ackOf[i.id]?.[d]; if (!a?.confirmed_at && !a?.dismissed_at) { const st = toMin(i.after?.start_at); const past = i.day < t || (i.day === t && st != null && n.min >= st); if (!past) (unconf[`${i.day}|${i.run}`] ??= []).push(d); } }
  const runs = S.runs.filter(r => r.active && r.code !== "BU").concat(S.runs.filter(r => r.code === "BU"));
  const sodLate = (s, day) => { if (day !== t || !s.driver || s.run === "BU") return false; const mine = ws.filter(x => x.day === day && x.driver === s.driver && x.run !== "BU"); if (mine.some(x => S.sodBy[x.id])) return false; const sts = mine.map(x => segTimes(x, S.runsBy).st).filter(v => v != null); return sts.length && n.min > Math.min(...sts) + (S.C.rules.sodGrace ?? 15); };
  const dayIdxs = DAYS.map((_, i) => i).filter(i => !isToday || addDays(S.week, i) === dv);
  const rows = runs.map(r => `<tr><td class="run"><span class="code">${esc(r.label || r.code)}</span><span class="nm">${esc(r.name)}</span></td>${dayIdxs.map(di => { const D = DAYS[di]; const day = addDays(S.week, di); const hol = S.C.holidays[day]; const w = hol ? null : r.windows?.[D]; const cell = ws.filter(s => s.run === r.code && s.day === day); const slots = Math.max(r.slots || 1, ...cell.map(s => s.slot));
    const off = !w && !cell.length; const chg = cell.some(s => pendKeys.has(key(s))) || [...pendKeys].some(k => k.startsWith(`${day}|${r.code}|`)); const aw = [...awKeys].some(k => k.startsWith(`${day}|${r.code}|`));
    return `<td class="${off ? "off" : ""}${hol ? " hol" : ""} ${chg ? "changed" : ""} ${aw ? "pending" : ""}">${Array.from({ length: slots }, (_, i) => i + 1).sort((a, b) => { if (r.code !== "BU") return 0; const sa = cell.find(x => x.slot === a), sb2 = cell.find(x => x.slot === b); return (sb2?.driver ? buFree(day, sb2.driver).mins : -1) - (sa?.driver ? buFree(day, sa.driver).mins : -1); }).map(slot => { const s = cell.find(x => x.slot === slot); const { st, en } = s ? segTimes(s, S.runsBy) : { st: w ? toMin(w[0][0]) : null, en: w ? toMin(w[0][1]) : null }; const u = unconf[`${day}|${r.code}`];
      if (S.ro && (!s || !s.driver)) return `<div class="slot ro"><span class="w">${off ? "—" : ""}</span></div>`;
      if (!s || !s.driver) return `<div class="slot" data-day="${day}" data-run="${r.code}" data-slot="${slot}">${off && !s ? `<span class="w">—</span>` : `${r.code === "BU" ? "" : `<span class="w">${st != null ? `${fmtT(st)}–${fmtT(en)}` : ""}</span>`}<span class="meta">+ add</span>`}</div>`;
      const sod = S.sodBy[s.id]; const lv = leaveOn(s.driver, day);
      return `<div class="slot filled ${lv?.type === "sick" ? "is-sick" : ""}" data-day="${day}" data-run="${r.code}" data-slot="${slot}" data-drv="${esc(s.driver)}" title="${S.ro ? "" : "Tap to edit · press and hold (or right-click) to mark sick"}"><span class="d">${esc(nm(s.driver))}${(r.code === "PCB" || r.code === "RSB") && ws.some(x => x.day === day && x.run === "CAROSE" && x.driver) ? ` <span class="ack" style="background:#2a6fd0;color:#fff" title="CAROSE (Carey's Bay / Roseneath) is on">${r.code === "PCB" ? "Port only" : "SB only"}</span>` : ""}${lv ? (lv.type === "sick" ? ` <span class="ack sick">sick${lv.paid === true ? " · paid" : lv.paid === false ? " · unpaid" : ""}</span>` : ` <span class="ack">on leave!</span>`) : ""}</span>${s.van && !isSort(r.code) ? `<span class="v">${esc(s.van)}</span>${vanChanges(s).map(c => `<span class="v" title="Vehicle change">→ ${esc(c.van)} ${fmtT(toMin(c.at))}</span>`).join("")}` : ""}${r.code === "BU" ? (() => { if (buUsed(day, s.driver)) return `<span class="w" style="color:var(--warn);font-weight:700">✓ used · no back-up fee</span>`; const f = buFree(day, s.driver); return `<span class="w" style="color:${buCol(f.mins)};font-weight:700">free ${esc(buTxt(f))}</span>`; })() : `<span class="w">${fmtT(st)}–${fmtT(en)}</span>`}${(s.addons?.length || standingFor(r.code, day).length) ? `<span class="a">${(s.addons || []).map(a => `<span>${esc(S.addons.find(x => x.id === a)?.short || addName(a))}</span>`).join("")}${standingFor(r.code, day).map(a => `<span class="std" title="${esc(a.name)} · always on this run">${esc(a.short || a.name)}</span>`).join("")}</span>` : ""}${s.trainee ? `<span class="tr">${s.trainee_kind === "second" ? "support" : "training"} ${esc(fnm(s.trainee))}</span>` : ""}${r.code === "BU" ? `<button type="button" class="btn sm ghost bu-tog" data-id="${s.id}" data-day="${day}" data-drv="${esc(s.driver)}" data-kind="${s.bu_kind === "committed" ? "committed" : "voluntary"}" title="Tap to switch between non-compulsory and compulsory">${s.bu_kind === "committed" ? `Compulsory · ${s.bu_block === 10 ? "$20" : "$10"}` : "Non-compulsory"} ⇄</button>` : ""}${u?.includes(s.driver) ? `<span class="ack">? not confirmed</span>` : ""}${day === t && sod ? `<span class="sod">SOD ${fmtTime(sod.sent_at)}</span>` : sodLate(s, day) ? `<span class="ack" style="background:#c0392b;color:#fff">SOD late</span>` : ""}</div>`; }).join("")}</td>`; }).join("")}</tr>`).join("");
  const note = S.notes.find(x => x.week_start === S.week)?.notes || "";
  const canSend = S.me.can("roster"); const canApprove = S.me.isOwner || S.me.can("roster_approve");
  const wi = weekInfo(); const pub = !!wi?.published_at; const filled = ws.filter(s => s.driver && s.run !== "BU").length;
  const status = S.ro ? `<span class="meta">View only</span>` : !pub
    ? (canApprove && filled ? (() => { const c = commsState(S.week); const both = c.notes && c.email && !c.sent; return `${c.sent ? "" : `<span class="pill ${c.notes ? "ok" : "warn"}">${c.notes ? "✓ " : ""}Driver notes ready</span><span class="pill ${c.email ? "ok" : "warn"}">${c.email ? "✓ " : ""}Email ready</span>`}<button class="btn sm" id="approve-roster">${both ? "Approve & send all" : "Approve roster → drivers' app"}</button>`; })() : `<span class="meta c-warn">${filled ? "Not approved yet — drivers can't see this week" : "Empty week — add shifts, then approve"}</span>`)
    : pend.length && canSend ? `<button class="btn crit sm" id="send-changes">Push ${pend.length} change${pend.length === 1 ? "" : "s"} to drivers</button>`
    : pend.length ? `<span class="meta">${pend.length} change${pend.length === 1 ? "" : "s"} not pushed yet</span>`
    : `<span class="meta c-ok">✓ approved ${fmtTs(wi.published_at)} · drivers have the latest</span>`;
  const tabs = `<div class="seg-btns" style="margin:2px 0 8px">${[["today", "Day"], ["week", "This week"]].map(([k, l]) => `<button data-rbv="${k}" class="${(isToday ? "today" : "week") === k ? "on" : ""}">${l}</button>`).join("")}</div>`;
  const dayBar = `<div class="wkbar"><button class="ar" data-rbd="-1" aria-label="Previous day">‹</button><b>${dv === t ? "Today · " : dv === addDays(t, 1) ? "Tomorrow · " : dv === addDays(t, -1) ? "Yesterday · " : ""}${label(dv)}</b><button class="ar" data-rbd="1" aria-label="Next day">›</button>${dv !== t ? `<button class="btn ghost sm" data-rbd="0">Today</button>` : ""}${status}${S.ro ? "" : `<button class="btn ghost sm" id="run-times">Run times</button>`}</div>`;
  if (S.ro) return `${tabs}${isToday ? dayBar : weekBar(status)}
    <div class="rb${isToday ? " today" : ""}"><table><thead><tr><th class="run">Run</th>${dayIdxs.map(i => { const D = DAYS[i]; const day = addDays(S.week, i); const hol = S.C.holidays[day]; return `<th class="${day === t ? "c-accent" : ""}">${D} <span class="meta">${label(day).slice(4)}</span>${hol ? `<div class="meta c-warn">${esc(hol.name)}</div>` : ""}</th>`; }).join("")}</tr></thead><tbody>${rows}</tbody></table></div>
    <p class="hint">View only. A week shows here once Jeremy has approved it.</p>`;
  return `${tabs}${isToday ? dayBar : weekBar(`${status}<button class="btn ghost sm" id="copy-prev">Copy last week</button><button class="btn ghost sm" id="run-times">Run times</button><a class="btn ghost sm" href="/admin/classic/" target="_blank" rel="noopener" data-popout="/admin/classic/" style="text-decoration:none;display:inline-flex" title="Open the classic Run Board in its own full-size browser window">Classic board in new window ↗</a>`)}
    ${aiCard()}
    ${!pub && filled ? `<div class="card warnc"><h2>Not in the drivers' app yet</h2><p class="meta">Drivers can't see this week until it's approved. "Approve roster" puts it in their app quietly — no email, no alert, nothing to confirm. After that, any edit you make shows up here as a change, and "Push changes" emails and alerts just the drivers affected, who tap Got it.</p></div>` : ""}
    ${awaiting.length ? approvalCard(awaiting, canApprove) : ""}
    <div class="rb${isToday ? " today" : ""}"><table><thead><tr><th class="run">Run</th>${dayIdxs.map(i => { const D = DAYS[i]; const day = addDays(S.week, i); const hol = S.C.holidays[day]; return `<th class="${day === t ? "c-accent" : ""}">${D} <span class="meta">${label(day).slice(4)}</span>${hol ? `<div class="meta c-warn">${esc(hol.name)}</div>` : ""}</th>`; }).join("")}</tr></thead><tbody>${rows}</tbody></table></div>
    <p class="hint">Tap a slot to set the driver, van, times, add-ons or a trainee. ${pub ? `Red outline = changed since drivers were last told (push it to them when you're ready). ` : ""}Amber = waiting for Jeremy's OK. "? not confirmed" = the driver hasn't tapped Got it yet.</p>
    ${isToday ? "" : commsCard(S.week)}
    ${confirmCard(sentItems, ackOf, n)}
    ${ruleCheck(ws, leaveOn)}
    <div class="card"><h2>Roster notes<span>week of ${label(S.week)}</span></h2><textarea class="in" id="wk-notes" rows="5" placeholder="Notes for this week's roster (road closures, training, reminders)…" ${canSend ? "" : "disabled"}>${esc(note)}</textarea><p class="hint">Saves when you click away.</p></div>
    ${isToday ? "" : briefCard(S.week)}
    <details class="card"><summary>History of roster changes</summary>${historyList()}</details>`;
}
export function approvalCard(items, canApprove) {
  const by = {}; for (const i of items) (by[i.change_id] ??= { c: i.roster_changes, items: [] }).items.push(i);
  return `<div class="card warnc"><h2>Waiting for Jeremy's OK<span>${items.length} change${items.length === 1 ? "" : "s"}</span></h2>${Object.values(by).map(g => `<div class="item warn"><div class="m">Made by ${esc(nm(g.c.created_by))} · ${fmtTs(g.c.created_at)}</div><ul style="margin:4px 0;padding-left:18px">${g.items.map(i => `<li>${esc(i.summary)}</li>`).join("")}</ul>${canApprove ? `<div class="row"><button class="btn sm" data-approve="${g.c.id}">Approve &amp; send to drivers</button><button class="btn sm ghost" data-reject="${g.c.id}">Reject (keep roster as is)</button></div>` : `<div class="meta">Jeremy will approve or reject this.</div>`}</div>`).join("")}</div>`;
}
function confirmCard(sentItems, ackOf, n) {
  const t = n.date; if (!sentItems.length) return "";
  const by = {}; for (const i of sentItems) for (const d of i.affects) { const a = ackOf[i.id]?.[d]; const st = toMin(i.after?.start_at); const past = i.day < t || (i.day === t && st != null && n.min >= st); (by[d] ??= []).push({ i, a, past }); }
  const waiting = Object.entries(by).map(([d, L]) => ({ d, L: L.filter(x => !x.a?.confirmed_at && !x.a?.dismissed_at && !x.past) })).filter(x => x.L.length);
  const hist = sentItems.length;
  return `<div class="card ${waiting.length ? "hot" : ""}"><h2>Roster changes — confirmations<span>${waiting.length ? `${waiting.length} driver${waiting.length === 1 ? "" : "s"} waiting` : "all confirmed"}</span></h2>
    ${waiting.length ? waiting.map(({ d, L }) => `<div class="item crit clk" data-changes="${d}" title="Tap for every change sent to ${esc(fnm(d))}"><div class="row" style="justify-content:space-between"><b>${esc(nm(d))}</b><span class="row" style="flex:0;gap:4px;flex-wrap:wrap;justify-content:flex-end">${actBtns("chg", `data-drv="${d}" data-items="${L.map(x => x.i.id).join(",")}"`)}</span></div><ul style="margin:4px 0;padding-left:18px;color:var(--crit)">${L.map(x => `<li>${esc(x.i.summary)} <span class="meta">sent ${ago(x.i.roster_changes.sent_at)}${x.a?.seen_at ? " · seen" : ""}</span></li>`).join("")}</ul></div>`).join("") : `<p class="meta c-ok">✓ Nothing waiting to be confirmed</p>`}
    <details><summary>All ${hist} change lines this week</summary><div class="list" style="margin-top:8px">${sentItems.map(i => `<div class="item ${i.affects.every(d => ackOf[i.id]?.[d]?.confirmed_at || ackOf[i.id]?.[d]?.dismissed_at) ? "done" : ""}"><div>${esc(i.summary)}</div><div class="row" style="gap:3px">${i.affects.map(d => { const a = ackOf[i.id]?.[d]; const st = toMin(i.after?.start_at); const past = i.day < t || (i.day === t && st != null && n.min >= st); return `<span class="chip ${a?.confirmed_at ? "ok" : a?.dismissed_at ? "exc" : past ? "due" : "over"}">${esc(fnm(d))} ${a?.confirmed_at ? `✓ ${a.confirmed_by ? "by " + fnm(a.confirmed_by) : fmtTs(a.confirmed_at)}` : a?.dismissed_at ? "dismissed" : past ? "run started · not confirmed" : "waiting"}</span>`; }).join("")}</div></div>`).join("")}</div></details></div>`;
}
function historyList() {
  const by = {}; for (const i of S.items) (by[i.change_id] ??= { c: i.roster_changes, items: [] }).items.push(i);
  const list = Object.values(by).sort((a, b) => (b.c.sent_at || b.c.created_at).localeCompare(a.c.sent_at || a.c.created_at)).slice(0, 40);
  return `<div class="list" style="margin-top:8px">${list.map(g => `<div class="item"><div class="m">${fmtTs(g.c.sent_at || g.c.created_at)} · ${esc(fnm(g.c.created_by))}${g.c.approved_by && g.c.approved_by !== g.c.created_by ? ` · approved by ${esc(fnm(g.c.approved_by))}` : ""} · ${pill(g.c.status, g.c.status === "sent" ? "ok" : g.c.status === "rejected" ? "crit" : "warn")}</div><ul style="margin:2px 0;padding-left:18px">${g.items.map(i => `<li>${esc(i.summary)}</li>`).join("")}</ul></div>`).join("") || `<p class="empty">No changes sent yet.</p>`}</div>`;
}
function ruleCheck(ws, leaveOn) {
  const iss = []; const byDay = {}; for (const s of ws) if (s.driver) (byDay[s.day] ??= []).push(s);
  for (const [day, L] of Object.entries(byDay)) {
    const byDrv = {}; for (const s of L) (byDrv[s.driver] ??= []).push(s);
    for (const [d, ss] of Object.entries(byDrv)) { const segs = ss.map(s => ({ s, ...segTimes(s, S.runsBy) })).filter(x => x.st != null && x.en != null).sort((a, b) => a.st - b.st); for (let i = 1; i < segs.length; i++) if (segs[i].st < segs[i - 1].en && !isSort(segs[i].s.run) && !isSort(segs[i - 1].s.run)) iss.push(["crit", `${label(day)}: ${nm(d)} is on ${segs[i - 1].s.run} until ${fmtT(segs[i - 1].en)} but ${segs[i].s.run} starts ${fmtT(segs[i].st)}`]);
      if (leaveOn(d, day)) iss.push(["crit", `${label(day)}: ${nm(d)} is rostered but has approved leave`]); }
    for (const s of L) { if (isSort(s.run) || s.run === "BU") continue; const sk = S.skills.find(k => k.driver === s.driver && k.run === s.run); if (!sk) iss.push(["warn", `${label(day)}: ${nm(s.driver)} isn't signed off on ${s.run}`]); else if (sk.level === "tr" && !s.trainee && !L.some(o => o.id !== s.id && o.trainee === s.driver)) iss.push(["warn", `${label(day)}: ${nm(s.driver)} is still training on ${s.run}`]);
      if (dayName(day) === "Sat") for (const a of s.addons || []) if (S.addons.find(x => x.id === a)?.no_saturday) iss.push(["crit", `${label(day)}: ${addName(a)} never goes out on a Saturday (${s.run})`]); }
    const vans = {}; for (const s of L) if (s.van && !isSort(s.run)) for (const { van, st, en } of vanLegs(s, S.runsBy)) { for (const o of vans[van] || []) if (o.id !== s.id && st < o.en && o.st < en) iss.push(["warn", `${label(day)}: ${van} is on ${o.run} and ${s.run} at the same time`]); (vans[van] ??= []).push({ st, en, run: s.run, id: s.id }); }
    for (const r of S.rules) { if (!r.active || r.runs.includes("ALL") || r.runs.length < 2 || !r.addon || S.addons.find(a => a.id === r.addon)?.always) continue; if (!r.days.includes(dow(day) + 1)) continue; const on = L.filter(s => r.runs.includes(s.run) && (s.addons || []).includes(r.addon)); if (on.length > 1) iss.push(["warn", `${label(day)}: ${r.name} is ticked on ${on.map(s => s.run).join(" and ")} — pick one`]); if (!on.length && S.addons.find(a => a.id === r.addon)?.id.startsWith("tw_")) iss.push(["warn", `${label(day)}: ${r.name} isn't ticked on any run`]); }
  }
  const dis = new Set(S.notes.find(x => x.week_start === S.week)?.dismissed || []);
  const live = iss.filter(([, t]) => !dis.has(t)); const gone = iss.filter(([, t]) => dis.has(t)); const can = S.me.can("roster");
  const dBtn = (t, act, txt) => can ? `<button class="btn sm ghost" data-rc="${act}" data-t="${esc(t)}">${txt}</button>` : "";
  return `<details class="card" ${live.length ? "open" : ""}><summary>Rule check<span class="meta">${live.length ? `${live.length} to look at` : "✓ all good"}${gone.length ? ` · ${gone.length} dismissed` : ""}</span></summary><div class="list" style="margin-top:8px">${live.map(([c, t]) => `<div class="item ${c}"><div class="row" style="justify-content:space-between;align-items:center"><span>${esc(t)}</span>${dBtn(t, "dis", "Dismiss")}</div></div>`).join("") || `<p class="meta">Nothing to fix.</p>`}</div>${gone.length ? `<details style="margin-top:8px"><summary class="meta">${gone.length} dismissed</summary><div class="list" style="margin-top:8px">${gone.map(([c, t]) => `<div class="item done"><div class="row" style="justify-content:space-between;align-items:center"><span>${esc(t)}</span>${dBtn(t, "res", "Restore")}</div></div>`).join("")}</div></details>` : ""}</details>`;
}


/* Back up: the hours a driver is actually free to add on that day (the Back up window minus their rostered shifts) */
const BU_MIN = 180;      // a back-up needs 3+ hours free in a row
const BU_NEVER = new Set(["J", "JA", "CH", "dmudmfw51", "dmudma1p1", "dmuf17o3o"]);   // Jeremy, James S, Jack, Pat, Peter, Other: never listed as back-up
const BU_SHORT = 300;   // up to 5 h = $10 block, over 5 h = $20 block
function buFree(day, driver) {
  const w = S.runsBy.BU?.windows?.[dayName(day)]; if (!w || !driver) return { free: [], mins: 0 };
  if (S.leave.find(l => l.driver === driver && l.status === "approved" && day >= l.date_from && day <= l.date_to)) return { free: [], mins: 0, leave: true };
  const a0 = toMin(w[0][0]), a1 = toMin(w[0][w[0].length - 1] ?? w[0][1]);
  const busy = S.shifts.filter(x => x.day === day && x.driver === driver && x.run !== "BU").map(x => segTimes(x, S.runsBy)).filter(x => x.st != null).map(x => [x.st, x.en ?? x.st]).sort((a, b) => a[0] - b[0]);
  const free = []; let cur = a0;
  for (const [bs, be] of busy) { if (bs - cur >= BU_MIN) free.push([cur, Math.min(bs, a1)]); cur = Math.max(cur, be); }
  if (a1 - cur >= BU_MIN) free.push([cur, a1]);
  if (dow(day) >= 5) { let left = 300; const cap = []; for (const f of free) { if (left <= 0) break; const e = Math.min(f[1], f[0] + left); cap.push([f[0], e]); left -= e - f[0]; } free.splice(0, free.length, ...cap); }   // weekend cover is capped at 5 hours
  return { free, mins: free.reduce((t, f) => t + f[1] - f[0], 0) };   // only gaps of 3 hours or more in a row count
}
const buHrs = m => (Math.round(m / 6) / 10) + "h";
const buTxt = f => f.mins ? `${f.free.map(x => `${fmtT(x[0])}–${fmtT(x[1])}`).join(" + ")} · ${buHrs(f.mins)}` : (f.leave ? "on leave" : "under 3 hours free");
const buCol = m => m <= BU_SHORT ? "var(--warn)" : "var(--go)";

/* ---------- wiring ---------- */
export function wireRunBoard() {
  wireWeek();
  if (S.ro) { $$("[data-rbv]").forEach(b => b.onclick = () => { S.rbView = b.dataset.rbv; if (S.rbView === "week") S.week = monOf(S.rbDay || today()); render(true); });
    $$("[data-rbd]").forEach(b => b.onclick = async () => { const n = +b.dataset.rbd; S.rbDay = n ? addDays(S.rbDay || today(), n) : today(); if (monOf(S.rbDay) !== S.week) { S.week = monOf(S.rbDay); if (!weekLoaded()) await loadAll(); else loadAll().then(() => render(true), () => {}); } render(true); });
    return; }   // drivers: look, don't touch
  $$("[data-rbv]").forEach(b => b.onclick = () => { S.rbView = b.dataset.rbv; if (S.rbView === "week") S.week = monOf(S.rbDay || today()); render(true); });
  $$("[data-rbd]").forEach(b => b.onclick = async () => { const n = +b.dataset.rbd; S.rbDay = n ? addDays(S.rbDay || today(), n) : today(); if (monOf(S.rbDay) !== S.week) { S.week = monOf(S.rbDay); if (!weekLoaded()) await loadAll(); else loadAll().then(() => render(true), () => {}); } render(true); });
  $$(".slot").forEach(el => el.onclick = () => slotSheet(el.dataset.day, el.dataset.run, +el.dataset.slot));
  $$(".slot.filled[data-drv]").forEach(el => { if (el.dataset.run !== "BU") onLongPress(el, () => sickSheet(el.dataset.drv, el.dataset.day)); });
  $$(".bu-tog").forEach(b => b.onclick = async ev => { ev.stopPropagation(); if (!S.me.can("roster")) return toast("You can view the roster but not change it", "err");
    const to = b.dataset.kind === "committed" ? "voluntary" : "committed"; const f = buFree(b.dataset.day, b.dataset.drv);
    const { error } = await sb.from("shifts").update({ bu_kind: to, bu_block: to === "committed" ? (f.mins <= BU_SHORT ? 5 : 10) : null }).eq("id", b.dataset.id);
    if (error) return toast(error.message, "err"); await loadShifts(); render(true); });
  $("#send-changes")?.addEventListener("click", sendSheet);
  $("#approve-roster")?.addEventListener("click", approveRoster);
  $("#copy-prev")?.addEventListener("click", copyPrev);
  $("#run-times")?.addEventListener("click", runTimes);
  $("#wk-notes")?.addEventListener("blur", async e => { await q(sb.from("week_notes").upsert({ week_start: S.week, notes: e.target.value, updated_at: new Date().toISOString() })); toast("Notes saved", "ok"); });
  $$("[data-rc]").forEach(b => b.onclick = async () => { const t = b.dataset.t; const cur = S.notes.find(x => x.week_start === S.week)?.dismissed || []; const next = b.dataset.rc === "dis" ? [...new Set([...cur, t])] : cur.filter(x => x !== t);
    const { error } = await sb.from("week_notes").upsert({ week_start: S.week, dismissed: next, updated_at: new Date().toISOString() }); if (error) return toast(error.message, "err"); toast(b.dataset.rc === "dis" ? "Dismissed" : "Restored", "ok"); });
  // [data-ack] confirm/dismiss buttons are handled by detail.js bind()
  wireApprovals(); wireAi();
  if (S.rbView === "week") { wireBrief(S.week); wireComms(S.week); }
}

function slotSheet(day, run, slot) {
  const r = S.runsBy[run]; const s = S.shifts.find(x => x.day === day && x.run === run && x.slot === slot); const w = r.windows?.[dayName(day)]; const sat = dayName(day) === "Sat";
  const { st, en } = s ? segTimes(s, S.runsBy) : { st: w ? toMin(w[0][0]) : null, en: w ? toMin(w[0][1]) : null };
  const skilled = d => S.skills.find(k => k.driver === d.id && k.run === run)?.level; const busy = d => S.shifts.filter(x => x.day === day && x.driver === d.id && x.run !== run).map(x => x.run);
  const lv = d => S.leave.find(l => l.driver === d.id && l.status === "approved" && day >= l.date_from && day <= l.date_to);
  const drvOpts = [["", "— nobody —"], ...S.drivers.map(d => [d.id, `${d.name}${skilled(d) === "yes" ? " ✓" : skilled(d) === "tr" ? " (training)" : isSort(run) || run === "BU" ? "" : " ·"}${lv(d) ? " · ON LEAVE" : ""}${busy(d).length ? ` · also ${busy(d).join(", ")}` : ""}`])];
  const opts = S.addons.filter(a => a.runs.includes(run) && !a.always && !(sat && a.no_saturday));   // standing tasks (always on) aren't ticked, they're just listed
  const standing = standingFor(run, day).map(a => a.name);
  if (!S.me.can("roster")) { toast("You can view the roster but not change it", "err"); return; }
  sheet(`<h3>${esc(r.label || run)} · ${label(day)}${(r.slots || 1) > 1 ? ` · slot ${slot}` : ""}</h3><p class="meta">${esc(r.name)}${w ? ` · usual ${fmtT(toMin(w[0][0]))}–${fmtT(toMin(w[0][1]))}` : " · doesn't usually run this day"}</p>
    <form class="frm slotf" id="sf">${run === "BU" ? (() => { const L = S.drivers.filter(d => !BU_NEVER.has(d.id) && !(d.id === "dmudmybov" && dow(day) === 6)).map(d => ({ d, f: buFree(day, d.id) })).filter(x => x.f.mins >= BU_MIN).sort((a, b) => b.f.mins - a.f.mins || nm(a.d.id).localeCompare(nm(b.d.id)));
      return `<div class="full"><div class="meta mono" style="margin-bottom:6px">DRIVER · MOST AVAILABLE FIRST · 3+ HOURS FREE IN A ROW, 6AM–5PM</div><input type="hidden" id="drv" value="${esc(s?.driver || "")}"><div class="list" id="budrv">${L.map(({ d, f }) => `<button type="button" class="btn sm ${s?.driver === d.id ? "" : "ghost"}" data-d="${d.id}" data-s="${f.free.length ? fmt24(f.free.reduce((a, b) => (b[1] - b[0] > a[1] - a[0] ? b : a))[0]) : ""}" data-e="${f.free.length ? fmt24(f.free.reduce((a, b) => (b[1] - b[0] > a[1] - a[0] ? b : a))[1]) : ""}" data-m="${f.mins}" style="justify-content:space-between;text-align:left;border-left:6px solid ${f.mins ? buCol(f.mins) : "var(--grey)"}"><span>${esc(d.name)}</span><span class="meta">${esc(buTxt(f))}</span></button>`).join("")}</div>${L.length ? "" : `<p class="hint">Nobody has 3 or more hours free in a row that day.</p>`}<p class="hint" style="margin:6px 0 0"><span style="color:var(--warn)">■</span> up to 5 hours (the $10 block) · <span style="color:var(--go)">■</span> over 5 hours (the $20 block)</p></div>`; })() : `<label class="f">Driver<select class="in" id="drv">${opt(drvOpts, s?.driver || "")}</select></label>`}
    ${isSort(run) || r.needs_van === false ? "" : `<label class="f">Van<select class="in" id="van">${opt([["", "—"], ...S.vans.filter(v => v.active).map(v => [v.plate, `${v.plate}${v.model ? " · " + v.model : ""}`])], s?.van || "")}</select></label><div class="full"><div id="vcs"></div><button class="btn ghost sm" type="button" id="vc-add">+ Add vehicle change</button></div>`}
    <label class="f">Start<input class="in" type="time" id="st" value="${st != null ? fmt24(st) : ""}"></label><label class="f">Finish<input class="in" type="time" id="en" value="${en != null ? fmt24(en) : ""}"></label>
    ${opts.length ? `<div class="full"><div class="meta mono" style="margin-bottom:6px">ADD-ONS</div><div class="row">${opts.map(a => `<label class="chk ${(s?.addons || []).includes(a.id) ? "on" : ""}"><input type="checkbox" name="add" value="${a.id}" ${(s?.addons || []).includes(a.id) ? "checked" : ""}>${esc(a.name)}${a.minutes ? ` <span class="meta">+${a.minutes}m</span>` : ""}</label>`).join("")}</div>${standing.length ? `<p class="hint" style="margin:6px 0 0">Always on this run, no ticking needed: ${esc(standing.join(", "))}.</p>` : ""}</div>` : standing.length ? `<p class="hint full">Always on this run, no ticking needed: ${esc(standing.join(", "))}.</p>` : ""}
    ${isSort(run) ? "" : `<label class="f">Second person in the van<select class="in" id="tr">${opt([["", "—"], ...S.drivers.map(d => [d.id, d.name])], s?.trainee || "")}</select></label><label class="f">Riding as<select class="in" id="tk">${opt([["second", "Support (two drivers, not training)"], ["trainee", "Trainee (training on the run)"]], s?.trainee && s?.trainee_kind !== "second" ? "trainee" : "second")}</select></label>`}
    ${run === "BU" ? `<label class="f full">Back-up type<select class="in" id="bk">${opt([["voluntary", "Non-compulsory: offered on the day, paid for hours worked only"], ["committed", "Compulsory: agreed a week ahead, allowance if not needed"]], s?.bu_kind || "voluntary")}</select></label>
    <label class="f full" id="bbw">Add-on hours block<select class="in" id="bb">${opt([["5", "Up to 5 hours: $10 if not needed"], ["10", "Over 5, up to 10 hours: $20 if not needed"]], String(s?.bu_block || 5))}</select></label>
    <p class="hint full">Back-up hours are add-ons before or after their normal shift, inside 6am–5pm. If you need them, they're paid for hours worked and the allowance isn't added on top.</p>` : ""}
    <label class="f full">Note<input class="in" id="note" value="${esc(s?.note || "")}"></label>
    <details class="full" id="wkbox"><summary class="meta mono" style="cursor:pointer">COPY FOR THE WEEK · DAYS TO APPLY</summary><div class="row" id="wkdays" style="margin-top:6px">${[0, 1, 2, 3, 4, 5, 6].map(i => addDays(monOf(day), i)).map(d => { const on = d === day || !!r.windows?.[dayName(d)]; return `<label class="chk ${on ? "on" : ""}"><input type="checkbox" name="wkday" value="${d}" ${on ? "checked" : ""}>${dayName(d)}</label>`; }).join("")}</div><p class="hint" style="margin:6px 0 0">Ticked = every day this run usually runs. Untick any day you don't want it on.</p></details>
    <div class="row full savebar"><button class="btn" type="submit" title="Save this item">Save</button><button class="btn ghost" type="button" id="wkcopy" title="Copy for the week: puts the same driver, van, times, add-ons, trainee and note on this run (same slot) on every ticked day">Copy week</button>${s ? `<button class="btn ghost" type="button" id="rm" title="Clear slot">Clear</button>` : ""}${s?.driver ? `<button class="btn ghost" type="button" id="onlv" title="Mark ${esc(nm(s.driver))} on leave this day and clear the slot">On leave</button>` : ""}${s?.driver && run !== "BU" ? `<button class="btn warn" type="button" id="sick" title="Mark ${esc(nm(s.driver))} sick">Sick</button>` : ""}</div></form><p class="hint">${isPublished(day) ? `Saves to the roster straight away. Drivers are told when you press "Push changes".` : `Saves to the roster straight away. Drivers won't see this week until you press "Approve roster".`}</p>`, (bg, close) => {
    bg.querySelectorAll("#budrv button").forEach(b => b.onclick = () => { const was = bg.querySelector("#drv").value === b.dataset.d; bg.querySelector("#drv").value = was ? "" : b.dataset.d;
      bg.querySelectorAll("#budrv button").forEach(x => x.classList.toggle("ghost", x !== b || was));
      if (!was) { if (b.dataset.s) { bg.querySelector("#st").value = b.dataset.s; bg.querySelector("#en").value = b.dataset.e; } const bb = bg.querySelector("#bb"); if (bb) bb.value = +b.dataset.m <= BU_SHORT ? "5" : "10"; } });
    const bk = bg.querySelector("#bk"); if (bk) { const sync = () => { bg.querySelector("#bbw").style.display = bk.value === "committed" ? "" : "none"; }; bk.onchange = sync; sync(); }
    bg.querySelectorAll(".chk input").forEach(i => i.onchange = () => i.parentElement.classList.toggle("on", i.checked));
    // vehicle changes part-way through the shift: up to two, each with the time they swap
    const vcs = bg.querySelector("#vcs"), vcAdd = bg.querySelector("#vc-add");
    const vcSync = () => { vcs.querySelectorAll(".vc").forEach((d, i) => { d.querySelector(".vc-l").textContent = `Vehicle ${i + 2}`; }); vcAdd.style.display = vcs.children.length >= 2 ? "none" : ""; };
    const vcRow = c => { const d = document.createElement("div"); d.className = "row vc"; d.style.cssText = "align-items:flex-end;flex-wrap:nowrap;gap:6px;margin-bottom:8px";
      d.innerHTML = `<label class="f" style="flex:1 1 0;min-width:0"><span class="vc-l"></span><select class="in" data-vc="van">${opt([["", "—"], ...S.vans.filter(v => v.active || v.plate === c?.van).map(v => [v.plate, `${v.plate}${v.model ? " · " + v.model : ""}`])], c?.van || "")}</select></label><label class="f" style="flex:0 0 125px;min-width:0">From<input class="in" type="time" data-vc="at" value="${esc(c?.at || "")}"></label><button class="btn ghost sm" type="button" style="flex:0 0 auto" aria-label="Remove vehicle change">✕</button>`;
      d.querySelector("button").onclick = () => { d.remove(); vcSync(); }; vcs.append(d); vcSync(); };
    if (vcs) { vanChanges(s).forEach(vcRow); vcSync(); vcAdd.onclick = () => { if (!bg.querySelector("#van").value) return toast("Pick the first van, then add the change", "err"); vcRow(); }; }
    const readVcs = () => { const L = vcs ? [...vcs.children].map(d => ({ van: d.querySelector("[data-vc=van]").value, at: d.querySelector("[data-vc=at]").value.slice(0, 5) })).filter(c => c.van || c.at) : []; if (!L.length) return [];
      const a = bg.querySelector("#st").value.slice(0, 5), e = bg.querySelector("#en").value.slice(0, 5); let prev = bg.querySelector("#van").value;
      if (!prev) throw new Error("Pick the first van, or remove the vehicle changes"); if (L.some(c => !c.van || !c.at)) throw new Error("Each vehicle change needs a van and a time");
      L.sort((x, y) => x.at.localeCompare(y.at)); if (L.length > 1 && L[0].at === L[1].at) throw new Error("The two vehicle changes need different times");
      for (const c of L) { if ((a && c.at <= a) || (e && c.at >= e)) throw new Error("A vehicle change has to be between the start and finish"); if (c.van === prev) throw new Error(`Already in ${c.van}: pick a different van`); prev = c.van; }
      return L; };
    let wholeWeek = false; bg.querySelector("#wkcopy").onclick = () => { const wb = bg.querySelector("#wkbox"); if (wb && !wb.open) { wb.open = true; wb.scrollIntoView({ block: "nearest" }); return toast("Check the days, then tap Copy week again"); } wholeWeek = true; bg.querySelector("#sf").requestSubmit(); };
    bg.querySelector("#sf").onsubmit = async e => { e.preventDefault(); const g = x => bg.querySelector("#" + x); const drv = g("drv").value || null; const all = wholeWeek; wholeWeek = false;
      if (!drv && !s && !all) { close(); return; }
      let van_changes; try { van_changes = readVcs(); } catch (err) { return toast(err.message, "err"); }
      const row = { day, run, slot, driver: drv, van: g("van")?.value || null, van_changes, start_at: g("st").value || null, end_at: g("en").value || null, addons: [...bg.querySelectorAll("input[name=add]:checked")].map(i => i.value), trainee: g("tr")?.value || null, trainee_kind: g("tr")?.value ? (g("tk")?.value === "second" ? "second" : "trainee") : null, note: g("note").value || null };
      if (run === "BU") { row.bu_kind = g("bk").value; row.bu_block = row.bu_kind === "committed" ? +g("bb").value : null; }
      if (row.trainee && row.trainee === drv) { row.trainee = null; row.trainee_kind = null; }
      // overlap check: warn once, a second Save goes ahead
      if (run !== "BU" && !all && drv) { const tt = row.start_at && row.end_at ? { st: toMin(row.start_at), en: toMin(row.end_at) } : segTimes({ ...row }, S.runsBy); const cl = clashes(drv, day, tt.st, tt.en, s ? [s.id] : []);
        const sig = cl.map(x => x.o.id).join(","); if (cl.length && bg._clashOk !== sig) { bg._clashOk = sig; const w = bg.querySelector("#clash") || (() => { const d = document.createElement("p"); d.id = "clash"; d.className = "item crit full"; bg.querySelector("#sf .row.full").before(d); return d; })();
          w.textContent = `⚠ Overlaps ${nm(drv)}'s ${clashTxt(cl)}. Change the times or clear the other shift — or tap Save again to keep both.`; return; } }
      // Copy for the week: same item on every ticked day (pre-ticked = this day + days the run usually runs)
      const rows = all ? [...bg.querySelectorAll("input[name=wkday]:checked")].map(i => ({ ...row, day: i.value })) : [row]; if (!rows.length) return toast("Tick at least one day", "err");
      const { error } = await sb.from("shifts").upsert(rows, { onConflict: "day,run,slot" }); if (error) return toast(error.message, "err"); close(); toast(all ? `Saved to ${rows.length} day${rows.length === 1 ? "" : "s"} this week` : "Saved", "ok"); await loadShifts(); render(true); };
    bg.querySelector("#sick")?.addEventListener("click", () => { close(); sickSheet(s.driver, day); });
    // On leave: the driver's leave (often approved after they were rostered) → make sure it's on record for this day, then clear the slot
    bg.querySelector("#onlv")?.addEventListener("click", async () => { const d = s.driver; const has = S.leave.find(l => l.driver === d && l.status === "approved" && l.type !== "sick" && day >= l.date_from && day <= l.date_to);
      if (!has) { const { error } = await sb.from("leave_requests").insert({ driver: d, type: "annual", date_from: day, date_to: day, part: "full", notes: `Marked on leave from the Run Board by ${fnm(S.me.id)}`, status: "approved", decided_by: S.me.id, decided_at: new Date().toISOString(), acked_email_at: new Date().toISOString() }); if (error) return toast(error.message, "err"); }
      const { error } = await sb.from("shifts").delete().eq("id", s.id); if (error) return toast(error.message, "err"); close(); toast(`${nm(d)} on leave · slot cleared`, "ok"); await loadShifts(); render(true); loadAll().then(() => render(true), () => {}); });
    bg.querySelector("#rm")?.addEventListener("click", async () => { const { error } = await sb.from("shifts").delete().eq("id", s.id); if (error) return toast(error.message, "err"); close(); toast("Slot cleared", "ok"); await loadShifts(); render(true); });
  });
}

// in a pushed change "van" spells out the vehicle changes too ("A → B 10:30am"), so a change of vehicle or its time is a van change the driver confirms (app, notify and tick all compare "van")
const vanFull = o => o ? { ...o, van: vanTxt(o) || null } : o;
const vanStart = o => ({ ...o, van: o.van ? o.van.split(" → ")[0] : null });
export function sendSheet() {
  const pend = pendingChanges().map(ch => ({ ...ch, ...summarize(ch) })); const byDrv = {}; for (const p of pend) for (const d of p.affects) (byDrv[d] ??= []).push(p.text);
  const direct = S.me.isOwner || S.me.can("roster_approve");
  sheet(`<h3>Push ${pend.length} change${pend.length === 1 ? "" : "s"} to drivers</h3><p class="hint">${direct ? "Only the drivers affected are told: a notification and an email with their lines, and a Got it button on their page. You'll see their ✓ live." : "These go to Jeremy for approval first. Once he approves, the drivers are told."}</p>
    <div class="list">${Object.entries(byDrv).map(([d, L]) => `<div class="item"><b>${esc(nm(d))}</b><ul style="margin:2px 0;padding-left:18px">${L.map(t => `<li>${esc(t)}</li>`).join("")}</ul></div>`).join("")}</div>
    <label class="f">Reason / note to drivers (optional)<input class="in" id="reason" placeholder="e.g. Pat is away this week"></label>
    <button class="btn ${direct ? "crit" : "warn"}" id="go">${direct ? "Push to drivers now" : "Send to Jeremy for approval"}</button>`, async (bg, close) => {
    bg.querySelector("#go").onclick = async () => { const b = bg.querySelector("#go"); b.disabled = true;
      try { const c = await q(sb.from("roster_changes").insert({ created_by: S.me.id, status: direct ? "sent" : "awaiting_approval", reason: bg.querySelector("#reason").value || null, ...(direct ? { approved_by: S.me.id, sent_at: new Date().toISOString() } : {}) }).select().single());
        const items = await q(sb.from("roster_change_items").insert(pend.map(p => ({ change_id: c.id, shift_id: p.shift.id || null, day: p.shift.day, run: p.shift.run, before: vanFull(p.before), after: p.after ? { ...vanFull(p.after), slot: p.shift.slot } : null, affects: [...new Set(p.affects)].filter(Boolean), summary: p.text }))).select());
        if (direct) await afterSend(c.id, items, pend); else toast("Sent to Jeremy for approval", "ok");
        close(); } catch (err) { toast(err.message, "err"); b.disabled = false; } };
  });
}
async function afterSend(changeId, items, pend) {
  const now_ = new Date().toISOString(); const acks = []; for (const i of items) for (const d of i.affects) acks.push({ item_id: i.id, driver: d, ...(needsConfirm(i) ? {} : { confirmed_at: now_ }) });   // add-on-only changes apply straight to the portal
  if (acks.length) await q(sb.from("change_acks").upsert(acks, { onConflict: "item_id,driver" }));
  await q(sb.from("roster_sent").upsert(pend.map(p => ({ shift_key: p.k, snapshot: p.after || { driver: null }, sent_at: new Date().toISOString() })), { onConflict: "shift_key" }));
  fn("notify", { type: "roster_change", change_id: changeId }).catch(e => console.warn(e));
  toast("Sent to drivers ✓", "ok");
}
function approveRoster() {
  const ws = weekShifts().filter(s => s.driver && s.run !== "BU"); const drivers = new Set(ws.map(s => s.driver));
  sheet(`<h3>Approve roster · week of ${label(S.week)}</h3><p class="hint">${ws.length} shifts for ${drivers.size} drivers go into the drivers' app as their roster for the week. No email, no alert and nothing for them to confirm — they'll see it under My shifts. After this, edits to this week show as changes you can push.</p>
    ${(() => { const c = commsState(S.week); return c.notes && c.email && !c.sent ? `<p class="hint c-ok">Driver notes and the group email are marked ready: they go out with this approval (app notes + phone alert + email to each driver).</p>` : `<p class="hint c-warn">${!c.notes ? "Driver notes aren't marked ready. " : ""}${!c.email ? "Group email isn't marked ready. " : ""}Only the roster goes out.</p>`; })()}
    <button class="btn" id="go">${(() => { const c = commsState(S.week); return c.notes && c.email && !c.sent ? "Approve & send all" : "Approve roster"; })()}</button>`, async (bg, close) => {
    bg.querySelector("#go").onclick = async () => { const b = bg.querySelector("#go"); b.disabled = true;
      const { error } = await sb.rpc("publish_week", { wk: S.week }); if (error) { toast(error.message, "err"); b.disabled = false; return; }
      const c = commsState(S.week);
      if (c.notes && c.email && !c.sent) { try { const r = await sendAllComms(S.week); toast(`Approved · ${r.notes} driver notes released · ${r.emails} emails sent${r.fails ? ` · ${r.fails} failed` : ""}`, r.fails ? "err" : "ok"); } catch (err) { toast(err.message, "err"); } }
      else toast("Roster approved — it's in the drivers' app", "ok");
      close(); await loadAll(); render(); };
  });
}
/** Approve / Reject buttons on changes waiting for Jeremy's OK (Run Board and the To do pop-up) */
export function wireApprovals() {
  $$("[data-approve]").forEach(b => b.onclick = () => finalizeSend(b.dataset.approve));
  $$("[data-reject]").forEach(b => b.onclick = async () => { const id = b.dataset.reject; const items = S.items.filter(i => i.change_id === id); // put the roster back to what drivers have
    for (const i of items) { const k = `${i.day}|${i.run}|${i.after?.slot || i.before?.slot || 1}`; const prev = S.sent.find(x => x.shift_key === k)?.snapshot; const slot = +(k.split("|")[2]); if (prev?.driver) await q(sb.from("shifts").upsert({ day: i.day, run: i.run, slot, van_changes: [], ...prev }, { onConflict: "day,run,slot" })); else await q(sb.from("shifts").delete().match({ day: i.day, run: i.run, slot })); }
    await q(sb.from("roster_changes").update({ status: "rejected", approved_by: S.me.id }).eq("id", id)); toast("Rejected and roster restored", "ok"); });
}
async function finalizeSend(changeId) {
  const items = S.items.filter(i => i.change_id === changeId);
  await q(sb.from("roster_changes").update({ status: "sent", approved_by: S.me.id, sent_at: new Date().toISOString() }).eq("id", changeId));
  const pend = items.map(i => ({ k: `${i.day}|${i.run}|${i.after?.slot || i.before?.slot || 1}`, after: i.after ? (({ slot, ...rest }) => vanStart(rest))(i.after) : null }));
  await afterSend(changeId, items, pend);
}
async function copyPrev() {
  const prev = addDays(S.week, -7); const src = S.shifts.filter(s => s.day >= prev && s.day < S.week); if (!src.length) return toast("Last week is empty", "err");
  const cur = weekShifts(); if (cur.length && !confirm(`This week already has ${cur.length} shifts. Fill only the empty slots from last week?`)) return;
  const rows = src.filter(s => !S.C.holidays[addDays(s.day, 7)]).filter(s => !cur.some(c => c.day === addDays(s.day, 7) && c.run === s.run && c.slot === s.slot)).map(s => ({ day: addDays(s.day, 7), run: s.run, slot: s.slot, driver: s.driver, van: s.van, van_changes: s.van_changes || [], start_at: s.start_at, end_at: s.end_at, addons: s.addons, trainee: s.trainee, trainee_kind: s.trainee_kind || null }));
  if (!rows.length) return toast("Nothing to copy", "err"); const { error } = await sb.from("shifts").upsert(rows, { onConflict: "day,run,slot" }); if (error) return toast(error.message, "err"); toast(`Copied ${rows.length} shifts`, "ok"); await loadShifts(); render(true);
}
function runTimes() {
  sheet(`<h3>Run times</h3><p class="hint">Usual start and finish for each run, each day. Blank = doesn't run. Format 05:00-10:30. These are the defaults a new shift gets.</p><div class="scroll"><table class="dt" id="rt"><tr><th>Run</th>${DAYS.map(d => `<th>${d}</th>`).join("")}<th>Slots</th></tr>${S.runs.map(r => `<tr><td><b>${esc(r.label || r.code)}</b></td>${DAYS.map(d => { const w = r.windows?.[d]; return `<td><input class="in" style="min-height:34px;min-width:110px;font-size:13px;padding:4px 6px" data-run="${r.code}" data-day="${d}" value="${w ? `${w[0][0]}-${w[0][1]}` : ""}"></td>`; }).join("")}<td><input class="in" style="min-height:34px;width:60px;font-size:13px;padding:4px 6px" data-slots="${r.code}" value="${r.slots || 1}"></td></tr>`).join("")}</table></div><button class="btn" id="save-rt">Save run times</button>`, (bg, close) => {
    bg.querySelector("#save-rt").onclick = async () => { const ups = []; for (const r of S.runs) { const windows = {}; for (const d of DAYS) { const v = bg.querySelector(`[data-run="${r.code}"][data-day="${d}"]`).value.trim(); const m = /^(\d{1,2}:\d{2})\s*[-–]\s*(\d{1,2}:\d{2})$/.exec(v); if (m) windows[d] = [[m[1].padStart(5, "0"), m[2].padStart(5, "0")]]; else if (v) return toast(`Check ${r.code} ${d}: use 05:00-10:30`, "err"); } ups.push({ code: r.code, name: r.name, windows, slots: +bg.querySelector(`[data-slots="${r.code}"]`).value || 1 }); }
      const { error } = await sb.from("runs").upsert(ups); if (error) return toast(error.message, "err"); close(); toast("Saved", "ok"); };
  });
}
