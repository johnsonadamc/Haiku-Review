import { NextRequest, NextResponse } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import { THREAD_TYPES, SEED_POSTS } from '@/lib/seed-data';
import { createClient } from '@/lib/supabase/server';
import { rateLimit } from '@/lib/rate-limit';

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 0 });

const MAX_POOL = 60;     // hard cap on how many haikus ever reach the model
const MAX_LINE = 120;    // defensive truncation per line
const TIMEOUT_MS = 2000;

type PoolItem = {
  id: string | number;
  place_id?: string;
  line_1?: string;
  line_2?: string;
  line_3?: string;
  lines?: string[];                 // seed-data shape
  author?: string;
  created_at?: string;
  places?: { name?: string; city?: string } | null;
  place?: string;                   // seed-data shape
  city?: string;                    // seed-data shape
};

/** One haiku per place_id — the most recent by created_at. Mirrors the client. */
function mostRecentPerPlace(haikus: PoolItem[]): PoolItem[] {
  const map = new Map<string, PoolItem>();
  for (const h of haikus) {
    const key = String(h.place_id ?? h.id);
    const existing = map.get(key);
    if (!existing || (h.created_at || '') > (existing.created_at || '')) {
      map.set(key, h);
    }
  }
  return Array.from(map.values());
}

export async function POST(req: NextRequest) {
  // The journey is the public homepage experience, so it cannot require auth —
  // but it drives a paid model call, so rate-limit it per IP.
  const allowed = await rateLimit(req, 'journey', 20, 60);
  if (!allowed) {
    return NextResponse.json({ error: 'Too many requests.' }, { status: 429 });
  }

  // We only read placeName from the client now, so refuse oversized bodies early.
  const len = Number(req.headers.get('content-length') || 0);
  if (len > 200_000) {
    return NextResponse.json({ error: 'Payload too large.' }, { status: 413 });
  }

  // Accept only placeName from the client. The haiku pool is read server-side —
  // the client no longer supplies the (unbounded) content that reaches the model.
  let placeName = '';
  try {
    const body = await req.json();
    placeName = typeof body?.placeName === 'string' ? body.placeName.slice(0, 200) : '';
  } catch {
    // no body is fine — placeName is optional
  }

  // Build the pool from the database (seed only when genuinely empty).
  let pool: PoolItem[] = [];
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from('haikus')
      .select('id, place_id, author, line_1, line_2, line_3, created_at, places(name, city)')
      .order('created_at', { ascending: true });
    if (error) throw error;
    pool = (data as PoolItem[] | null) ?? [];
  } catch (e) {
    console.error('[api/journey] pool read failed, using seed:', e);
    pool = [];
  }
  if (pool.length === 0) pool = SEED_POSTS as unknown as PoolItem[];

  pool = mostRecentPerPlace(pool).slice(0, MAX_POOL);

  const threadType = THREAD_TYPES[Math.floor(Math.random() * THREAD_TYPES.length)];
  const n = Math.min(pool.length, 6);

  if (pool.length === 0) {
    return NextResponse.json({ type: threadType, seq: [], conn: [] });
  }

  const shuffleFallback = () => {
    const shuffled = [...pool].sort(() => Math.random() - 0.5).slice(0, n);
    const bridges = ['the thread continues', 'another voice, same sky', 'silence answered', 'the mood deepens', 'worlds apart, same ache'];
    return NextResponse.json({
      type: threadType,
      seq: shuffled.map(p => p.id),
      conn: shuffled.map((_, i) => (i === 0 ? '' : bridges[i - 1] || '')),
    });
  };

  const clip = (s?: string) => (s || '').slice(0, MAX_LINE);
  const leanPosts = pool.map(p => ({
    id: p.id,
    line_1: clip(p.line_1 ?? p.lines?.[0]),
    line_2: clip(p.line_2 ?? p.lines?.[1]),
    line_3: clip(p.line_3 ?? p.lines?.[2]),
    place: p.places?.name || p.place || '',
    city: p.places?.city || p.city || '',
  }));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const prompt = `Curate a poetic journey through these haikus connected by "${threadType}". Start near "${placeName || 'any'}". Data: ${JSON.stringify(leanPosts)}. Return ${n} IDs ordered by this theme. For each after the first, write a 5-8 word poetic bridge. JSON only: {"type":"${threadType}","seq":[ids...],"conn":["","bridge",...]} IDs: [${leanPosts.map(x => JSON.stringify(x.id)).join(',')}]. Exactly ${n} IDs, exactly ${n} conn strings, first always "".`;

    const result = await client.messages.create(
      {
        model: 'claude-sonnet-4-6',
        max_tokens: 300,
        system: 'You are a JSON API. Respond with ONLY valid JSON. No markdown, no explanation, no backticks.',
        messages: [{ role: 'user', content: prompt }],
      },
      { signal: controller.signal }
    );

    const txt = (result.content[0].type === 'text' ? result.content[0].text : '')
      .replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, '').trim();
    const parsed = JSON.parse(txt);
    if (!parsed.seq || !Array.isArray(parsed.seq)) throw new Error('invalid response');

    return NextResponse.json({ type: parsed.type || threadType, seq: parsed.seq, conn: parsed.conn || [] });
  } catch {
    return shuffleFallback();
  } finally {
    clearTimeout(timer);
  }
}
