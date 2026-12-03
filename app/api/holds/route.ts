import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { cookies } from 'next/headers';

export async function POST(req: NextRequest) {
  try {
    const { haiku_id } = await req.json();
    if (!haiku_id || typeof haiku_id !== 'string') {
      return NextResponse.json({ error: 'Missing haiku_id' }, { status: 400 });
    }
    const cookieStore = await cookies();
    let sessionId = cookieStore.get('hr_session')?.value;
    if (!sessionId) {
      sessionId = 'hr_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    }
    const supabase = await createClient();
    const { error: insertError } = await supabase.from('holds').insert({ haiku_id, session_id: sessionId });

    // Only increment when this session's hold is new (unique(haiku_id, session_id)
    // rejects duplicates). Use the atomic SECURITY DEFINER function instead of a
    // read-then-write, which raced and could lose concurrent increments.
    if (!insertError) {
      const { error: incError } = await supabase.rpc('increment_held', { haiku_id });
      if (incError) console.error('[api/holds] increment_held failed:', incError.message);
    }

    const response = NextResponse.json({ ok: true });
    response.cookies.set('hr_session', sessionId, { maxAge: 60 * 60 * 24 * 365, httpOnly: true, sameSite: 'lax' });
    return response;
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Unknown error';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
