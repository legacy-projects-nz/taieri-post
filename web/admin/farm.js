// Farm papers tab: the farm paper address list (Tour / Flyer) and each week's photos.
// Addresses: add, edit, delete. Weeks: what's done (photo), no paper (driver note), and what's still outstanding (carried over).
import { sb, label, esc, $, $$, toast, pill, monOf, today, addDays, fmtTs } from "/shared/core.js";
import { S, sheet, render, fnm, opt } from "/admin/admin.js";

const RUN = { TUA: "Tour", FLY: "Flyer" };
const st = { week: null, loaded: false, busy: false, papers: [], drops: [] };

async function load() {
  if (st.busy) return; st.busy = true;
  const from = addDays(monOf(today()), -56);
  const [p, d] = await Promise.all([
    sb.from("farm_papers").select("*").order("run").order("stage").order("seq"),
    sb.from("farm_drops").select("*").or(`week.gte.${from},status.is.null`).order("week", { ascending: false }).limit(5000),
  ]);
  st.papers = p.data || []; st.drops = d.data || []; st.loaded = true; st.busy = false; render(true);
}
const addr = p => `${p.number} ${p.street}`;
const byId = id => st.papers.find(p => p.id === id);

export function farmTab() {
  if (!st.loaded) { load(); return `<div class="card"><h2>Farm papers</h2><p class="hint">Loading…</p></div>`; }
  const weeks = [...new Set(st.drops.map(d => d.week))].sort().reverse();
  const wk = st.week && weeks.includes(st.week) ? st.week : weeks[0];
  const W = st.drops.filter(d => d.week === wk);
  const open = st.drops.filter(d => !d.status && byId(d.paper_id)?.active).sort((a, b) => a.week.localeCompare(b.week));
  const nop = W.filter(d => d.status === "nopaper");
  const done = W.filter(d => d.status === "done");
  const row = d => { const p = byId(d.paper_id) || {}; return `<div class="item ${!d.status ? (d.week < monOf(today()) ? "crit" : "") : ""}"><div class="row" style="justify-content:space-between;align-items:center;gap:8px">
      <span><b>${esc(addr(p))}</b> <span class="meta">${RUN[p.run] || p.run} · S${p.stage ?? "?"}${!d.status && d.week < wk ? ` · from ${label(d.week)}` : ""}${d.carried ? ` · carried ${d.carried}×` : ""}${d.done_at ? ` · ${esc(fnm(d.driver))} ${fmtTs(d.done_at)}${d.run && d.run !== p.run ? ` (on ${RUN[d.run] || d.run})` : ""}` : ""}</span>${d.note ? `<div class="meta">“${esc(d.note)}”</div>` : ""}</span>
      <span class="row" style="flex:0 0 auto;gap:4px">${d.photo ? `<button class="btn sm ghost" data-fpview="${d.id}">📷</button>` : ""}${d.status ? `<button class="btn sm ghost" data-fpreopen="${d.id}" title="Put back on the list">Reopen</button>` : ""}</span></div></div>`; };
  const list = run => st.papers.filter(p => p.run === run).map(p => `<div class="item ${p.active ? "" : "grey"}" data-fpedit="${p.id}" style="cursor:pointer"><div class="row" style="justify-content:space-between;gap:8px"><span>S${p.stage ?? "?"} · <b>${esc(addr(p))}</b>${p.size ? ` <span class="meta">${esc(p.size)}</span>` : ""}</span><span>${p.active ? "" : pill("off", "grey")}${p.check_note ? pill("check", "warn") : ""}</span></div>${p.check_note ? `<div class="meta">${esc(p.check_note)}</div>` : ""}</div>`).join("");
  const cnt = run => st.papers.filter(p => p.run === run && p.active).length;
  return `<div class="card"><h2>Farm papers<span>${wk ? `week of ${label(wk)}: ${done.length} photographed · ${nop.length} no paper · ${open.length} to do` : "starts Mon 21 Dec"}</span></h2>
      ${weeks.length > 1 ? `<label class="f" style="max-width:220px">Week<select class="in" id="fp-wk">${opt(weeks.map(w => [w, label(w)]), wk)}</select></label>` : ""}</div>
    <div class="card"><h2>Still to do<span>${open.length}</span></h2>${open.length ? `<div class="list">${open.map(row).join("")}</div>` : `<div class="empty">Nothing outstanding.</div>`}</div>
    <div class="card"><h2>No paper (driver notes)<span>${nop.length}</span></h2>${nop.length ? `<div class="list">${nop.map(row).join("")}</div>` : `<div class="empty">None this week.</div>`}</div>
    <div class="card"><h2>Photographed<span>${done.length}</span></h2>${done.length ? `<div class="list">${done.map(row).join("")}</div>` : `<div class="empty">None yet.</div>`}</div>
    <div class="card"><h2>Address list<span>Tour ${cnt("TUA")} · Flyer ${cnt("FLY")} <button class="btn sm" id="fp-add">+ Add</button></span></h2>
      <h3>Tour</h3><div class="list">${list("TUA")}</div><h3>Flyer</h3><div class="list">${list("FLY")}</div></div>`;
}

export function wireFarm() {
  $("#fp-wk")?.addEventListener("change", e => { st.week = e.target.value; render(true); });
  $("#fp-add")?.addEventListener("click", () => edit(null));
  $$("[data-fpedit]").forEach(el => el.onclick = () => edit(+el.dataset.fpedit));
  $$("[data-fpview]").forEach(b => b.onclick = async () => { const d = st.drops.find(x => x.id === +b.dataset.fpview); const { data } = await sb.storage.from("runsheets").createSignedUrl(d.photo, 3600);
    sheet(`<h3>${esc(addr(byId(d.paper_id) || {}))}</h3>${data ? `<a href="${data.signedUrl}" target="_blank" rel="noopener"><img src="${data.signedUrl}" alt="farm paper photo" style="width:100%;max-width:520px;border-radius:8px"></a>` : `<p class="meta">Photo not found (photos are kept 6 weeks).</p>`}`); });
  $$("[data-fpreopen]").forEach(b => b.onclick = async () => { const { error } = await sb.rpc("farm_drop_reopen", { p_drop: +b.dataset.fpreopen }); if (error) return toast(error.message, "err"); toast("Back on the list", "ok"); load(); });
}

function edit(id) {
  const p = id ? byId(id) : { run: "TUA", stage: null, seq: 0, number: "", street: "", size: "", check_note: "", active: true };
  sheet(`<h3>${id ? "Edit address" : "Add farm paper address"}</h3><form class="frm" id="fpf">
    <label class="f">Run<select class="in" id="fp-run">${opt([["TUA", "Tour"], ["FLY", "Flyer"]], p.run)}</select></label>
    <label class="f">Stage<input class="in" id="fp-stage" inputmode="numeric" value="${p.stage ?? ""}"></label>
    <label class="f">Number<input class="in" id="fp-num" required value="${esc(p.number)}" placeholder="e.g. 61 or 319 & 320"></label>
    <label class="f">Street<input class="in" id="fp-st" required value="${esc(p.street)}" placeholder="e.g. Allanton Rd"></label>
    <label class="f">Size<input class="in" id="fp-size" value="${esc(p.size || "")}" placeholder="Small / Large / Cluster"></label>
    <label class="f">Order on run<input class="in" id="fp-seq" inputmode="numeric" value="${p.seq ?? 0}"></label>
    <label class="f full">Note<input class="in" id="fp-chk" value="${esc(p.check_note || "")}" placeholder="Anything to check (clear it once confirmed)"></label>
    <label class="f full"><span><input type="checkbox" id="fp-act" ${p.active ? "checked" : ""}> On the list (untick to pause it)</span></label>
    <button class="btn full" type="submit">Save</button>${id ? `<button class="btn full crit" type="button" id="fp-del">Delete address</button>` : ""}</form>`, (bg, close) => {
    bg.querySelector("#fpf").onsubmit = async e => { e.preventDefault(); const v = s => bg.querySelector(s).value.trim();
      const row = { run: v("#fp-run"), stage: v("#fp-stage") ? +v("#fp-stage") : null, seq: +v("#fp-seq") || 0, number: v("#fp-num"), street: v("#fp-st"), size: v("#fp-size") || null, check_note: v("#fp-chk") || null, active: bg.querySelector("#fp-act").checked };
      if (!row.number || !row.street) return toast("Number and street are needed", "err");
      const { error } = id ? await sb.from("farm_papers").update(row).eq("id", id) : await sb.from("farm_papers").insert(row);
      if (error) return toast(error.message, "err"); close(); toast("Saved ✓", "ok"); load(); };
    bg.querySelector("#fp-del")?.addEventListener("click", async e => { const b = e.currentTarget; if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = "Tap again to delete (its photo history goes too)"; return; }
      const { error } = await sb.from("farm_papers").delete().eq("id", id); if (error) return toast(error.message, "err"); close(); toast("Deleted", "ok"); load(); });
  });
}
