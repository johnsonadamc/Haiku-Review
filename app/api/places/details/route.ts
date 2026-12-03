import { NextRequest, NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rate-limit';

export async function GET(req: NextRequest) {
  const allowed = await rateLimit(req, 'places_details', 30, 60);
  if (!allowed) return NextResponse.json({ error: 'rate_limited' }, { status: 429 });

  const placeId = req.nextUrl.searchParams.get('place_id');
  if (!placeId) return NextResponse.json({ error: 'place_id required' }, { status: 400 });
  // Google place IDs are short opaque tokens; reject anything unreasonable.
  if (placeId.length > 300 || !/^[A-Za-z0-9_-]+$/.test(placeId)) {
    return NextResponse.json({ error: 'invalid place_id' }, { status: 400 });
  }

  const apiKey = process.env.GOOGLE_PLACES_API_KEY;
  if (!apiKey) return NextResponse.json({ lat: null, lng: null });

  try {
    const res = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`, {
      headers: {
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': 'id,displayName,formattedAddress,location,shortFormattedAddress',
      },
    });
    const result = await res.json();
    if (!result.location) return NextResponse.json({ lat: null, lng: null });
    const formattedAddress = result.formattedAddress || '';
    const comma = formattedAddress.indexOf(',');
    const city = comma >= 0 ? formattedAddress.slice(comma + 1).trim() : '';
    return NextResponse.json({
      lat: result.location.latitude,
      lng: result.location.longitude,
      name: result.displayName?.text || '',
      formatted_address: formattedAddress,
      city,
    });
  } catch {
    return NextResponse.json({ lat: null, lng: null });
  }
}
