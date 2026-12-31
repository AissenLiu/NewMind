import type { DiagramCellPatchOp, DiagramSummary } from '@/lib/ideas/types';

export function createEmptyDiagramXml(title = 'Page-1'): string {
  const safeName = escapeXmlAttr(title.trim() || 'Page-1');
  return [
    '<mxfile host="newmind">',
    `  <diagram id="page-1" name="${safeName}">`,
    '    <mxGraphModel dx="1200" dy="800" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="1169" pageHeight="827" math="0" shadow="0">',
    '      <root>',
    '        <mxCell id="0" />',
    '        <mxCell id="1" parent="0" />',
    '      </root>',
    '    </mxGraphModel>',
    '  </diagram>',
    '</mxfile>',
  ].join('\n');
}

export function escapeXmlAttr(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function stripTags(raw: string): string {
  return decodeHtmlEntities(raw)
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:xml|drawio|html)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) return fenced[1].trim();
  return trimmed;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasRootCells(xml: string): boolean {
  const has0 = /<mxCell\b[^>]*\bid=(["'])0\1[^>]*\/?>/i.test(xml);
  const has1 = /<mxCell\b[^>]*\bid=(["'])1\1[^>]*\/?>/i.test(xml);
  return has0 && has1;
}

function ensureRootCells(xml: string): string {
  if (hasRootCells(xml)) return xml;
  return xml.replace(/<root(\s[^>]*)?>/i, (match) => {
    const add0 = /<mxCell\b[^>]*\bid=(["'])0\1/i.test(xml) ? '' : '\n        <mxCell id="0" />';
    const add1 = /<mxCell\b[^>]*\bid=(["'])1\1/i.test(xml) ? '' : '\n        <mxCell id="1" parent="0" />';
    return `${match}${add0}${add1}`;
  });
}

function validateBasicTagBalance(xml: string): { ok: true } | { ok: false; error: string } {
  const checkPairs: Array<[string, RegExp, RegExp]> = [
    ['mxfile', /<mxfile\b[^>]*>/gi, /<\/mxfile>/gi],
    ['diagram', /<diagram\b[^>]*>/gi, /<\/diagram>/gi],
    ['mxGraphModel', /<mxGraphModel\b[^>]*>/gi, /<\/mxGraphModel>/gi],
    ['root', /<root\b[^>]*>/gi, /<\/root>/gi],
  ];
  for (const [tag, openRe, closeRe] of checkPairs) {
    const opens = xml.match(openRe)?.length ?? 0;
    const closes = xml.match(closeRe)?.length ?? 0;
    if (opens === 0 || opens !== closes) {
      return { ok: false, error: `XML 结构不完整：<${tag}> 开始与结束标签不匹配` };
    }
  }
  return { ok: true };
}

function countCells(xml: string): { nodeCount: number; edgeCount: number } {
  const cellMatches = xml.match(/<mxCell\b[^>]*>/gi) ?? [];
  let nodeCount = 0;
  let edgeCount = 0;
  for (const tag of cellMatches) {
    const idMatch = tag.match(/\bid=(["'])([^"']+)\1/i);
    const id = idMatch?.[2];
    if (id === '0' || id === '1') continue;
    if (/\bedge=(["'])1\1/i.test(tag)) {
      edgeCount++;
    } else if (/\bvertex=(["'])1\1/i.test(tag)) {
      nodeCount++;
    } else {
      nodeCount++;
    }
  }
  return { nodeCount, edgeCount };
}

export function normalizeAndValidateDrawioXml(
  rawInput: string
): { ok: true; xml: string; nodeCount: number; edgeCount: number } | { ok: false; error: string } {
  let xml = stripCodeFences(rawInput || '');
  if (!xml) {
    return { ok: false, error: 'XML 内容为空' };
  }

  // 若只包含 <mxCell ...>，自动包裹完整骨架
  if (!/<mxfile\b/i.test(xml) && !/<mxGraphModel\b/i.test(xml) && /<mxCell\b/i.test(xml)) {
    xml = [
      '<mxfile host="newmind">',
      '  <diagram id="page-1" name="Page-1">',
      '    <mxGraphModel dx="1200" dy="800" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="1169" pageHeight="827" math="0" shadow="0">',
      '      <root>',
      '        <mxCell id="0" />',
      '        <mxCell id="1" parent="0" />',
      `        ${xml}`,
      '      </root>',
      '    </mxGraphModel>',
      '  </diagram>',
      '</mxfile>',
    ].join('\n');
  } else if (!/<mxfile\b/i.test(xml) && /<mxGraphModel\b/i.test(xml)) {
    xml = [
      '<mxfile host="newmind">',
      '  <diagram id="page-1" name="Page-1">',
      `    ${xml}`,
      '  </diagram>',
      '</mxfile>',
    ].join('\n');
  } else if (!/<mxfile\b/i.test(xml) && /<diagram\b/i.test(xml)) {
    xml = `<mxfile host="newmind">\n  ${xml}\n</mxfile>`;
  }

  xml = ensureRootCells(xml);

  const balance = validateBasicTagBalance(xml);
  if (!balance.ok) return balance;

  const { nodeCount, edgeCount } = countCells(xml);
  return { ok: true, xml, nodeCount, edgeCount };
}

function buildCellPattern(cellId: string): RegExp {
  const esc = escapeRegExp(cellId);
  return new RegExp(
    `[ \\t]*<mxCell\\b[^>]*\\bid=(["'])${esc}\\1[^>]*\\/>\\s*|[ \\t]*<mxCell\\b[^>]*\\bid=(["'])${esc}\\2[^>]*>[\\s\\S]*?<\\/mxCell>\\s*`,
    'i'
  );
}

export function applyDiagramCellPatches(
  existingXml: string,
  ops: DiagramCellPatchOp[]
): { ok: true; xml: string; nodeCount: number; edgeCount: number } | { ok: false; error: string } {
  const base = normalizeAndValidateDrawioXml(existingXml || createEmptyDiagramXml());
  if (!base.ok) return base;

  let xml = base.xml;
  for (const op of ops) {
    const id = String(op.cell_id ?? '').trim();
    if (!id) {
      return { ok: false, error: 'patch 操作缺少有效的 cell_id' };
    }
    if ((id === '0' || id === '1') && op.op === 'delete') {
      return { ok: false, error: `禁止删除图表根节点 cell_id="${id}"` };
    }

    const pattern = buildCellPattern(id);

    if (op.op === 'delete') {
      if (!pattern.test(xml)) {
        return { ok: false, error: `未找到要删除的节点 cell_id="${id}"` };
      }
      xml = xml.replace(pattern, '');
      continue;
    }

    const cellXml = stripCodeFences(String(op.cell_xml ?? '')).trim();
    if (!cellXml || !/<mxCell\b/i.test(cellXml)) {
      return { ok: false, error: `${op.op} 操作需要提供有效的 <mxCell ...> XML（cell_id="${id}"）` };
    }

    if (op.op === 'update') {
      if (id === '0' || id === '1') {
        return { ok: false, error: `禁止修改图表根节点 cell_id="${id}"` };
      }
      if (!pattern.test(xml)) {
        return { ok: false, error: `未找到要更新的节点 cell_id="${id}"` };
      }
      xml = xml.replace(pattern, `        ${cellXml}\n`);
      continue;
    }

    if (op.op === 'add') {
      if (pattern.test(xml)) {
        return { ok: false, error: `节点 cell_id="${id}" 已存在，如需覆盖请使用 update` };
      }
      const rootClose = /<\/root>/i;
      if (!rootClose.test(xml)) {
        return { ok: false, error: '当前图表缺少 </root> 结束标签' };
      }
      xml = xml.replace(rootClose, `        ${cellXml}\n      </root>`);
    }
  }

  return normalizeAndValidateDrawioXml(xml);
}

export function summarizeDiagramXml(xml?: string | null): DiagramSummary {
  if (!xml || typeof xml !== 'string') {
    return { nodeCount: 0, edgeCount: 0, labels: [] };
  }
  const { nodeCount, edgeCount } = countCells(xml);
  const labels: string[] = [];
  const seen = new Set<string>();
  const re = /\bvalue=(["'])([\s\S]*?)\1/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml)) !== null) {
    const clean = stripTags(match[2] ?? '');
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      labels.push(clean);
      if (labels.length >= 60) break;
    }
  }
  return { nodeCount, edgeCount, labels };
}

export function extractDiagramSummaryText(xml?: string | null): string {
  const summary = summarizeDiagramXml(xml);
  const parts: string[] = [];
  if (summary.labels.length > 0) {
    parts.push(summary.labels.join(' · '));
  }
  if (summary.nodeCount > 0 || summary.edgeCount > 0) {
    parts.push(`节点 ${summary.nodeCount} 个 · 连线 ${summary.edgeCount} 条`);
  }
  return parts.join(' | ').slice(0, 600);
}
