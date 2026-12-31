import type { IdeaBoardKind, SketchSkeletonElement } from '@/lib/ideas/types';

export interface StarterIdeaDemoSpec {
  kind: IdeaBoardKind;
  title: string;
  is_pinned: boolean;
  sketchElements?: SketchSkeletonElement[];
  diagramXml?: string;
}

const ARCH_DIAGRAM_XML = `<mxfile host="newmind">
  <diagram id="arch-1" name="本地优先系统架构">
    <mxGraphModel dx="1280" dy="820" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="1169" pageHeight="827" math="0" shadow="0">
      <root>
        <mxCell id="0" />
        <mxCell id="1" parent="0" />

        <!-- 分层容器：交互工作台层 -->
        <mxCell id="layer_ui" value="交互工作台层" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#f8fafc;strokeColor=#cbd5e1;fontColor=#475569;fontSize=12;fontStyle=1;verticalAlign=top;spacingTop=8;" vertex="1" parent="1">
          <mxGeometry x="60" y="60" width="760" height="120" as="geometry" />
        </mxCell>
        <mxCell id="ui_todo" value="今日待办&#xa;专注与提醒" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#eef2ff;strokeColor=#6366f1;fontColor=#1e1b4b;fontSize=12;fontStyle=1;" vertex="1" parent="1">
          <mxGeometry x="90" y="100" width="150" height="60" as="geometry" />
        </mxCell>
        <mxCell id="ui_notes" value="白纸笔记&#xa;TipTap &amp; 大纲" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#fff7ed;strokeColor=#f97316;fontColor=#431407;fontSize=12;fontStyle=1;" vertex="1" parent="1">
          <mxGeometry x="275" y="100" width="150" height="60" as="geometry" />
        </mxCell>
        <mxCell id="ui_ideas" value="灵感白板&#xa;手绘 &amp; 思维" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#ecfdf5;strokeColor=#10b981;fontColor=#064e3b;fontSize=12;fontStyle=1;" vertex="1" parent="1">
          <mxGeometry x="460" y="100" width="150" height="60" as="geometry" />
        </mxCell>
        <mxCell id="ui_kb" value="本地知识库&#xa;解析与图谱" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#eff6ff;strokeColor=#3b82f6;fontColor=#1e3a8a;fontSize=12;fontStyle=1;" vertex="1" parent="1">
          <mxGeometry x="645" y="100" width="150" height="60" as="geometry" />
        </mxCell>

        <!-- 分层容器：本地服务与模型层 -->
        <mxCell id="layer_svc" value="本地服务与模型层（127.0.0.1）" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#f8fafc;strokeColor=#cbd5e1;fontColor=#475569;fontSize=12;fontStyle=1;verticalAlign=top;spacingTop=8;" vertex="1" parent="1">
          <mxGeometry x="60" y="240" width="760" height="120" as="geometry" />
        </mxCell>
        <mxCell id="svc_api" value="本地 API 服务&#xa;统一校验与缓存" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#ffffff;strokeColor=#64748b;fontColor=#0f172a;fontSize=12;" vertex="1" parent="1">
          <mxGeometry x="100" y="280" width="190" height="60" as="geometry" />
        </mxCell>
        <mxCell id="svc_llm" value="4 槽位模型池&#xa;对话 / 向量 / 重排 / 视觉" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#fefce8;strokeColor=#eab308;fontColor=#422006;fontSize=12;" vertex="1" parent="1">
          <mxGeometry x="345" y="280" width="190" height="60" as="geometry" />
        </mxCell>
        <mxCell id="svc_mcp" value="本地 MCP 中心&#xa;读写鉴权与隐私脱敏" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#f0fdf4;strokeColor=#16a34a;fontColor=#14532d;fontSize=12;fontStyle=1;" vertex="1" parent="1">
          <mxGeometry x="590" y="280" width="190" height="60" as="geometry" />
        </mxCell>

        <!-- 分层容器：本地存储层 -->
        <mxCell id="layer_db" value="100% 本地持久化存储" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#f8fafc;strokeColor=#cbd5e1;fontColor=#475569;fontSize=12;fontStyle=1;verticalAlign=top;spacingTop=8;" vertex="1" parent="1">
          <mxGeometry x="60" y="420" width="760" height="115" as="geometry" />
        </mxCell>
        <mxCell id="db_sqlite" value="SQLite (WAL + FTS5)&#xa;待办 / 笔记 / 灵感 / 快照" style="shape=cylinder3;whiteSpace=wrap;html=1;boundedLbl=1;backgroundOutline=1;size=12;fillColor=#f1f5f9;strokeColor=#334155;fontColor=#0f172a;fontSize=12;" vertex="1" parent="1">
          <mxGeometry x="150" y="454" width="230" height="66" as="geometry" />
        </mxCell>
        <mxCell id="db_search" value="本地混合检索引擎&#xa;关键词 + 向量语义索引" style="shape=cylinder3;whiteSpace=wrap;html=1;boundedLbl=1;backgroundOutline=1;size=12;fillColor=#f1f5f9;strokeColor=#334155;fontColor=#0f172a;fontSize=12;" vertex="1" parent="1">
          <mxGeometry x="490" y="454" width="230" height="66" as="geometry" />
        </mxCell>

        <!-- 外部 AI 工具侧栏 -->
        <mxCell id="ext_box" value="外部 AI 客户端" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#fdf4ff;strokeColor=#c084fc;fontColor=#581c87;fontSize=12;fontStyle=1;verticalAlign=top;spacingTop=8;" vertex="1" parent="1">
          <mxGeometry x="890" y="190" width="200" height="220" as="geometry" />
        </mxCell>
        <mxCell id="ext_cc" value="Claude Code" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#ffffff;strokeColor=#a855f7;fontColor=#3b0764;fontSize=12;" vertex="1" parent="1">
          <mxGeometry x="915" y="232" width="150" height="44" as="geometry" />
        </mxCell>
        <mxCell id="ext_cursor" value="Cursor" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#ffffff;strokeColor=#a855f7;fontColor=#3b0764;fontSize=12;" vertex="1" parent="1">
          <mxGeometry x="915" y="290" width="150" height="44" as="geometry" />
        </mxCell>
        <mxCell id="ext_codex" value="Codex" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#ffffff;strokeColor=#a855f7;fontColor=#3b0764;fontSize=12;" vertex="1" parent="1">
          <mxGeometry x="915" y="348" width="150" height="44" as="geometry" />
        </mxCell>

        <!-- 连线 -->
        <mxCell id="e1" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#64748b;" edge="1" parent="1" source="ui_todo" target="svc_api">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
        <mxCell id="e2" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#64748b;" edge="1" parent="1" source="ui_notes" target="svc_api">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
        <mxCell id="e3" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#64748b;" edge="1" parent="1" source="ui_ideas" target="svc_llm">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
        <mxCell id="e4" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#64748b;" edge="1" parent="1" source="ui_kb" target="svc_mcp">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
        <mxCell id="e5" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#334155;" edge="1" parent="1" source="svc_api" target="db_sqlite">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
        <mxCell id="e6" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#334155;" edge="1" parent="1" source="svc_llm" target="db_search">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
        <mxCell id="e7" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#334155;" edge="1" parent="1" source="svc_mcp" target="db_sqlite">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
        <mxCell id="e8" value="回环双向读写" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;startArrow=classic;endArrow=classic;strokeColor=#9333ea;fontColor=#6b21a8;fontSize=11;fontStyle=1;" edge="1" parent="1" source="svc_mcp" target="ext_box">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>`;

const AUTH_FLOW_XML = `<mxfile host="newmind">
  <diagram id="auth-1" name="用户登录与鉴权流程">
    <mxGraphModel dx="1200" dy="800" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="1169" pageHeight="827" math="0" shadow="0">
      <root>
        <mxCell id="0" />
        <mxCell id="1" parent="0" />
        <mxCell id="start" value="开始" style="rounded=1;arcSize=50;whiteSpace=wrap;html=1;fillColor=#eef2ff;strokeColor=#6366f1;fontColor=#1e1b4b;fontSize=13;fontStyle=1;" vertex="1" parent="1">
          <mxGeometry x="380" y="40" width="120" height="48" as="geometry" />
        </mxCell>
        <mxCell id="login" value="输入账号与密码&#xa;发起登录请求" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#f8fafc;strokeColor=#334155;fontColor=#0f172a;fontSize=12;" vertex="1" parent="1">
          <mxGeometry x="350" y="130" width="180" height="58" as="geometry" />
        </mxCell>
        <mxCell id="check_cred" value="账号密码&#xa;校验通过？" style="rhombus;whiteSpace=wrap;html=1;fillColor=#fff7ed;strokeColor=#f97316;fontColor=#431407;fontSize=12;fontStyle=1;" vertex="1" parent="1">
          <mxGeometry x="355" y="232" width="170" height="86" as="geometry" />
        </mxCell>
        <mxCell id="err_cred" value="返回错误提示&#xa;记录失败次数" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#fef2f2;strokeColor=#ef4444;fontColor=#7f1d1d;fontSize=12;" vertex="1" parent="1">
          <mxGeometry x="100" y="246" width="160" height="58" as="geometry" />
        </mxCell>
        <mxCell id="issue" value="签发 Access Token&#xa;与 Refresh Token" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#ecfdf5;strokeColor=#10b981;fontColor=#064e3b;fontSize=12;" vertex="1" parent="1">
          <mxGeometry x="350" y="366" width="180" height="58" as="geometry" />
        </mxCell>
        <mxCell id="api_call" value="携带 Token 请求业务接口" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#eff6ff;strokeColor=#3b82f6;fontColor=#1e3a8a;fontSize=12;" vertex="1" parent="1">
          <mxGeometry x="350" y="468" width="180" height="54" as="geometry" />
        </mxCell>
        <mxCell id="check_tok" value="Access Token&#xa;是否过期？" style="rhombus;whiteSpace=wrap;html=1;fillColor=#fff7ed;strokeColor=#f97316;fontColor=#431407;fontSize=12;fontStyle=1;" vertex="1" parent="1">
          <mxGeometry x="355" y="564" width="170" height="86" as="geometry" />
        </mxCell>
        <mxCell id="refresh" value="校验 Refresh Token&#xa;自动无感续期" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#fefce8;strokeColor=#eab308;fontColor=#422006;fontSize=12;" vertex="1" parent="1">
          <mxGeometry x="620" y="578" width="170" height="58" as="geometry" />
        </mxCell>
        <mxCell id="done" value="正常返回业务数据" style="rounded=1;arcSize=50;whiteSpace=wrap;html=1;fillColor=#ecfdf5;strokeColor=#10b981;fontColor=#064e3b;fontSize=13;fontStyle=1;" vertex="1" parent="1">
          <mxGeometry x="355" y="698" width="170" height="48" as="geometry" />
        </mxCell>

        <mxCell id="e1" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#64748b;" edge="1" parent="1" source="start" target="login">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
        <mxCell id="e2" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#64748b;" edge="1" parent="1" source="login" target="check_cred">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
        <mxCell id="e3" value="否" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#ef4444;fontColor=#b91c1c;fontSize=11;fontStyle=1;" edge="1" parent="1" source="check_cred" target="err_cred">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
        <mxCell id="e4" value="重试" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#94a3b8;fontColor=#64748b;fontSize=11;dashed=1;" edge="1" parent="1" source="err_cred" target="login">
          <mxGeometry relative="1" as="geometry">
            <Array as="points">
              <mxPoint x="180" y="159" />
            </Array>
          </mxGeometry>
        </mxCell>
        <mxCell id="e5" value="是" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#10b981;fontColor=#047857;fontSize=11;fontStyle=1;" edge="1" parent="1" source="check_cred" target="issue">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
        <mxCell id="e6" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#64748b;" edge="1" parent="1" source="issue" target="api_call">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
        <mxCell id="e7" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#64748b;" edge="1" parent="1" source="api_call" target="check_tok">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
        <mxCell id="e8" value="已过期" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#d97706;fontColor=#b45309;fontSize=11;fontStyle=1;" edge="1" parent="1" source="check_tok" target="refresh">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
        <mxCell id="e9" value="新 Token" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#eab308;fontColor=#a16207;fontSize=11;dashed=1;" edge="1" parent="1" source="refresh" target="api_call">
          <mxGeometry relative="1" as="geometry">
            <Array as="points">
              <mxPoint x="705" y="495" />
            </Array>
          </mxGeometry>
        </mxCell>
        <mxCell id="e10" value="有效" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;strokeColor=#10b981;fontColor=#047857;fontSize=11;fontStyle=1;" edge="1" parent="1" source="check_tok" target="done">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>`;

const MCP_SEQUENCE_XML = `<mxfile host="newmind">
  <diagram id="seq-1" name="MCP 双向协作时序">
    <mxGraphModel dx="1200" dy="800" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="1169" pageHeight="827" math="0" shadow="0">
      <root>
        <mxCell id="0" />
        <mxCell id="1" parent="0" />
        <!-- 参与者顶部框 -->
        <mxCell id="p1" value="用户" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#eef2ff;strokeColor=#6366f1;fontColor=#1e1b4b;fontSize=13;fontStyle=1;" vertex="1" parent="1">
          <mxGeometry x="80" y="50" width="130" height="48" as="geometry" />
        </mxCell>
        <mxCell id="p2" value="外部 AI 工具" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#fdf4ff;strokeColor=#a855f7;fontColor=#581c87;fontSize=13;fontStyle=1;" vertex="1" parent="1">
          <mxGeometry x="320" y="50" width="140" height="48" as="geometry" />
        </mxCell>
        <mxCell id="p3" value="NewMind MCP" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#ecfdf5;strokeColor=#10b981;fontColor=#064e3b;fontSize=13;fontStyle=1;" vertex="1" parent="1">
          <mxGeometry x="570" y="50" width="150" height="48" as="geometry" />
        </mxCell>
        <mxCell id="p4" value="灵感白板 &amp; SQLite" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#fff7ed;strokeColor=#f97316;fontColor=#431407;fontSize=13;fontStyle=1;" vertex="1" parent="1">
          <mxGeometry x="830" y="50" width="160" height="48" as="geometry" />
        </mxCell>

        <!-- 生命线虚线 -->
        <mxCell id="l1" style="endArrow=none;dashed=1;dashPattern=6 6;strokeColor=#cbd5e1;strokeWidth=1.5;" edge="1" parent="1">
          <mxGeometry relative="1" as="geometry">
            <mxPoint x="145" y="98" as="sourcePoint" />
            <mxPoint x="145" y="520" as="targetPoint" />
          </mxGeometry>
        </mxCell>
        <mxCell id="l2" style="endArrow=none;dashed=1;dashPattern=6 6;strokeColor=#cbd5e1;strokeWidth=1.5;" edge="1" parent="1">
          <mxGeometry relative="1" as="geometry">
            <mxPoint x="390" y="98" as="sourcePoint" />
            <mxPoint x="390" y="520" as="targetPoint" />
          </mxGeometry>
        </mxCell>
        <mxCell id="l3" style="endArrow=none;dashed=1;dashPattern=6 6;strokeColor=#cbd5e1;strokeWidth=1.5;" edge="1" parent="1">
          <mxGeometry relative="1" as="geometry">
            <mxPoint x="645" y="98" as="sourcePoint" />
            <mxPoint x="645" y="520" as="targetPoint" />
          </mxGeometry>
        </mxCell>
        <mxCell id="l4" style="endArrow=none;dashed=1;dashPattern=6 6;strokeColor=#cbd5e1;strokeWidth=1.5;" edge="1" parent="1">
          <mxGeometry relative="1" as="geometry">
            <mxPoint x="910" y="98" as="sourcePoint" />
            <mxPoint x="910" y="520" as="targetPoint" />
          </mxGeometry>
        </mxCell>

        <!-- 消息箭头 -->
        <mxCell id="m1" value="1. 发起绘图需求（描述架构 / 流程）" style="endArrow=classic;html=1;strokeColor=#4f46e5;fontColor=#1e1b4b;fontSize=11;labelBackgroundColor=#ffffff;" edge="1" parent="1">
          <mxGeometry relative="1" as="geometry">
            <mxPoint x="145" y="150" as="sourcePoint" />
            <mxPoint x="390" y="150" as="targetPoint" />
          </mxGeometry>
        </mxCell>
        <mxCell id="m2" value="2. read_idea_board 读取当前白板上下文" style="endArrow=classic;html=1;strokeColor=#9333ea;fontColor=#581c87;fontSize=11;labelBackgroundColor=#ffffff;" edge="1" parent="1">
          <mxGeometry relative="1" as="geometry">
            <mxPoint x="390" y="210" as="sourcePoint" />
            <mxPoint x="645" y="210" as="targetPoint" />
          </mxGeometry>
        </mxCell>
        <mxCell id="m3" value="3. 权限校验与出站隐私脱敏" style="endArrow=classic;html=1;strokeColor=#10b981;fontColor=#065f46;fontSize=11;labelBackgroundColor=#ffffff;" edge="1" parent="1">
          <mxGeometry relative="1" as="geometry">
            <mxPoint x="645" y="268" as="sourcePoint" />
            <mxPoint x="910" y="268" as="targetPoint" />
          </mxGeometry>
        </mxCell>
        <mxCell id="m4" value="4. write_diagram_board / write_sketch_board 写入快照" style="endArrow=classic;html=1;strokeColor=#f97316;fontColor=#7c2d12;fontSize=11;labelBackgroundColor=#ffffff;" edge="1" parent="1">
          <mxGeometry relative="1" as="geometry">
            <mxPoint x="390" y="336" as="sourcePoint" />
            <mxPoint x="645" y="336" as="targetPoint" />
          </mxGeometry>
        </mxCell>
        <mxCell id="m5" value="5. 自动保底备份手改内容并递增 sync_rev" style="endArrow=classic;html=1;strokeColor=#ea580c;fontColor=#7c2d12;fontSize=11;labelBackgroundColor=#ffffff;" edge="1" parent="1">
          <mxGeometry relative="1" as="geometry">
            <mxPoint x="645" y="396" as="sourcePoint" />
            <mxPoint x="910" y="396" as="targetPoint" />
          </mxGeometry>
        </mxCell>
        <mxCell id="m6" value="6. 画布检测到变更并实时热同步呈现" style="endArrow=classic;dashed=1;html=1;strokeColor=#059669;fontColor=#065f46;fontSize=11;labelBackgroundColor=#ffffff;" edge="1" parent="1">
          <mxGeometry relative="1" as="geometry">
            <mxPoint x="910" y="458" as="sourcePoint" />
            <mxPoint x="145" y="458" as="targetPoint" />
          </mxGeometry>
        </mxCell>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>`;

export const STARTER_IDEA_DEMOS: StarterIdeaDemoSpec[] = [
  // ==================== 手绘演示（3 张） ====================
  {
    kind: 'sketch',
    title: '产品优先级四象限',
    is_pinned: true,
    sketchElements: [
      { id: 't_title', type: 'text', x: 320, y: 20, text: '产品优先级四象限（演示）', fontSize: 22, strokeColor: '#1e1e1e' },
      // 十字坐标轴
      { id: 'axis_v', type: 'arrow', x: 430, y: 505, points: [[0, 0], [0, -430]], strokeColor: '#64748b', strokeWidth: 2, roughness: 1 },
      { id: 'axis_h', type: 'arrow', x: 80, y: 290, points: [[0, 0], [700, 0]], strokeColor: '#64748b', strokeWidth: 2, roughness: 1 },
      { id: 'lbl_imp', type: 'text', x: 442, y: 66, text: '高重要度', fontSize: 14, strokeColor: '#475569' },
      { id: 'lbl_urg', type: 'text', x: 720, y: 300, text: '高紧急度', fontSize: 14, strokeColor: '#475569' },
      { id: 'lbl_low_u', type: 'text', x: 84, y: 300, text: '低紧急度', fontSize: 14, strokeColor: '#94a3b8' },
      // 第一象限（右上）：立即推进
      { id: 'q1', type: 'rectangle', x: 465, y: 100, width: 280, height: 162, strokeColor: '#dc2626', backgroundColor: '#fef2f2', fillStyle: 'solid', label: '立即推进\n\n· 修复核心崩溃与同步\n· 完成发版前回归测试' },
      // 第二象限（左上）：重点规划
      { id: 'q2', type: 'rectangle', x: 115, y: 100, width: 280, height: 162, strokeColor: '#4f46e5', backgroundColor: '#eef2ff', fillStyle: 'solid', label: '重点规划\n\n· 打磨灵感双模式体验\n· 沉淀本地知识库模板' },
      // 第三象限（右下）：轻量化处理
      { id: 'q3', type: 'rectangle', x: 465, y: 325, width: 280, height: 156, strokeColor: '#d97706', backgroundColor: '#fffbeb', fillStyle: 'solid', label: '轻量化处理\n\n· 批量回复日常反馈\n· 快捷调整界面细节' },
      // 第四象限（左下）：暂缓观察
      { id: 'q4', type: 'rectangle', x: 115, y: 325, width: 280, height: 156, strokeColor: '#64748b', backgroundColor: '#f8fafc', fillStyle: 'solid', label: '暂缓观察\n\n· 低频长尾设置项\n· 暂无明确需求的设想' },
    ],
  },
  {
    kind: 'sketch',
    title: '灵感工作流草图',
    is_pinned: false,
    sketchElements: [
      { id: 'wf_start', type: 'ellipse', x: 60, y: 170, width: 150, height: 78, label: '捕捉闪念', strokeColor: '#4f46e5', backgroundColor: '#eef2ff', fillStyle: 'solid' },
      { id: 'wf_sketch', type: 'rectangle', x: 280, y: 168, width: 176, height: 82, label: '手绘草图发散', strokeColor: '#ea580c', backgroundColor: '#fff7ed', fillStyle: 'solid' },
      { id: 'wf_check', type: 'diamond', x: 526, y: 148, width: 160, height: 122, label: '需要对话\n完善？', strokeColor: '#d97706', backgroundColor: '#fffbeb', fillStyle: 'solid' },
      { id: 'wf_ai', type: 'rectangle', x: 518, y: 340, width: 176, height: 76, label: '右侧对话协同修改', strokeColor: '#7c3aed', backgroundColor: '#f5f3ff', fillStyle: 'solid' },
      { id: 'wf_end', type: 'ellipse', x: 760, y: 170, width: 170, height: 78, label: '存档并同步 MCP', strokeColor: '#059669', backgroundColor: '#ecfdf5', fillStyle: 'solid' },
      { id: 'wf_e1', type: 'arrow', x: 210, y: 209, fromId: 'wf_start', toId: 'wf_sketch', strokeColor: '#475569' },
      { id: 'wf_e2', type: 'arrow', x: 456, y: 209, fromId: 'wf_sketch', toId: 'wf_check', strokeColor: '#475569' },
      { id: 'wf_e3', type: 'arrow', x: 686, y: 209, fromId: 'wf_check', toId: 'wf_end', label: '清晰', strokeColor: '#059669' },
      { id: 'wf_e4', type: 'arrow', x: 606, y: 270, fromId: 'wf_check', toId: 'wf_ai', label: '需要', strokeColor: '#7c3aed' },
      { id: 'wf_e5', type: 'arrow', x: 694, y: 378, fromId: 'wf_ai', toId: 'wf_end', label: '满意', strokeColor: '#475569' },
    ],
  },
  {
    kind: 'sketch',
    title: '个人第二大脑发散图',
    is_pinned: false,
    sketchElements: [
      { id: 'hub', type: 'ellipse', x: 350, y: 210, width: 200, height: 96, label: '个人第二大脑\n（本地优先）', strokeColor: '#111827', backgroundColor: '#f3f4f6', fillStyle: 'solid' },
      { id: 'b1', type: 'rectangle', x: 70, y: 70, width: 185, height: 76, label: '资料收集\nPDF / 网页 / 文档', strokeColor: '#2563eb', backgroundColor: '#eff6ff', fillStyle: 'solid' },
      { id: 'b2', type: 'rectangle', x: 645, y: 70, width: 185, height: 76, label: '笔记沉淀\n大纲 / 标签 / 链接', strokeColor: '#ea580c', backgroundColor: '#fff7ed', fillStyle: 'solid' },
      { id: 'b3', type: 'rectangle', x: 70, y: 360, width: 185, height: 76, label: '灵感可视化\n手绘草图 / 架构图', strokeColor: '#059669', backgroundColor: '#ecfdf5', fillStyle: 'solid' },
      { id: 'b4', type: 'rectangle', x: 645, y: 360, width: 185, height: 76, label: 'AI 上下文复用\nMCP 统一读写', strokeColor: '#7c3aed', backgroundColor: '#f5f3ff', fillStyle: 'solid' },
      { id: 'be1', type: 'arrow', x: 255, y: 146, fromId: 'hub', toId: 'b1', label: '知识库', strokeColor: '#2563eb' },
      { id: 'be2', type: 'arrow', x: 550, y: 146, fromId: 'hub', toId: 'b2', label: '写作', strokeColor: '#ea580c' },
      { id: 'be3', type: 'arrow', x: 255, y: 306, fromId: 'hub', toId: 'b3', label: '灵感', strokeColor: '#059669' },
      { id: 'be4', type: 'arrow', x: 550, y: 306, fromId: 'hub', toId: 'b4', label: '连接', strokeColor: '#7c3aed' },
    ],
  },

  // ==================== 思维演示（3 张） ====================
  {
    kind: 'diagram',
    title: 'NewMind 本地优先系统架构图',
    is_pinned: true,
    diagramXml: ARCH_DIAGRAM_XML,
  },
  {
    kind: 'diagram',
    title: '用户登录与鉴权流程图',
    is_pinned: false,
    diagramXml: AUTH_FLOW_XML,
  },
  {
    kind: 'diagram',
    title: 'MCP 双向协作时序图',
    is_pinned: false,
    diagramXml: MCP_SEQUENCE_XML,
  },
];
