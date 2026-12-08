// Page d'écoute publique : liste des morceaux rendus visibles par le groupe, et notes en étoiles des auditeurs.
// Aucun accès au reste de l'app : seuls les enregistrements marqués « public » sont lus, et seules les notes sont écrites.
import { createClient } from 'npm:@supabase/supabase-js@2';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const BUCKET = 'media';
const URL_TTL = 6 * 3600; // liens d'écoute valables 6 h

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const VOTER = /^[A-Za-z0-9_-]{8,64}$/;

async function list(voter: string | null) {
  const [{ data: settings }, { data: audios, error }] = await Promise.all([
    db.from('settings').select('band_name').eq('id', 1).maybeSingle(),
    db.from('song_audio').select('id, title, path, created_at, peaks, songs!song_audio_song_id_fkey(title, cover_path)')
      .eq('public', true).order('created_at', { ascending: false }),
  ]);
  if (error) throw error;
  const rows = audios || [];
  const paths = [...new Set(rows.flatMap((a: any) => [a.path, a.songs?.cover_path]).filter(Boolean))] as string[];
  const signed: Record<string, string> = {};
  if (paths.length) {
    const { data } = await db.storage.from(BUCKET).createSignedUrls(paths, URL_TTL);
    (data || []).forEach((s: any) => { if (s.signedUrl) signed[s.path] = s.signedUrl; });
  }
  let mine: Record<string, number> = {};
  if (voter && rows.length) {
    const { data } = await db.from('public_ratings').select('audio_id, stars').eq('voter', voter).in('audio_id', rows.map((a: any) => a.id));
    mine = Object.fromEntries((data || []).map((r: any) => [r.audio_id, r.stars]));
  }
  return json({
    band: settings?.band_name || '',
    tracks: rows.filter((a: any) => signed[a.path]).map((a: any) => ({
      id: a.id,
      title: a.songs?.title || '',
      version: a.title || '',
      url: signed[a.path],
      cover: a.songs?.cover_path ? signed[a.songs.cover_path] || null : null,
      peaks: Array.isArray(a.peaks) ? a.peaks : null,
      stars: mine[a.id] || 0,
    })),
  });
}

async function rate(p: Record<string, unknown>) {
  const audio = String(p.audio_id || ''), voter = String(p.voter || ''), stars = Number(p.stars);
  if (!VOTER.test(voter) || !/^[0-9a-f-]{36}$/i.test(audio) || !Number.isInteger(stars) || stars < 0 || stars > 5) return json({ error: 'requête invalide' }, 400);
  // Seuls les morceaux visibles peuvent être notés
  const { data: a } = await db.from('song_audio').select('id').eq('id', audio).eq('public', true).maybeSingle();
  if (!a) return json({ error: 'morceau indisponible' }, 404);
  if (stars === 0) await db.from('public_ratings').delete().eq('audio_id', audio).eq('voter', voter);
  else {
    const { error } = await db.from('public_ratings').upsert({ audio_id: audio, voter, stars, updated_at: new Date().toISOString() }, { onConflict: 'audio_id,voter' });
    if (error) throw error;
  }
  return json({ ok: true });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'méthode' }, 405);
  try {
    const p = await req.json().catch(() => ({}));
    if (p.action === 'rate') return await rate(p);
    const voter = VOTER.test(String(p.voter || '')) ? String(p.voter) : null;
    return await list(voter);
  } catch (e) {
    console.log('erreur', String(e));
    return json({ error: 'erreur serveur' }, 500);
  }
});
