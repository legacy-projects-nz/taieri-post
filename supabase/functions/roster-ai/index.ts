// roster-ai: the "Ask Claude" box on the Run Board (owner only).
// The portal sends a plain-English instruction plus the roster context it already has loaded (runs, drivers, vans,
// add-ons, shifts, leave). Claude answers with a list of proposed slot changes. Nothing is written here: the portal shows
// the changes as a preview and only saves them (as the signed-in owner, through RLS) when Jeremy taps Apply.
// Key: edge function secret ANTHROPIC_API_KEY (same one mailcount uses), or app_secrets.anthropic_api_key. Model: app_secrets.anthropic_model.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const admin = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" } });

const RULES = `Taieri Post roster rules:
- A shift is one slot on one run on one day: {day, run, slot}. Most runs have 1 slot; some have more. Run "BU" is back-up / on-call.
- Pat, Jack and Pete never do back-up or standby: never put them on BU or suggest them as cover.
- Jeremy, James S (JA), Jack (CH), Pat, Peter and "Other" are never listed as back-up.
- Drivers who finish early (morning-only) can cover in the afternoon. James M usually starts late, so he can start early to cover Outram township (RAM) or TUA.
- Of the three NZ Post rural runs (Flyer, TUA, RAM/Outram township), two can be shuffled later in the day but one has to start early.
- Don't double-book a driver on overlapping times on the same day (back-up doesn't count) unless told to.
- No van on two overlapping shifts on the same day.
- No runs on public holidays.
- Prefer drivers marked as skilled on a run. Drivers on approved leave that day can't be rostered.
- When someone is off sick, use the "sick" list (it records the sick day) and either clear their shifts or put the cover driver in.
- "trainee" is the second person in the van. trainee_kind "second" means a second driver (not training); otherwise it's a trainee.
- Only change what the instruction asks for. Keep existing van, times, add-ons, trainee and note unless told to change them.`;

const TOOL = {
  name: "propose_roster_changes",
  description: "Propose the roster changes that carry out the instruction. Nothing is saved until the owner approves.",
  input_schema: {
    type: "object",
    properties: {
      summary: { type: "string", description: "One or two short sentences saying what will change, in plain NZ English." },
      changes: {
        type: "array",
        items: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["set", "clear"], description: "set = create or update the slot; clear = remove the shift from the slot" },
            day: { type: "string", description: "YYYY-MM-DD" },
            run: { type: "string", description: "run code" },
            slot: { type: "integer", description: "slot number, usually 1" },
            driver: { type: ["string", "null"], description: "person id (set only)" },
            van: { type: ["string", "null"], description: "van plate" },
            start_at: { type: ["string", "null"], description: "HH:MM 24h" },
            end_at: { type: ["string", "null"], description: "HH:MM 24h" },
            addons: { type: "array", items: { type: "string" }, description: "add-on ids (full list for the shift)" },
            trainee: { type: ["string", "null"], description: "person id riding along (trainee or second driver)" },
            trainee_kind: { type: "string", enum: ["trainee", "second"], description: "second = two drivers in one van, not training" },
            note: { type: ["string", "null"] },
          },
          required: ["action", "day", "run", "slot"],
        },
      },
      sick: { type: "array", items: { type: "object", properties: { driver: { type: "string" }, day: { type: "string" } }, required: ["driver", "day"] }, description: "Drivers to mark off sick for the day" },
      warnings: { type: "array", items: { type: "string" }, description: "Anything the owner should check: clashes, unskilled driver, rules bent, ambiguity" },
      question: { type: ["string", "null"], description: "If the instruction is too unclear to act on, ask one short question and leave changes empty." },
    },
    required: ["summary", "changes"],
  },
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return json({ ok: true });
  const auth = req.headers.get("Authorization") || "";
  const user = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const sb = admin();
  const { data: cs } = await sb.from("app_secrets").select("value").eq("key", "cron_secret").maybeSingle();
  const server = !!cs?.value && req.headers.get("x-cron-secret") === cs.value;   // health check from the server
  if (!server) {
    const { data: who } = await user.auth.getUser(); if (!who?.user) return json({ error: "Sign in first" }, 401);
    const { data: pid } = await sb.rpc("person_for_user", { p_uid: who.user.id });
    const { data: caller } = pid ? await sb.from("people").select("id,name,role").eq("id", pid).maybeSingle() : { data: null };
    if (caller?.role !== "owner") return json({ error: "Only the owner can use Ask Claude" }, 403);
  }

  const body = await req.json().catch(() => ({}));
  const text = String(body.text || "").trim().slice(0, 2000); if (!text) return json({ error: "Type what you want changed" }, 400);
  const { data: sec } = await sb.from("app_secrets").select("key,value").in("key", ["anthropic_api_key", "anthropic_model"]);
  const S = Object.fromEntries((sec || []).map(r => [r.key, r.value]));
  const key = Deno.env.get("ANTHROPIC_API_KEY") || S.anthropic_api_key;
  if (!key) return json({ error: "Claude isn't set up yet: no Anthropic API key found." }, 500);
  const model = S.anthropic_model || Deno.env.get("ANTHROPIC_MODEL") || "claude-sonnet-5-5";

  const ctx = body.ctx || {};
  const prompt = `Today is ${ctx.today} (${ctx.todayName}). The Run Board is showing ${ctx.view === "day" ? `the day ${ctx.focus}` : `the week starting ${ctx.week}`}.
Instruction from Jeremy (owner): """${text}"""

Context (JSON):
${JSON.stringify({ runs: ctx.runs, drivers: ctx.drivers, vans: ctx.vans, addons: ctx.addons, holidays: ctx.holidays, shifts: ctx.shifts, leave: ctx.leave }).slice(0, 180000)}

Work out the day(s) from the instruction relative to the date shown (e.g. "Tue" = the Tuesday of the week on screen; "tomorrow" = the day after today). Use ids/codes/plates exactly as in the context. Call propose_roster_changes.`;

  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model, max_tokens: 4000, system: RULES, tools: [TOOL], tool_choice: { type: "auto" }, messages: [{ role: "user", content: prompt }] }),
  });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) { console.error("anthropic", r.status, JSON.stringify(out).slice(0, 800)); return json({ error: `Claude error: ${out?.error?.message || r.status}` }, 502); }
  const use = (out.content || []).find((c: any) => c.type === "tool_use");
  if (!use) { const txt = (out.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join(" ").trim(); return json({ ok: true, summary: "", changes: [], question: txt || "Claude didn't return any changes — try wording it differently." }); }
  return json({ ok: true, ...use.input, usage: out.usage });
});
