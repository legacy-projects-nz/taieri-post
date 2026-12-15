// evening: (1) AI photo check — every task photo (runsheet, mail trays, trays back, bay/van, key, mail left) and farm paper
// photo taken today is checked with Claude vision: does it actually show what the task asks for? Results in photo_checks.
// pg_cron calls this every 15 min; each call checks up to 15 new photos.
// (2) at/after 6pm NZ, once a day: an email to each driver with anything not done or not done properly today
// (no SOD, no EOD, add-ons not ticked, photos that failed the check, farm papers left), with the reminder to tell Jeremy
// straight away (with a screenshot) when the app isn't working. Jeremy gets a copy listing who was emailed.
// Starts Mon 21 Dec 2026. Body (optional): { day, dry: true, force: true, check_only: true, email_only: true }
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const START = "2026-12-21";
const SEND_AT = 18 * 60;
const TZ = "Pacific/Auckland";
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const fmt = new Intl.DateTimeFormat("en-NZ", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
function nz(d = new Date()) { const p: Record<string, string> = {}; for (const x of fmt.formatToParts(d)) p[x.type] = x.value; return { date: `${p.year}-${p.month}-${p.day}`, min: (+p.hour) * 60 + (+p.minute) }; }
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const label = (iso: string) => { const d = new Date(iso + "T12:00:00Z"); return `${DAYS[(d.getUTCDay() + 6) % 7]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };
const first = (n?: string) => String(n || "").split(" ")[0];
function b64(buf: ArrayBuffer) { let s = ""; const b = new Uint8Array(buf); for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); }

// what each photo should show
const EXPECT: Record<string, [string, string]> = {
  tw_twrunsheet: ["Runsheet photo", "a paper runsheet / delivery list for the run (a printed sheet with addresses or a list, usually with ticks or writing on it)"],
  tw_mailtrays: ["Mail tray photo", "mail trays or a sorting frame of pigeonhole slots for letters (with or without mail in them)"],
  tw_lawtrays: ["Mail tray photo", "mail trays or a sorting frame of pigeonhole slots for letters (with or without mail in them)"],
  tw_traysback: ["Trays back photo", "mail trays (plastic postal trays or crates) returned or stacked back at the depot"],
  tw_baynext: ["Bay/Van photo", "either a depot bay / shelf / cage area (empty, or with parcels or trays left for the next run) or a delivery van (inside or outside)"],
  key_photo: ["Key photo", "a vehicle key in the place it was left (a drawer, a vehicle, a key box, a bag or similar)"],
  mail_left: ["Mail left photo", "undelivered mail, usually in a box or tray (an empty box or tray is fine)"],
  farm: ["Farm paper photo", "a newspaper / farm paper put in, on or at a rural letterbox or mailbox"],
};
// what the driver should do when that photo fails the check
const FIX: Record<string, string> = {
  tw_twrunsheet: "photograph the whole completed runsheet, flat and in focus, before your EOD",
  tw_mailtrays: "photograph the mail trays front-on so every slot shows, before you head out",
  tw_lawtrays: "photograph the mail trays front-on so every slot shows, before you head out",
  tw_traysback: "photograph the empty trays stacked back at the depot when you return",
  tw_baynext: "take one clear photo of your bay (with anything left for next) and one of your van",
  key_photo: "photograph the key where you left it, with the key clearly in shot",
  mail_left: "photograph the undelivered mail in its box or tray (an empty box is fine if there's none)",
  farm: "photograph the farm paper in the letterbox at each address",
};
const PROMPT = (name: string, want: string) => `A courier driver took this photo as evidence for the task "${name}". It should show ${want}.
Decide whether the photo genuinely shows that. Be fair: phone photos are often dim, angled or partly blurred, and that's fine if the subject can still be made out.
Fail it only when it clearly isn't evidence: the wrong subject, black/blank, too blurred to tell, a pocket or floor shot, a screenshot, or an old photo of something else.
Reply with JSON only: {"ok": true|false, "reason": "<at most 12 words, said plainly to the driver if it failed>"}`;

async function checkPhotos(sb: any, day: string, key: string, model: string, limit = 15) {
  const shifts = (await sb.from("shifts").select("id, driver, run, task_photos, runsheet_photos, day").eq("day", day)).data || [];
  const farm = (await sb.from("farm_drops").select("id, shift_id, driver, photo, done_at").eq("status", "done").not("photo", "is", null)
    .gte("done_at", new Date(day + "T00:00:00+13:00").toISOString()).lt("done_at", new Date(day + "T23:59:59+13:00").toISOString())).data || [];
  const want: { path: string; shift_id: string; driver: string; task: string }[] = [];
  for (const s of shifts) { const seen = new Set<string>();
    for (const [k, L] of Object.entries(s.task_photos || {}) as [string, string[]][]) for (const p of L || []) if (!seen.has(p)) { seen.add(p); want.push({ path: p, shift_id: s.id, driver: s.driver, task: k }); }
    for (const p of s.runsheet_photos || []) if (!seen.has(p)) { seen.add(p); want.push({ path: p, shift_id: s.id, driver: s.driver, task: "tw_twrunsheet" }); } }
  for (const d of farm) want.push({ path: d.photo, shift_id: d.shift_id, driver: d.driver, task: "farm" });
  if (!want.length) return { checked: 0, left: 0 };
  const done = new Set(((await sb.from("photo_checks").select("path").in("path", want.map(w => w.path))).data || []).map((r: any) => r.path));
  const todo = want.filter(w => !done.has(w.path)); let n = 0;
  for (const w of todo.slice(0, limit)) {
    const [name, desc] = EXPECT[w.task] || [w.task, `evidence for the task "${w.task}"`];
    let ok: boolean | null = null, reason = "";
    const { data: f } = await sb.storage.from("runsheets").download(w.path);
    if (!f) { ok = false; reason = "photo file missing"; }
    else {
      const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model, max_tokens: 120, messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: f.type?.startsWith("image/") ? f.type : "image/jpeg", data: b64(await f.arrayBuffer()) } }, { type: "text", text: PROMPT(name, desc) }] }] }) });
      const out = await r.json().catch(() => null);
      if (!r.ok) { console.error("check failed", w.path, out?.error?.message || r.status); continue; }   // try again next call
      const txt = (out?.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
      try { const j = JSON.parse(txt.match(/\{[\s\S]*\}/)?.[0] || "{}"); ok = j.ok !== false; reason = String(j.reason || "").slice(0, 160); } catch { ok = true; reason = "couldn't read the check"; }
    }
    await sb.from("photo_checks").upsert({ path: w.path, day, shift_id: w.shift_id, driver: w.driver, task: w.task, ok, reason, model, checked_at: new Date().toISOString() });
    n++;
  }
  return { checked: n, left: Math.max(0, todo.length - n) };
}

async function emails(sb: any, day: string, dry: boolean) {
  const [shifts, people, addons, checks, leave, marks] = await Promise.all([
    sb.from("shifts").select("*").eq("day", day).not("driver", "is", null).then((r: any) => r.data || []),
    sb.from("people").select("id, name, email, role, active").then((r: any) => r.data || []),
    sb.from("addons").select("id, name").then((r: any) => r.data || []),
    sb.from("photo_checks").select("*").eq("day", day).eq("ok", false).then((r: any) => r.data || []),
    sb.from("leave_requests").select("driver, date_from, date_to, part").eq("status", "approved").lte("date_from", day).gte("date_to", day).then((r: any) => r.data || []),
    sb.from("marks").select("key, status").like("key", "add|%").then((r: any) => r.data || []),
  ]);
  const ids = shifts.map((s: any) => s.id);
  const [sods, eods] = ids.length ? await Promise.all([sb.from("sod").select("shift_id, driver").in("shift_id", ids).then((r: any) => r.data || []), sb.from("eod").select("shift_id").in("shift_id", ids).then((r: any) => r.data || [])]) : [[], []];
  const an = (k: string) => (EXPECT[k]?.[0]) || addons.find((a: any) => a.id === k)?.name || k;
  const P = Object.fromEntries(people.map((p: any) => [p.id, p])); const now = nz();
  const markOf = Object.fromEntries(marks.map((m: any) => [m.key, m.status]));
  const out: any[] = [];
  const drivers = [...new Set(shifts.filter((s: any) => s.run !== "BU").map((s: any) => s.driver))] as string[];
  for (const d of drivers) {
    const p = P[d]; if (!p || p.role === "owner" || !p.active) continue;
    if (leave.some((l: any) => l.driver === d && !l.part)) continue;
    const mine = shifts.filter((s: any) => s.driver === d && s.run !== "BU");
    const L: string[] = [];
    if (!sods.some((x: any) => mine.some((s: any) => s.id === x.shift_id))) L.push("No SOD sent today. → Fix: send your SOD in the app before you start, every shift.");
    for (const s of mine) {
      const sort = /^SUP/.test(s.run);
      const endMin = s.end_at ? (+s.end_at.slice(0, 2)) * 60 + (+s.end_at.slice(3, 5)) : null;
      if (!sort && !eods.some((e: any) => e.shift_id === s.id) && (endMin == null || endMin <= now.min || day < now.date)) L.push(`${s.run}: no EOD sent. → Fix: send it in the app tonight (it can still go in tomorrow morning).`);
      const todo = (s.addons || []).filter((a: string) => !(s.done || {})[a] && !["ok", "late", "miss", "exc"].includes(markOf[`add|${s.id}|${a}`]));
      if (todo.length) L.push(`${s.run}: not ticked off — ${todo.map(an).join(", ")}. → Fix: tick each task off in the app as you do it. If it was done, reply and say so.`);
      for (const c of checks.filter((c: any) => c.shift_id === s.id)) L.push(`${s.run}: ${an(c.task)} doesn't look right${c.reason ? ` (${c.reason.replace(/\.$/, "")})` : ""}. → Fix: ${FIX[c.task] || "retake it so it clearly shows what the task asks for"}.`);
      if (["TUA", "FLY"].includes(s.run) && day >= START) {
        const { data: f } = await sb.rpc("farm_left_count", { p_shift: s.id }); if (f > 0) L.push(`${s.run === "TUA" ? "Tour" : "Flyer"}: ${f} farm paper${f === 1 ? "" : "s"} still not photographed. → Fix: they're on your next run; photograph each paper in its letterbox.`);
      }
    }
    if (L.length) out.push({ id: d, name: p.name, email: p.email, lines: [...new Set(L)] });
  }
  const sec: Record<string, string> = {}; for (const r of (await sb.from("app_secrets").select("key,value")).data || []) sec[r.key] = r.value;
  const { data: st } = await sb.from("settings").select("value").eq("key", "links").maybeSingle();
  const from = st?.value?.email_from || sec.email_from || "Taieri Post <onboarding@resend.dev>"; const rk = Deno.env.get("RESEND_API_KEY") || sec.resend_api_key;
  const send = async (to: string, subject: string, html: string) => { if (dry || !rk) return { skipped: true };
    const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${rk}`, "Content-Type": "application/json" }, body: JSON.stringify({ from, to: [to], subject, html }) }); return r.json().catch(() => ({})); };
  const wrap = (b: string) => `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#111;max-width:620px">${b}<p style="color:#777;font-size:12px;margin-top:24px">Taieri Post · automatic email from the driver system.</p></div>`;
  const REMIND = `<p style="background:#fff7e6;border-left:4px solid #e8a400;padding:8px 10px"><b>Reminder:</b> if the app isn't working or won't let you do something, that's not a reason to skip it. Part of your job is to message Jeremy straight away and send a screenshot of what the app is showing, so it can be fixed.</p>`;
  for (const o of out) {
    const html = wrap(`<p>Hi ${esc(first(o.name))},</p><p>From today (${esc(label(day))}), these weren't done or weren't done properly:</p><ul>${o.lines.map((l: string) => `<li style="margin-bottom:6px">${esc(l).replace(" → Fix: ", "<br><b>Fix:</b> ")}</li>`).join("")}</ul><p>Please do the fixes above. If any of it is wrong, reply and say why.</p>${REMIND}`);
    o.sent = o.email ? await send(o.email, `[Taieri Post] To fix from ${label(day)}`, html) : { skipped: "no email" };
  }
  const { data: owner } = await sb.from("people").select("email").eq("role", "owner").limit(1).maybeSingle();
  const sum = wrap(`<p><b>Evening check – ${esc(label(day))}</b><br>${out.length ? `${out.length} driver${out.length === 1 ? "" : "s"} emailed:` : "Nothing to chase today — no driver emails sent."}</p>${out.map(o => `<p><b>${esc(o.name)}</b>${o.email ? "" : " <span style=\"color:#c00\">(no email on file — not sent)</span>"}<br>${o.lines.map((l: string) => esc(l)).join("<br>")}</p>`).join("")}`);
  await send(owner?.email || "jeremy@lpnz.co.nz", `[Taieri Post] Evening check – ${label(day)}${out.length ? ` · ${out.length} emailed` : ""}`, sum);
  return out.map(o => ({ driver: o.id, lines: o.lines, sent: !!o.email }));
}

Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const sec: Record<string, string> = {}; for (const r of (await sb.from("app_secrets").select("key,value")).data || []) sec[r.key] = r.value;
  if (!sec.cron_secret || req.headers.get("x-cron-secret") !== sec.cron_secret) return json({ error: "nope" }, 401);
  const body = await req.json().catch(() => ({})); const now = nz(); const day = body.day || now.date;
  if (day < START && !body.force) return json({ ok: true, wait: `starts ${START}` });
  const res: any = { day };
  const key = Deno.env.get("ANTHROPIC_API_KEY") || sec.anthropic_api_key;
  const model = Deno.env.get("ANTHROPIC_PHOTO_MODEL") || sec.photo_check_model || "claude-haiku-5-5";
  if (!body.email_only) res.photos = key ? await checkPhotos(sb, day, key, model) : { error: "no_key" };
  if (!body.check_only && (body.day || now.min >= SEND_AT)) {
    const lk = `evening|${day}`;
    const { data: sent } = await sb.from("report_log").select("sent_at").eq("key", lk).maybeSingle();
    if (sent && !body.force && !body.dry) res.email = "already sent";
    else if (key && res.photos?.left > 0 && !body.force) res.email = "waiting for photo checks to finish";
    else { res.email = await emails(sb, day, !!body.dry); if (!body.dry) await sb.from("report_log").upsert({ key: lk, sent_at: new Date().toISOString(), sent_to: "drivers", detail: { drivers: res.email.length } }); }
  }
  return json({ ok: true, ...res });
});
