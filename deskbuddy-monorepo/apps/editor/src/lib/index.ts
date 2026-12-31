/**
 * 编辑器纯逻辑库统一出口。
 * 依赖 @deskbuddy/types、@deskbuddy/core 纯逻辑与编辑器内部模块，不依赖 DOM / Canvas / 文件系统。
 */

export {
  ATLAS_IMAGE_NAME,
  ACTION_LABEL_TEXT,
  AFFINITY_LEVELS,
  AFFINITY_LEVEL_ORDER,
  ALLOWED_PLACEHOLDERS,
  DEFAULT_ASSET_FALLBACK_CHAIN,
  DEFAULT_FALLBACK_LINE,
  DEFAULT_TUNING,
  EDITOR_FORMAT_VERSION,
  EMOTION_LABEL_TEXT,
  EVENT_LABEL_TEXT,
  EXPORT_PATHS,
  KNOWN_EFFECT_NAMES,
  LEVEL_LABEL_TEXT,
  MOOD_LABELS,
  MOOD_LABEL_TEXT,
  PERFORMANCE_EVENTS,
  PET_ACTIONS,
  PET_EMOTIONS,
  PET_STATES,
  PLACEHOLDER_DESCRIPTIONS,
  PLACEHOLDER_PATTERN,
  STATE_LABEL_TEXT,
  affinityLevelIndex,
  clonePerformanceTuning,
  compareAffinityLevels,
  createDefaultTuning,
  meetsAffinityLevel,
  resolvePerformanceTuning,
} from './constants';
export type { AllowedPlaceholder, ExportPathKey } from './constants';

export {
  DEFORM_RESERVED_NOTE,
  createDefaultDeformConfig,
} from './deform';
export type {
  DeformEasing,
  DeformKeyframe,
  DeformLayer,
  DeformLayerKind,
  DeformParamKey,
  DeformParamSlot,
  DeformReservedConfig,
} from './deform';

export {
  clampRect,
  rectsOverlap,
  sliceGridRects,
  trimBounds,
  validateCutRects,
} from './imageOps';
export type { GridSliceOptions, PixelDataLike, Rect, TrimBoundsOptions } from './imageOps';

export {
  PLACEHOLDER_DOCS,
  extractPlaceholders,
  renderLineTemplate,
  validatePlaceholders,
} from './placeholders';
export type { PlaceholderDoc, PlaceholderValidation } from './placeholders';

export {
  addAnimation,
  addCandidate,
  addFrame,
  addFrameToAnimation,
  addLineTemplate,
  addSource,
  buildCandidate,
  buildLineTemplate,
  candidateMoodKey,
  candidatesAvailableAtLevel,
  createEmptyProject,
  createId,
  duplicateCandidate,
  duplicateLineTemplate,
  groupCandidates,
  groupTemplates,
  mergeTuningOverride,
  moveFrameInAnimation,
  removeAnimation,
  removeCandidate,
  removeFrame,
  removeFrameFromAnimation,
  removeLineTemplate,
  removeMappingEntry,
  removeSource,
  renameAnimation,
  renameFrame,
  reorderAnimationFrames,
  reorderFrames,
  setFallbackChain,
  setFrameAnchor,
  setMappingEntry,
  templatesAvailableAtLevel,
  trimFrame,
  trimFrameToBounds,
  updateAnimation,
  updateCandidate,
  updateFrame,
  updateLineTemplate,
  updateTuningOverride,
} from './project';
export type {
  AnimationAsset,
  CandidateGroupTree,
  EditorProject,
  FrameAsset,
  GroupCandidatesFilters,
  GroupKey,
  GroupTemplatesFilters,
  MappingKind,
  SpriteSource,
  TemplateGroupTree,
} from './project';

export {
  buildControlGridSegments,
  buildPointPositions,
  buildRectSegments,
  buildTexturedVertices,
  buildWireframeSegments,
  modelToClip,
} from './character/meshGeometry';

export {
  CHARACTER_VIEW_ZOOM_MAX,
  CHARACTER_VIEW_ZOOM_MIN,
  CharacterPreviewPlayer,
  DEFAULT_CHARACTER_VIEW,
  captureDeformerPoses,
  capturePoseVertices,
  clampCharacterViewZoom,
  computeCharacterViewTransform,
  createPreviewPlayer,
  evaluateDocumentPose,
  evaluatePreviewPose,
  modelToScreen,
  resolvePreviewParameters,
  sampleMotionParametersAt,
  screenToModel,
} from './character/previewRuntime';
export type {
  CharacterViewState,
  CharacterViewTransform,
  PreviewPlayerUpdate,
} from './character/previewRuntime';

export {
  cloneCharacterCanvas,
  cloneCharacterModelDocument,
  cloneCharacterModelProject,
  createDefaultCanvas,
  createEmptyCharacterDocument,
  createEmptyCharacterModelProject,
  estimateDataUrlBytes,
  findProjectImage,
  formatImageBytesLabel,
  getImageMap,
  getMissingStandardParameterIds,
  getModelActionNames,
  getStandardParameterDefs,
  imageExtensionFromDataUrl,
  imageFileForDataUrl,
  isModelAction,
  normalizeCharacterModelProject,
  parseCharacterModelProject,
  sanitizeImageName,
  summarizeCharacterModel,
  uniqueImageName,
  validateCharacterModelProject,
} from './character/projectModel';
export type {
  AutoMeshSettings as ProjectAutoMeshSettings,
  CharacterLayerMeta,
  CharacterModelProject,
  CharacterModelProjectStats,
  CharacterModelValidationIssue,
  CharacterProjectImage,
  ParseCharacterModelProjectResult,
} from './character/projectModel';

export {
  DEFAULT_AUTO_MESH_SETTINGS,
  addLayerWithAutoMesh,
  addVertexToMesh,
  autoGridVertexCount,
  barycentricInTriangle,
  computeDefaultPlacement,
  createUniqueModelId,
  deleteArtMesh,
  deleteLayer,
  deleteVerticesFromMesh,
  deriveAutoGridCells,
  duplicateArtMesh,
  expandPixelBounds,
  extractAlphaBounds,
  findDefaultKeyformIndex,
  findLayerDataUrl,
  generateAutoMesh,
  getLayerDrawOrder,
  getLockedMeshIds,
  meshVertexBounds,
  moveLayerInDrawOrder,
  moveMeshVertices,
  pixelBoundsToModelRect,
  regenerateAutoMesh,
  renameLayer,
  sanitizeModelId,
  triangleDoubleArea,
  updateLayerMeta,
  validateMeshTopology,
} from './character/meshOps';
export type {
  AddVertexResult,
  AutoMeshBuildInput,
  AutoMeshResult,
  AutoMeshSettings,
  DeleteLayerResult,
  DeleteVerticesResult,
  LayerImportInput,
  MeshOpResult,
  MeshTopologyIssue,
  ModelRect,
  MoveVerticesOptions,
  PixelBounds,
  RenameLayerResult,
} from './character/meshOps';

export { buildAtlasDocument, packFrames } from './atlas';
export type {
  BuildAtlasResult,
  PackFrameItem,
  PackOptions,
  PackPlacement,
  PackedAtlas,
} from './atlas';

export {
  hasErrors,
  summarizeIssues,
  validateAtlasDocument,
  validateLineTemplatesFile,
  validatePerformancePoolFile,
  validateProject,
  validateTuningFile,
} from './validation';
export type { ValidationIssue, ValidationSeverity } from './validation';

export {
  PERFORMANCE_EVENT_PRIORITY,
  compareLevelOpenness,
  createSimulationAssetResolver,
  fallbackScriptDurationMs,
  mulberry32,
  performancePriority,
  resolveAssetKey,
  simulatePerformance,
  simulateSequence,
  simulationAssetChain,
} from './simulation';
export type {
  SimulationAssetKind,
  SimulationAssetResolution,
  SimulationBondTransition,
  SimulationCandidateResult,
  SimulationFallbackReason,
  SimulationInput,
  SimulationMoodTransition,
  SimulationResult,
  SimulationSegment,
} from './simulation';

export {
  buildExport,
  createAtlasImageFile,
  exportAssetMappingFile,
  exportJsonText,
  exportLineTemplatesFile,
  exportPerformancePoolFile,
  exportTuningFile,
  parseProject,
  serializeProject,
} from './export';
export type { AssetMappingFile, ExportFile, ExportResult, ParseProjectResult } from './export';

export {
  GIF_MIN_CODE_SIZE,
  GIF_PALETTE_BLUE_LEVELS,
  GIF_PALETTE_COLOR_COUNT,
  GIF_PALETTE_GREEN_LEVELS,
  GIF_PALETTE_RED_LEVELS,
  GIF_TRANSPARENT_INDEX,
  buildGifPalette,
  encodeGifFrames,
  quantizeToPalette,
} from './gif';
export type { GifFrame, GifOptions } from './gif';
