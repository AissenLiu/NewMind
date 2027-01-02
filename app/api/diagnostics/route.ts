import { NextResponse } from 'next/server';
import { generateDiagnosticReport } from '@/lib/diagnostics';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const report = await generateDiagnosticReport();
    const url = new URL(request.url);
    if (url.searchParams.get('download') === '1') {
      return new NextResponse(report.markdown, {
        status: 200,
        headers: {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': `attachment; filename="${report.filename}"`,
          'Cache-Control': 'no-store',
        },
      });
    }
    return NextResponse.json(report, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    console.error('[diagnostics GET] failed:', err);
    return NextResponse.json(
      { error: '生成诊断报告失败，请稍后重试' },
      { status: 500 }
    );
  }
}
