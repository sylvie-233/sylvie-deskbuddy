/** 角色模型文件当前写出的格式版本（1.x；1.0/1.1 文档向后兼容，编辑器/导出升级到 1.2） */
export const CHARACTER_MODEL_FORMAT_VERSION = '1.2.0';

/** 角色模型包 v1 上限（与文档 3.14 保持一致） */
export const CHARACTER_MODEL_LIMITS = {
  formatMajor: 1,
  modelJsonBytes: 8 * 1024 * 1024,
  imageCount: 32,
  imageBytes: 16 * 1024 * 1024,
  totalImageBytes: 32 * 1024 * 1024,
  maxArtMeshes: 120,
  maxLayerGroups: 32,
  maxLayerGroupDepth: 8,
  maxVerticesPerMesh: 1000,
  maxTotalVertices: 12000,
  maxTotalTriangles: 24000,
  maxDeformers: 64,
  maxDeformerDepth: 8,
  maxWarpCols: 8,
  maxWarpRows: 8,
  maxTotalControlPoints: 4000,
  maxParameters: 64,
  maxBindings: 3,
  minKeysPerAxis: 2,
  maxKeysPerAxis: 5,
  maxKeyforms: 64,
  maxMotions: 400,
  maxTracksPerMotion: 64,
  maxKeysPerTrack: 256,
  maxEventsPerMotion: 32,
  maxExpressions: 64,
  maxPhysics: 32,
  maxPhysicsInputs: 4,
} as const;

/** 模型内部 id、参数、动作的通用安全标识符 */
export const CHARACTER_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/;
/** 动作 action 标识符（不能包含 : / .，兼容素材回退键与文件名） */
export const CHARACTER_ACTION_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{1,31}$/;
/** 图片文件相对路径 */
export const CHARACTER_IMAGE_FILE_PATTERN = /^textures\/[A-Za-z0-9_-]+\.(png|webp|jpg|jpeg)$/;

export const CHARACTER_CANVAS_DEFAULT = { width: 300, height: 340, originX: 150, originY: 177 } as const;
