import { NextResponse } from 'next/server';
import { auth } from '@/auth';

export const runtime = 'nodejs';

const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };

export async function GET() {
  try {
    const session = await auth();
    const userId = session?.user?.id;
    if (!userId) {
      return NextResponse.json({ signedIn: false }, NO_STORE);
    }
    return NextResponse.json({ signedIn: true, userId }, NO_STORE);
  } catch {
    return NextResponse.json({ signedIn: false }, NO_STORE);
  }
}
