/**
 * Core domain models: plans, layers, anchored objects, and view state.
 * All coordinates in the model use WGS84 [longitude, latitude] unless noted.
 */

export type IsoTimestamp = string;

export type PlanObjectType =
  | 'attack_arrow'
  | 'support_arrow'
  | 'defense_line'
  | 'revolt_marker'
  | 'generic_marker'
  | 'note';

/** How an object resolves its geometry at render time (swappable strategies). */
export type AnchorKind = 'region_centroid' | 'lng_lat';

export interface RegionAnchor {
  kind: Extract<AnchorKind, 'region_centroid'>;
  regionId: string;
}

export interface LngLatAnchor {
  kind: Extract<AnchorKind, 'lng_lat'>;
  lng: number;
  lat: number;
}

export type PointAnchor = RegionAnchor | LngLatAnchor;

export interface BaseStyle {
  stroke?: string;
  fill?: string;
  strokeWidth?: number;
  opacity?: number;
  dashArray?: string;
}

export interface ArrowStyle extends BaseStyle {
  arrowhead?: 'triangle' | 'none';
}

export interface NoteStyle extends BaseStyle {
  fontSize?: number;
  fontFamily?: string;
}

export interface BasePlanObject {
  id: string;
  type: PlanObjectType;
  layerId: string;
  visible: boolean;
  locked: boolean;
  label?: string;
  style?: BaseStyle | ArrowStyle | NoteStyle;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

/** Arrow between two regions (MVP: endpoints at centroids). */
export interface AttackArrowObject extends BasePlanObject {
  type: 'attack_arrow';
  fromRegionId: string;
  toRegionId: string;
  style?: ArrowStyle;
}

export interface SupportArrowObject extends BasePlanObject {
  type: 'support_arrow';
  fromRegionId: string;
  toRegionId: string;
  style?: ArrowStyle;
}

/** MVP: region-to-region thick/dashed segment between centroids. */
export interface DefenseLineObject extends BasePlanObject {
  type: 'defense_line';
  fromRegionId: string;
  toRegionId: string;
  style?: BaseStyle;
}

export interface RevoltMarkerObject extends BasePlanObject {
  type: 'revolt_marker';
  regionId: string;
  style?: BaseStyle;
}

export interface GenericMarkerObject extends BasePlanObject {
  type: 'generic_marker';
  regionId: string;
  style?: BaseStyle;
}

/** Note anchored to region centroid or free lng/lat. */
export interface NoteObject extends BasePlanObject {
  type: 'note';
  text: string;
  anchor: PointAnchor;
  style?: NoteStyle;
}

export type PlanObject =
  | AttackArrowObject
  | SupportArrowObject
  | DefenseLineObject
  | RevoltMarkerObject
  | GenericMarkerObject
  | NoteObject;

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
  /** Optional region context this plan was authored against. */
  regionContextId?: string;
}

export interface Plan {
  meta: PlanMeta;
  layers: Layer[];
  objects: PlanObject[];
}

/** Serializable envelope for import/export and share codes. */
export interface PlanExportEnvelope {
  schemaVersion: number;
  plan: Plan;
}

/**
 * Parsed mapViewState cookie (confirmed fields). Used by projection fallback.
 */
export interface MapViewStateCookie {
  longitude: number;
  latitude: number;
  zoom: number;
  pitch: number;
  bearing: number;
  padding?: unknown;
}

export interface ViewState extends MapViewStateCookie {
  /** Viewport size in CSS pixels (overlay host). */
  width: number;
  height: number;
}

export type ToolId =
  | 'select'
  | 'attack_arrow'
  | 'support_arrow'
  | 'defense_line'
  | 'revolt_marker'
  | 'generic_marker'
  | 'note';

export interface UiPrefs {
  planningMode: boolean;
  panelCollapsed: boolean;
  panelOpen: boolean;
  /** When true, hide non-essential chrome (not briefing mode). */
  minimalUi: boolean;
  lastTool: ToolId;
}

export type HotkeyAction =
  | 'toggle_planning'
  | 'tool_select'
  | 'tool_attack_arrow'
  | 'tool_support_arrow'
  | 'tool_defense_line'
  | 'tool_revolt_marker'
  | 'tool_note'
  | 'tool_generic_marker'
  | 'cancel_pending_or_select'
  | 'delete_selected'
  | 'duplicate_selected'
  | 'undo'
  | 'redo'
  | 'toggle_ui_visibility'
  | 'export_screenshot';

/** Key combo: e.g. { key: 'z', ctrl: true } */
export interface KeyCombo {
  key: string;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
}

export type HotkeyMap = Partial<Record<HotkeyAction, KeyCombo>>;
