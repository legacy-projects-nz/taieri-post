// "Ask Claude" box on the Run Board (owner only): type a roster change in plain English, Claude proposes the slot changes,
// you see them as a preview and nothing is saved until you tap Apply. Saved changes then show red on the board like any
// other edit, and the Push changes sheet opens so the drivers affected are told (shift/van changes still need their Got it).
import { sb, q, today, addDays, dayName, label, toMin, fmtT, esc, $, toast, first } from "/shared/core.js";
import { segTimes } from "/shared/score.js";
import { S, sheet, nm, fn, loadAll, render } from "/admin/admin.js";
import { clashes, clashTxt, sendSheet, isPublished } from "/admin/runboard.js";
import { sickDefault, sickOn } from "/admin/sick.js";

const hm = t => (t ? String(t).slice(0, 5) : null);

export function aiCard() {
  if (S.ro || !S.me?.isOwner) return "";
  return `<div class="card" id="ai-card"><h2>Ask Claude<span>roster changes</span></h2>
    <div class="row" style="gap:6px;align-items:stretch"><textarea class="in" id="ai-text" rows="2" style="flex:1;min-height:44px" placeholder="e.g. Liam sick Tue, James M covers TUA in NCC720 · Shane on RAM Thu–Fri">${esc(S.aiText || "")}</textarea>
    <button class="btn" id="ai-go" style="flex:0 0 auto">${S.aiBusy ? "Thinking…" : "Ask"}</button></div>
    <p class="hint" style="margin:6px 0 0">You'll see the changes first — nothing is saved until you tap Apply.</p></div>`;
}

export function wireAi() {
  const ta = $("#ai-text"); if (!ta) return;
  ta.oninput = () => { S.aiText = ta.value; };
  ta.onkeydown = e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); ask(); } };
  $("#ai-go").onclick = ask;
}

function context() {
  const isDay = S.rbView !== "week"; const wk = S.week; const from = addDays(wk, -1), to = addDays(wk, 13);
  const skills = {}; for (const k of S.skills || []) if (k.level === "yes" || k.level === "tr") (skills[k.driver] ??= []).push(k.level === "tr" ? `${k.run}(training)` : k.run);
  return {
    today: today(), todayName: dayName(today()), view: isDay ? "day" : "week", week: wk, focus: S.rbDay || today(),
    runs: S.runs.filter(r => r.active || r.code === "BU").map(r => ({ code: r.code, label: r.label || r.code, name: r.name, slots: r.slots || 1, usual: r.windows || {}, needs_van: r.needs_van !== false })),
    drivers: S.drivers.map(d => ({ id: d.id, name: d.name, skilled: skills[d.id] || [] })),
    vans: S.vans.filter(v => v.active).map(v => v.plate),
    addons: S.addons.filter(a => !a.always).map(a => ({ id: a.id, name: a.name, runs: a.runs })),
    holidays: Object.fromEntries(Object.entries(S.C.holidays || {}).filter(([d]) => d >= from && d <= to).map(([d, h]) => [d, h.name])),
    shifts: S.shifts.filter(s => s.day >= from && s.day <= to).map(s => ({ day: s.day, run: s.run, slot: s.slot, driver: s.driver, van: s.van, start_at: hm(s.start_at), end_at: hm(s.end_at), addons: s.addons || [], trainee: s.trainee, trainee_kind: s.trainee ? (s.trainee_kind || "trainee") : null, note: s.note, ...(s.run === "BU" ? { bu_kind: s.bu_kind } : {}) })),
    leave: S.leave.filter(l => l.status === "approved" && l.date_to >= from && l.date_from <= to).map(l => ({ driver: l.driver, type: l.type, from: l.date_from, to: l.date_to, part: l.part })),
  };
}

async function ask() {
  const text = ($("#ai-text")?.value || "").trim(); if (!text) return toast("Type what you want changed", "err"); if (S.aiBusy) return;
  S.aiText = text; S.aiBusy = true; const b = $("#ai-go"); if (b) { b.disabled = true; b.textContent = "Thinking…"; }
  try { const r = await fn("roster-ai", { text, ctx: context() }); if (r?.error) throw new Error(r.error); preview(r); }
  catch (e) { let m = e.message; try { const j = await e.context?.json?.(); if (j?.error) m = j.error; } catch { } toast(m || "Claude couldn't do that", "err"); }
  finally { S.aiBusy = false; const b2 = $("#ai-go"); if (b2) { b2.disabled = false; b2.textContent = "Ask"; } }
}

/** check Claude's proposal against what exists, merge "set" with the current slot, and build preview lines */
function build(p) {
  const bad = []; const sets = [], clears = [], sick = [];
  for (const c of p.changes || []) {
    const r = S.runsBy[c.run]; if (!r) { bad.push(`Unknown run ${c.run}`); continue; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(c.day || "")) { bad.push(`Bad date for ${c.run}`); continue; }
    if (c.day < today()) { bad.push(`${label(c.day)} ${c.run}: that day has passed — skipped`); continue; }
    const slot = +c.slot || 1; const cur = S.shifts.find(s => s.day === c.day && s.run === c.run && s.slot === slot);
    if (c.action === "clear") { if (cur) clears.push({ cur }); continue; }
    const has = k => Object.prototype.hasOwnProperty.call(c, k);
    const row = { day: c.day, run: c.run, slot, driver: has("driver") ? c.driver : cur?.driver ?? null, van: has("van") ? c.van : cur?.van ?? null, start_at: has("start_at") ? c.start_at : hm(cur?.start_at), end_at: has("end_at") ? c.end_at : hm(cur?.end_at), addons: has("addons") ? c.addons || [] : cur?.addons || [], trainee: has("trainee") ? c.trainee : cur?.trainee ?? null, trainee_kind: has("trainee_kind") ? c.trainee_kind : cur?.trainee_kind ?? null, note: has("note") ? c.note : cur?.note ?? null };
    if (c.run === "BU" && cur) { row.bu_kind = cur.bu_kind; row.bu_block = cur.bu_block; }
    if (row.driver && !S.peopleBy[row.driver]) { bad.push(`Unknown driver ${row.driver}`); continue; }
    if (row.trainee && !S.peopleBy[row.trainee]) row.trainee = null; if (row.trainee === row.driver) row.trainee = null; if (!row.trainee) row.trainee_kind = null; else if (!row.trainee_kind) row.trainee_kind = "trainee";
    if (row.van && !S.vansBy[row.van]) { bad.push(`Unknown van ${row.van} — left as ${cur?.van || "none"}`); row.van = cur?.van ?? null; }
    row.addons = row.addons.filter(a => S.addons.some(x => x.id === a));
    if (!row.driver) { if (cur) clears.push({ cur }); continue; }
    sets.push({ row, cur });
  }
  for (const s of p.sick || []) { if (!S.peopleBy[s.driver] || !/^\d{4}-\d{2}-\d{2}$/.test(s.day || "")) continue; if (!sickOn(s.driver, s.day)) sick.push(s); }
  // clashes, judged against the roster as it will be after these changes
  const gone = new Set([...clears.map(x => x.cur.id), ...sets.filter(x => x.cur).map(x => x.cur.id)]);
  for (const x of sets) { if (x.row.run === "BU") continue; const tt = x.row.start_at && x.row.end_at ? { st: toMin(x.row.start_at), en: toMin(x.row.end_at) } : segTimes(x.row, S.runsBy);
    const cl = clashes(x.row.driver, x.row.day, tt.st, tt.en, [...gone]); const also = sets.filter(y => y !== x && y.row.run !== "BU" && y.row.driver === x.row.driver && y.row.day === x.row.day).filter(y => { const u = y.row.start_at && y.row.end_at ? { st: toMin(y.row.start_at), en: toMin(y.row.end_at) } : segTimes(y.row, S.runsBy); return u.st < tt.en && tt.st < u.en; });
    if (cl.length || also.length) x.clash = [clashTxt(cl), ...also.map(y => y.row.run)].filter(Boolean).join(", "); }
  return { sets, clears, sick, bad };
}

const tm = r => { const a = toMin(r?.start_at), b = toMin(r?.end_at); return a != null && b != null ? `${fmtT(a)}–${fmtT(b)}` : ""; };
function line(x) {
  const r = x.row, c = x.cur, run = S.runsBy[r.run]?.label || r.run; const bits = [];
  if (!c?.driver) bits.push(`${nm(r.driver)}${tm(r) ? " " + tm(r) : ""}${r.van ? ` · ${r.van}` : ""}`);
  else { if (c.driver !== r.driver) bits.push(`${nm(r.driver)} (was ${nm(c.driver)})`); else bits.push(nm(r.driver));
    if (hm(c.start_at) !== r.start_at || hm(c.end_at) !== r.end_at) bits.push(`${tm(r)} (was ${tm({ start_at: c.start_at, end_at: c.end_at }) || "usual"})`);
    if ((c.van || null) !== (r.van || null)) bits.push(`van ${r.van || "none"} (was ${c.van || "none"})`);
    const add = r.addons.filter(a => !(c.addons || []).includes(a)), rem = (c.addons || []).filter(a => !r.addons.includes(a));
    if (add.length) bits.push(`+ ${add.map(a => S.addons.find(z => z.id === a)?.name || a).join(", ")}`); if (rem.length) bits.push(`− ${rem.map(a => S.addons.find(z => z.id === a)?.name || a).join(", ")}`);
    if ((c.trainee || null) !== (r.trainee || null)) bits.push(r.trainee ? `${r.trainee_kind === "second" ? "2nd driver" : "training"} ${first(nm(r.trainee))}` : "no trainee"); else if (r.trainee && (c.trainee_kind || "trainee") !== (r.trainee_kind || "trainee")) bits.push(r.trainee_kind === "second" ? "now 2nd driver" : "now training"); }
  return `<li><b>${label(r.day)} · ${esc(run)}${(S.runsBy[r.run]?.slots || 1) > 1 ? ` #${r.slot}` : ""}</b>: ${esc(bits.join(" · "))}${x.clash ? ` <span class="c-crit">⚠ overlaps ${esc(x.clash)}</span>` : ""}</li>`;
}

function preview(p) {
  const B = build(p); const n = B.sets.length + B.clears.length + B.sick.length;
  sheet(`<h3>Claude's changes</h3><p>${esc(p.summary || "")}</p>
    ${p.question ? `<div class="item warn"><b>Claude asks:</b> ${esc(p.question)}</div>` : ""}
    ${n ? `<ul style="padding-left:18px;margin:8px 0">${B.sick.map(s => `<li><b>${label(s.day)}</b>: ${esc(nm(s.driver))} off sick (${sickDefault(s.driver, s.day).paid === false ? "unpaid" : "paid"} — change it on the board if needed)</li>`).join("")}${B.sets.map(line).join("")}${B.clears.map(x => `<li><b>${label(x.cur.day)} · ${esc(S.runsBy[x.cur.run]?.label || x.cur.run)}</b>: cleared (was ${esc(nm(x.cur.driver))})</li>`).join("")}</ul>` : `<p class="meta">No changes proposed.</p>`}
    ${[...(p.warnings || []), ...B.bad].length ? `<div class="item warn"><ul style="margin:0;padding-left:18px">${[...(p.warnings || []), ...B.bad].map(w => `<li>${esc(w)}</li>`).join("")}</ul></div>` : ""}
    <div class="row" style="gap:6px;margin-top:10px">${n ? `<button class="btn" id="ai-apply" style="flex:2">Apply ${n} change${n === 1 ? "" : "s"}</button>` : ""}<button class="btn ghost" id="ai-cancel" style="flex:1">${n ? "Cancel" : "Close"}</button></div>
    <p class="hint">Applied changes show red on the board. If the week is already approved, the Push changes sheet opens next so the drivers are told.</p>`, (bg, close) => {
    bg.querySelector("#ai-cancel").onclick = close;
    bg.querySelector("#ai-apply")?.addEventListener("click", async () => { const b = bg.querySelector("#ai-apply"); b.disabled = true;
      try {
        for (const s of B.sick) { const d = sickDefault(s.driver, s.day); await q(sb.from("leave_requests").insert({ driver: s.driver, type: "sick", date_from: s.day, date_to: s.day, part: "full", notes: `Entered by ${first(S.me.name)} via Ask Claude`, status: "approved", decided_by: S.me.id, decided_at: new Date().toISOString(), acked_email_at: new Date().toISOString(), paid: d.paid ?? true })); }
        for (const x of B.clears) await q(sb.from("shifts").delete().eq("id", x.cur.id));
        if (B.sets.length) await q(sb.from("shifts").upsert(B.sets.map(x => x.row), { onConflict: "day,run,slot" }));
        const days = [...new Set([...B.sets.map(x => x.row.day), ...B.clears.map(x => x.cur.day)])];
        close(); S.aiText = ""; toast(`Applied ${n} change${n === 1 ? "" : "s"}`, "ok"); await loadAll(); render(true);
        if (days.some(isPublished)) sendSheet();
      } catch (e) { toast(e.message, "err"); b.disabled = false; }
    });
  });
}
