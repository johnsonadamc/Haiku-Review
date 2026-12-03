import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { SEED_POSTS } from '@/lib/seed-data';
import { rateLimit } from '@/lib/rate-limit';
import {
  LIMITS,
  validateHaikuLines,
  validateLength,
  validateEmail,
  validatePhotoUrl,
} from '@/lib/validate';

// Public display columns only — never author_email or user_id.
const DISPLAY = 'id, place_id, author, line_1, line_2, line_3, photo_url, held_count, created_at';
const DISPLAY_WITH_PLACE = `${DISPLAY}, places(id, name, city, lat, lng)`;

export async function GET(req: NextRequest) {
  const placeId = req.nextUrl.searchParams.get('place_id');
  try {
    const supabase = await createClient();
    let query = supabase
      .from('haikus')
      .select(DISPLAY_WITH_PLACE)
      .order('created_at', { ascending: true });
    if (placeId) query = query.eq('place_id', placeId);
    const { data, error } = await query;

    if (error) {
      // Real failure (e.g. database paused/unreachable). Surface it — do NOT
      // masquerade an outage as seed content, which previously hid a paused DB.
      console.error('[api/haikus] database read failed:', error.message);
      return NextResponse.json({ error: 'haikus_unavailable' }, { status: 503 });
    }

    if (!data || data.length === 0) {
      // Genuinely empty database — seed data is the intended placeholder.
      return NextResponse.json({ haikus: SEED_POSTS, seed: true });
    }
    return NextResponse.json({ haikus: data, seed: false });
  } catch (e) {
    console.error('[api/haikus] unexpected read error:', e);
    return NextResponse.json({ error: 'haikus_unavailable' }, { status: 503 });
  }
}

export async function POST(req: NextRequest) {
  // Rate limit submissions per IP.
  const allowed = await rateLimit(req, 'haikus_post', 10, 300);
  if (!allowed) {
    return NextResponse.json({ error: 'Too many submissions — please wait a moment.' }, { status: 429 });
  }

  try {
    const body = await req.json();
    const {
      line_1, line_2, line_3, author, author_email,
      place_name, place_city, place_lat, place_lng, google_place_id, photo_url,
    } = body;

    // --- Validation (authoritative; direct anon inserts are revoked in SQL) ---
    const lines = validateHaikuLines([line_1, line_2, line_3]);
    if (!lines.ok) return NextResponse.json({ error: lines.error }, { status: 422 });

    for (const [val, max, field] of [
      [author, LIMITS.author, 'Name'],
      [place_name, LIMITS.placeName, 'Place'],
      [place_city, LIMITS.city, 'City'],
    ] as const) {
      const r = validateLength(val, max, field);
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: 422 });
    }

    if (!place_name || typeof place_name !== 'string' || !place_name.trim()) {
      return NextResponse.json({ error: 'A place is required.' }, { status: 422 });
    }

    const photo = validatePhotoUrl(photo_url);
    if (!photo.ok) return NextResponse.json({ error: photo.error }, { status: 422 });

    // Trust the verified session email over anything in the request body.
    // Only fall back to a body-supplied email (validated, unverified) when the
    // submitter is not signed in — that address stays unverified until they
    // claim it via magic link.
    const sessionClient = await createClient();
    const { data: { user } } = await sessionClient.auth.getUser();
    let finalEmail: string | null = null;
    if (user?.email) {
      finalEmail = user.email;
    } else {
      const emailCheck = validateEmail(author_email);
      if (!emailCheck.ok) return NextResponse.json({ error: emailCheck.error }, { status: 422 });
      finalEmail = (typeof author_email === 'string' && author_email.trim()) ? author_email.trim() : null;
    }

    // --- Writes go through the service-role client (anon INSERT is revoked) ---
    const admin = createAdminClient();

    // find or create place
    let place;
    if (google_place_id) {
      const { data } = await admin.from('places').select('*').eq('google_place_id', google_place_id).maybeSingle();
      place = data;
    }
    if (!place) {
      const { data: existing } = await admin.from('places').select('*').eq('name', place_name).maybeSingle();
      place = existing;
    }
    if (!place) {
      const { data: newPlace, error: placeError } = await admin.from('places').insert({
        name: place_name, city: place_city, lat: place_lat, lng: place_lng, google_place_id,
      }).select().single();
      if (placeError) throw placeError;
      place = newPlace;
    }

    const { data: haiku, error: haikuError } = await admin.from('haikus').insert({
      place_id: place.id,
      line_1: String(line_1).trim(),
      line_2: String(line_2).trim(),
      line_3: String(line_3).trim(),
      author: (typeof author === 'string' && author.trim()) ? author.trim() : null,
      photo_url: photo.value,
      author_email: finalEmail,
      // held_count defaults to 0; user_id is assigned later by the claim flow.
    }).select(DISPLAY).single();
    if (haikuError) throw haikuError;

    await admin.rpc('increment_haiku_count', { p_place_id: place.id });

    // one previous haiku from same place for the post-submit moment
    const { data: prevHaikus } = await admin.from('haikus')
      .select(DISPLAY)
      .eq('place_id', place.id)
      .neq('id', haiku.id)
      .order('created_at', { ascending: false })
      .limit(1);

    return NextResponse.json({ haiku, place, previousHaiku: prevHaikus?.[0] || null });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Unknown error';
    console.error('[api/haikus] submission failed:', msg);
    return NextResponse.json({ error: 'Submission failed.' }, { status: 500 });
  }
}
