import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
let CFG: Record<string, string> | null = null;
async function cfg() {
  if (CFG) return CFG;
  const { data } = await sb.from("app_secrets").select("key, value");
  CFG = Object.fromEntries((data || []).map((r: any) => [r.key, r.value]));
  webpush.setVapidDetails("mailto:hub@cammio.app", CFG.vapid_public, CFG.vapid_private);
  return CFG;
}
const SITE = "https://mvhmed.github.io/cammio-hub/";

const ST = ["جديد", "اتستلم", "تحضير", "فيرست كات", "جرافيكس", "ساوند", "مراجعة", "اتسلّم"];
const EV: Record<string, string> = {
  stage_req: "{a} وصل لـ {stage} في {item}", stage_ok: "{item} بقى في مرحلة {stage}", stage_hold: "Cammio وقّف تحديث {stage} على {item}",
  draft_sent: "{a} سلّم {round} — {item}", draft_ok: "{round} من {item} جاهز للمراجعة", draft_hold: "Cammio وقّف {round} — {item}",
  notes_added: "{a} ضاف {n} نوتس على {item}", notes_all_done: "{a} خلّص كل النوتس على {item}", review_notes: "{a} بعت ملاحظات المراجعة على {item}",
  client_approved: "{a} اعتمد {item} نهائي ✓", revising: "{a} بدأ يعدّل {item}", ask_status: "{a} بيسأل: وصلت لفين في {item}؟",
  request_new: "{a} بعت طلب جديد: {item}", assigned: "بدأ الشغل على {item}", project_new: "مشروع جديد: {item}", member_added: "اتضفت على مشروع {item}",
  task_new: "مهمة جديدة: {item}", task_stage: "{a} وصل لـ {stage} في {item}", task_delivered: "{a} سلّم: {item}",
  task_ping: "Cammio بيسأل: وصلت لفين في {item}؟", checkin: "{a} عمل تشييك ({n} تحديث)", admin_note: "Cammio: {text}", krock_note: "كومنت جديد من Krock على {item}: {text}",
};
const p2 = (x: number) => String(x || 0).padStart(2, "0");

Deno.serve(async (req) => {
  const c = await cfg();
  if (!c.hook_secret || req.headers.get("x-hook-secret") !== c.hook_secret) return new Response("no", { status: 401 });
  const { notif_id } = await req.json();
  const { data: n } = await sb.from("notifs").select("*").eq("id", notif_id).single();
  if (!n) return new Response("missing", { status: 404 });
  const { data: subs } = await sb.from("push_subs").select("*").eq("user_id", n.user_id);
  if (!subs || !subs.length) return new Response("nosubs");
  const { data: rcpt } = await sb.from("profiles").select("role").eq("id", n.user_id).single();
  let body = n.ar || "";
  if (n.event_id) {
    const { data: e } = await sb.from("events").select("*").eq("id", n.event_id).single();
    if (e) {
      let item = "";
      let vid: any = null;
      if (e.video) { const { data: v } = await sb.from("videos").select("n, project").eq("id", e.video).single(); vid = v; }
      const pid = e.project || (vid && vid.project);
      const { data: p } = pid ? await sb.from("projects").select("title, type").eq("id", pid).single() : { data: null };
      if (vid) item = `${p ? p.title + " · " : ""}${p && p.type === "tLong" ? "فيديو" : "ريل"} ${vid.n}`;
      else if (e.task) { const { data: t } = await sb.from("tasks").select("title").eq("id", e.task).single(); item = t ? t.title : "مهمة"; }
      else if (p) item = p.title;
      let actor = "Cammio";
      if (e.actor_role !== "admin") {
        if (rcpt && rcpt.role === "client" && e.actor_role === "editor") actor = "الإديتور";
        else { const { data: a } = await sb.from("profiles").select("name, username").eq("id", e.actor).single(); actor = a ? (a.name || a.username) : ""; }
      }
      const pr = e.params || {};
      const stage = typeof pr.stage === "number" ? ST[pr.stage] : (pr.stage || "");
      const round = pr.round ? (vid ? `${p2(vid.n)}.${p2(pr.round)}` : String(pr.round)) : "";
      body = (EV[e.kind] || e.kind).replace("{a}", actor).replace("{item}", item).replace("{stage}", stage).replace("{round}", round).replace("{n}", String(pr.n || "")).replace("{text}", pr.text || "");
    }
  }
  const payload = JSON.stringify({ title: "Cammio Studio", body, url: SITE + (n.ref ? "#" + n.ref : ""), tag: n.ref || String(n.id) });
  await Promise.all(subs.map(async (s: any) => {
    try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 86400, urgency: "high" }); }
    catch (err: any) { if (err && (err.statusCode === 404 || err.statusCode === 410)) await sb.from("push_subs").delete().eq("id", s.id); }
  }));
  return new Response("ok");
});
