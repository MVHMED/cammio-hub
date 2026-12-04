import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
const b64 = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b)));
const p2 = (x: number) => String(x).padStart(2, "0");
const tc = (s: unknown) => { const n = Number(s); if (!isFinite(n) || n < 0 || s === null || s === undefined || s === "") return ""; const t = Math.floor(n); return `${p2(Math.floor(t / 60))}:${p2(t % 60)}`; };
const strip = (s: unknown) => String(s ?? "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const reply = (msg: string, status = 200) => new Response(msg, { status });

async function hmacOk(secret: string, ts: string, raw: string, sig: string) {
  if (!sig) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const got = sig.replace(/^sha256=/i, "").trim();
  for (const msg of [`${ts}.${raw}`, raw]) {
    const mac = await crypto.subtle.sign("HMAC", key, enc.encode(msg));
    if (got.toLowerCase() === hex(mac) || got === b64(mac)) return true;
  }
  return false;
}

async function notify(kind: string, video: any, actor: string | null, actorRole: string, params: Record<string, unknown>, toEditor: boolean) {
  const { data: p } = await sb.from("projects").select("id, editor").eq("id", video.project).single();
  const { data: pe } = await sb.from("project_editors").select("editor").eq("project", video.project);
  const { data: admins } = await sb.from("profiles").select("id").eq("role", "admin");
  const { data: ev } = await sb.from("events").insert({ kind, project: video.project, video: video.id, actor, actor_role: actorRole, params, visibility: "internal" }).select("id").single();
  const to = new Set<string>((admins || []).map((a: any) => a.id));
  if (toEditor) { if (video.editor) to.add(video.editor); else { if (p?.editor) to.add(p.editor); (pe || []).forEach((x: any) => to.add(x.editor)); } }
  if (actor) to.delete(actor);
  if (ev && to.size) await sb.from("notifs").insert([...to].map(u => ({ user_id: u, event_id: ev.id, ar: "", en: "", ref: "v:" + video.id })));
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return reply("ok");
  const token = new URL(req.url).searchParams.get("k") || "";
  const raw = await req.text();
  const { data: link } = await sb.from("krock_links").select("*").eq("token", token).maybeSingle();
  if (!link) return reply("unknown", 401);
  let body: any = {};
  try { body = JSON.parse(raw); } catch { body = { raw }; }
  const log = async (result: string) => { await sb.from("krock_hooks").insert({ token, body, result }); };

  if (link.secret) {
    const ok = await hmacOk(link.secret, req.headers.get("x-webhook-timestamp") || "", raw, req.headers.get("x-webhook-signature") || "");
    if (!ok) { await log("bad signature"); return reply("bad signature", 401); }
  }

  const evt = String(body.event || body.type || body.action || body.eventType || body.event_type || "").toLowerCase();
  const c = body.commentData, m = body.mediaData, pj = body.projectData;
  const name = String(m?.originalName || "").replace(/\.[a-z0-9]{2,4}$/i, "");
  const vm = name.match(/(\d{1,3})\s*[._\-]\s*(\d{1,2})(?!\d)/);
  if (!vm) { await log(`skip: no version in name "${name}" (${evt})`); return reply("skip"); }
  const n = parseInt(vm[1], 10), round = parseInt(vm[2], 10);

  const { data: me } = await sb.from("profiles").select("id, role").eq("id", link.user_id).single();
  let { data: projects } = await sb.from("projects").select("id, title, editor").eq("status", "active");
  if (me?.role === "editor") {
    const { data: mine } = await sb.from("project_editors").select("project").eq("editor", me.id);
    const ids = new Set((mine || []).map((x: any) => x.project));
    projects = (projects || []).filter((p: any) => p.editor === me.id || ids.has(p.id));
  }
  if (!projects?.length) { await log("skip: no projects"); return reply("skip"); }
  const title = String(pj?.title || "").trim().toLowerCase();
  let cands = projects.filter((p: any) => title && p.title.trim().toLowerCase() === title);
  if (!cands.length) cands = projects;
  const { data: vids } = await sb.from("videos").select("id, project, n, round, editor").in("project", cands.map((p: any) => p.id)).eq("n", n);
  if (!vids || vids.length !== 1) { await log(`skip: ${vids?.length || 0} videos match reel ${n}`); return reply("skip"); }
  const video = vids[0];
  const proj = projects.find((p: any) => p.id === video.project);

  if (c) {
    const ext = "k:" + c.id;
    if (evt.includes("delete")) { await sb.from("video_notes").delete().eq("ext_id", ext); await log(`deleted note ${ext}`); return reply("ok"); }
    const text = strip(c.text);
    if (!text) { await log("skip: empty comment"); return reply("skip"); }
    const author = typeof c.author === "object" ? strip(c.author?.name) : strip(c.author);
    const row = { cue: text, tc: tc(c.timestamp), visual: round ? `${p2(n)}.${p2(round)}${author ? " · " + author : ""}` : author, done: !!c.isDone };
    const { data: old } = await sb.from("video_notes").select("id").eq("ext_id", ext).maybeSingle();
    if (old) { await sb.from("video_notes").update(row).eq("id", old.id); await log(`updated note ${ext}`); return reply("ok"); }
    const { data: last } = await sb.from("video_notes").select("sort").eq("video", video.id).order("sort", { ascending: false }).limit(1);
    await sb.from("video_notes").insert({ ...row, video: video.id, sfx: "", sort: ((last && last[0]?.sort) || 0) + 1, ext_id: ext, source: "krock", author: null });
    await notify("krock_note", video, null, "client", { text: text.slice(0, 80) }, true);
    await log(`added note to reel ${n}`);
    return reply("ok");
  }

  if (m && !evt.includes("delete") && !evt.includes("rename")) {
    const { data: dup } = await sb.from("deliveries").select("id").eq("video", video.id).eq("round", round).limit(1);
    if (dup && dup.length) { await log(`skip: delivery ${n}.${round} exists`); return reply("skip"); }
    const url = String(m.url || pj?.url || "");
    if (!url) { await log("skip: no url"); return reply("skip"); }
    const author = me?.role === "editor" ? me.id : (video.editor || proj?.editor);
    await sb.from("deliveries").insert({ video: video.id, round, link: url, note: "Krock", author, status: "pending" });
    await notify("draft_sent", video, author || null, "editor", { round }, false);
    await log(`delivery ${p2(n)}.${p2(round)} created`);
    return reply("ok");
  }
  await log(`skip: unhandled (${evt})`);
  return reply("skip");
});
