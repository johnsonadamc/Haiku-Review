import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';

// Returns the signed-in user's own haikus. Matching is done inside the
// `my_haikus()` SECURITY DEFINER function (migration 004) against auth.uid()
// and the JWT email — so the anon/authenticated roles never need SELECT on
// haikus.author_email or haikus.user_id, and those columns stay unreadable
// through PostgREST.
export async function GET() {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ haikus: [] });

    const { data, error } = await supabase.rpc('my_haikus');
    if (error) throw error;

    // Re-map the flat RPC rows into the { places: { name, city } } shape the
    // YourHaikus overlay expects.
    const haikus = (data || []).map((r: {
      id: string; place_id: string; author: string | null;
      line_1: string; line_2: string; line_3: string;
      photo_url: string | null; held_count: number; created_at: string;
      place_name: string | null; place_city: string | null;
    }) => ({
      id: r.id,
      place_id: r.place_id,
      author: r.author,
      line_1: r.line_1,
      line_2: r.line_2,
      line_3: r.line_3,
      photo_url: r.photo_url,
      held_count: r.held_count,
      created_at: r.created_at,
      places: r.place_name ? { name: r.place_name, city: r.place_city } : null,
    }));

    return NextResponse.json({ haikus });
  } catch {
    return NextResponse.json({ haikus: [] });
  }
}
