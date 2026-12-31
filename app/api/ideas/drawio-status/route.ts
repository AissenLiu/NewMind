import fs from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const publicDir = path.join(process.cwd(), 'public');
  const preferredIndex = path.join(publicDir, 'diagram-engine', 'index.html');
  if (fs.existsSync(preferredIndex)) {
    return NextResponse.json({
      offlineReady: true,
      embedUrl: '/diagram-engine/index.html',
    });
  }

  const legacyIndex = path.join(publicDir, 'drawio', 'index.html');
  if (fs.existsSync(legacyIndex)) {
    return NextResponse.json({
      offlineReady: true,
      embedUrl: '/drawio/index.html',
    });
  }

  return NextResponse.json({
    offlineReady: false,
    embedUrl: 'https://embed.diagrams.net',
  });
}
