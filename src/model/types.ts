/**
 * Domain model. Plan objects reference regions by their WarEra `regionId`; geographic positions are resolved at
 * render time from the map topology, so plans stay valid as the map camera moves.
 * Free coordinates use WGS84 `[longitude, latitude]`.
 */

export type IsoTimestamp = string;

export type PlanObjectType =
  'attack_arrow' | 'support_arrow' | 'defense_line' | 'revolt_marker' | 'generic_marker' | 'note';

export interface RegionAnchor {
  kind: 'region_centroid';
  regionId: string;
}

export interface LngLatAnchor {
  kind: 'lng_lat';
  lng: number;
  lat: number;
}

export type PointAnchor = RegionAnchor | LngLatAnchor;

export interface ObjectStyle {
  /** Line / outline color (CSS color). */
  stroke?: string;
  /** Fill / text color (CSS color). */
  fill?: string;
  strokeWidth?: number;
  opacity?: number;
  fontSize?: number;
}

interface BasePlanObject {
  id: string;
  type: PlanObjectType;
  layerId: string;
  visible: boolean;
  locked: boolean;
  label?: string;
  style?: ObjectStyle;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

/** Region-to-region connector (arrow or line). */
export interface ConnectorObject extends BasePlanObject {
  type: 'attack_arrow' | 'support_arrow' | 'defense_line';
  fromRegionId: string;
  toRegionId: string;
}

/** Marker pinned to a region. */
export interface MarkerObject extends BasePlanObject {
  type: 'revolt_marker' | 'generic_marker';
  regionId: string;
}

/** Free text pinned to a region or to a free coordinate. */
export interface NoteObject extends BasePlanObject {
  type: 'note';
  text: string;
  anchor: PointAnchor;
}

export type PlanObject = ConnectorObject | MarkerObject | NoteObject;

export const CONNECTOR_TYPES = ['attack_arrow', 'support_arrow', 'defense_line'] as const;
export const MARKER_TYPES = ['revolt_marker', 'generic_marker'] as const;

export function isConnector(o: PlanObject): o is ConnectorObject {
  return (CONNECTOR_TYPES as readonly string[]).includes(o.type);
}

export function isMarker(o: PlanObject): o is MarkerObject {
  return (MARKER_TYPES as readonly string[]).includes(o.type);
}

export interface Layer {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  order: number;
}

export interface PlanMeta {
  id: string;
  name: string;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

export interface Plan {
  meta: PlanMeta;
  layers: Layer[];
  objects: PlanObject[];
}

/** File / share-code envelope. */
export interface PlanExportEnvelope {
  schemaVersion: number;
  plan: Plan;
}

/** Drawing tools. `select` picks and edits existing objects; the others place new ones. */
export type ToolId = 'select' | PlanObjectType;

export interface UiPrefs {
  /** Overlay and editing are active. */
  planningMode: boolean;
  /** Panel reduced to its header. */
  panelCollapsed: boolean;
  /** Panel and launcher hidden; the plan stays on the map. */
  minimalUi: boolean;
  lastTool: ToolId;
}

export type HotkeyAction =
  | 'toggle_planning'
  | 'toggle_ui_visibility'
  | 'tool_select'
  | 'tool_attack_arrow'
  | 'tool_support_arrow'
  | 'tool_defense_line'
  | 'tool_revolt_marker'
  | 'tool_generic_marker'
  | 'tool_note'
  | 'cancel'
  | 'delete_selected'
  | 'duplicate_selected'
  | 'undo'
  | 'redo'
  | 'export_screenshot';

/** A key plus modifiers. `ctrl` also matches the Command key on macOS. */
export interface KeyCombo {
  key: string;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
}

export type HotkeyMap = Record<HotkeyAction, KeyCombo[]>;
export type HotkeyOverrides = Partial<Record<HotkeyAction, KeyCombo | KeyCombo[]>>;
