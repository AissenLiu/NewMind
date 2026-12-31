export type IdeaBoardKind = 'sketch' | 'diagram';

export type IdeaVersionSource = 'manual' | 'ai' | 'mcp';

export interface IdeaFolder {
  id: string;
  kind: IdeaBoardKind;
  name: string;
  parent_id: string | null;
  sort_order: number;
  is_expanded: boolean;
  created_at: string;
  updated_at: string;
}

export interface IdeaBoardRecord {
  id: string;
  kind: IdeaBoardKind;
  title: string;
  content: string;
  summary_text: string;
  folder_id: string | null;
  is_pinned: boolean;
  version: number;
  sync_rev: number;
  created_at: string;
  updated_at: string;
}

export interface IdeaBoardListItem {
  id: string;
  kind: IdeaBoardKind;
  title: string;
  summary_text: string;
  folder_id: string | null;
  is_pinned: boolean;
  version: number;
  sync_rev: number;
  created_at: string;
  updated_at: string;
}

export interface IdeaBoardMeta {
  id: string;
  kind: IdeaBoardKind;
  title: string;
  version: number;
  sync_rev: number;
  updated_at: string;
}

export interface IdeaBoardVersionRecord {
  id: string;
  board_id: string;
  version: number;
  source: IdeaVersionSource;
  note: string;
  content: string;
  created_at: string;
}

export type SketchShapeType =
  | 'rectangle'
  | 'ellipse'
  | 'diamond'
  | 'text'
  | 'arrow'
  | 'line'
  | 'frame';

export interface SketchSkeletonElement {
  id?: string;
  type: SketchShapeType;
  x: number;
  y: number;
  width?: number;
  height?: number;
  label?: string;
  text?: string;
  strokeColor?: string;
  backgroundColor?: string;
  fillStyle?: 'solid' | 'hachure' | 'cross-hatch';
  strokeStyle?: 'solid' | 'dashed' | 'dotted';
  strokeWidth?: number;
  roughness?: number;
  opacity?: number;
  fontSize?: number;
  fromId?: string;
  toId?: string;
  points?: Array<[number, number]>;
}

export interface SketchSummary {
  elementCount: number;
  nodes: Array<{
    id: string;
    type: string;
    text?: string;
    x: number;
    y: number;
    width: number;
    height: number;
  }>;
  edges: Array<{
    id: string;
    type: string;
    fromId?: string;
    toId?: string;
    label?: string;
  }>;
  texts: string[];
}

export interface DiagramCellPatchOp {
  op: 'add' | 'update' | 'delete';
  cell_id: string;
  cell_xml?: string;
}

export interface DiagramSummary {
  nodeCount: number;
  edgeCount: number;
  labels: string[];
}
