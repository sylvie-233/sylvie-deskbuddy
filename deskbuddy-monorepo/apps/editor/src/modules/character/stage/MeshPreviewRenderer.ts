/**
 * WebGL2 角色模型预览渲染器：
 * - 按 zIndex 绘制 ArtMesh 纹理三角形（normal/add/multiply/screen、opacity）；
 * - 叠加线框、顶点、Warp 控制网格、Rotation 枢轴与框选预览；
 * - 坐标口径与 core/桌面一致（模型 y 向上，UV v 向下）。
 */
import {
  clipMeshByMask,
  getDeformerAncestorIndices,
  mapPointThroughDeformer,
  mapPointThroughDeformerChain,
  type CompiledCharacterModel,
  type CharacterPoseResult,
} from '@deskbuddy/core';
import type { CharacterViewState } from '../../../lib';
import { computeCharacterViewTransform, modelToScreen } from '../../../lib/character/previewRuntime';
import {
  buildControlGridSegments,
  buildPointPositions,
  buildRectSegments,
  buildTexturedVertices,
  buildWireframeSegments,
  modelToClip,
} from '../../../lib/character/meshGeometry';

export interface MeshPreviewScene {
  compiled: CompiledCharacterModel;
  pose: CharacterPoseResult;
  view: CharacterViewState;
  showWireframe: boolean;
  showDeformerGrid: boolean;
  selectedMeshId: string | null;
  selectedDeformerId: string | null;
  selectedVertices: readonly number[];
  highlightMeshIds?: readonly string[];
  highlightDeformerIds?: readonly string[];
  hiddenMeshIds?: readonly string[];
  rubberRect?: { x: number; y: number; width: number; height: number } | null;
  pivotPreview?: { x: number; y: number } | null;
}

type Rgba = readonly [number, number, number, number];

const COLOR_WIRE_DIM: Rgba = [0.45, 0.65, 0.85, 0.28];
const COLOR_WIRE_SELECTED: Rgba = [0.37, 0.92, 0.83, 0.95];
const COLOR_WIRE_HIGHLIGHT: Rgba = [0.98, 0.75, 0.28, 0.75];
const COLOR_POINT: Rgba = [0.58, 0.76, 0.96, 0.9];
const COLOR_POINT_SELECTED: Rgba = [0.99, 0.85, 0.35, 1];
const COLOR_DEFORMER: Rgba = [0.85, 0.55, 0.98, 0.5];
const COLOR_DEFORMER_SELECTED: Rgba = [0.99, 0.55, 0.95, 0.98];
const COLOR_RUBBER: Rgba = [0.37, 0.92, 0.83, 0.9];
const COLOR_PIVOT: Rgba = [0.99, 0.55, 0.95, 0.98];
const COLOR_MASK: Rgba = [0.99, 0.45, 0.42, 0.9];

const TEXTURED_VS = `#version 300 es
in vec2 aPos;
in vec2 aUv;
out vec2 vUv;
void main() {
  vUv = aUv;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const TEXTURED_FS = `#version 300 es
precision mediump float;
uniform sampler2D uImage;
uniform float uOpacity;
in vec2 vUv;
out vec4 outColor;
void main() {
  vec4 color = texture(uImage, vUv);
  outColor = vec4(color.rgb, color.a * uOpacity);
}`;

const FLAT_VS = `#version 300 es
in vec2 aPos;
uniform float uPointSize;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
  gl_PointSize = uPointSize;
}`;

const FLAT_FS = `#version 300 es
precision mediump float;
uniform vec4 uColor;
out vec4 outColor;
void main() {
  outColor = uColor;
}`;

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function linkProgram(
  gl: WebGL2RenderingContext,
  vertexSource: string,
  fragmentSource: string,
): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const program = gl.createProgram();
  if (!program) return null;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

export class MeshPreviewRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly supported: boolean;
  readonly error: string | null;

  private gl: WebGL2RenderingContext | null = null;
  private texturedProgram: WebGLProgram | null = null;
  private flatProgram: WebGLProgram | null = null;
  private texturedVao: WebGLVertexArrayObject | null = null;
  private texturedBuffer: WebGLBuffer | null = null;
  private indexBuffer: WebGLBuffer | null = null;
  private flatVao: WebGLVertexArrayObject | null = null;
  private flatBuffer: WebGLBuffer | null = null;
  private textures = new Map<string, WebGLTexture>();
  private cssWidth = 1;
  private cssHeight = 1;
  private dpr = 1;
  private disposed = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      this.supported = false;
      this.error = '当前浏览器不支持 WebGL2，无法显示角色模型预览';
      return;
    }
    this.gl = gl;
    const textured = linkProgram(gl, TEXTURED_VS, TEXTURED_FS);
    const flat = linkProgram(gl, FLAT_VS, FLAT_FS);
    if (!textured || !flat) {
      this.supported = false;
      this.error = 'WebGL2 着色器初始化失败';
      if (textured) gl.deleteProgram(textured);
      if (flat) gl.deleteProgram(flat);
      return;
    }
    this.texturedProgram = textured;
    this.flatProgram = flat;
    this.setupBuffers(gl);
    this.supported = true;
    this.error = null;
  }

  private setupBuffers(gl: WebGL2RenderingContext): void {
    const texturedVao = gl.createVertexArray();
    const texturedBuffer = gl.createBuffer();
    const indexBuffer = gl.createBuffer();
    if (texturedVao && texturedBuffer && indexBuffer && this.texturedProgram) {
      gl.bindVertexArray(texturedVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, texturedBuffer);
      const stride = 4 * Float32Array.BYTES_PER_ELEMENT;
      const posLoc = gl.getAttribLocation(this.texturedProgram, 'aPos');
      const uvLoc = gl.getAttribLocation(this.texturedProgram, 'aUv');
      if (posLoc >= 0) {
        gl.enableVertexAttribArray(posLoc);
        gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, stride, 0);
      }
      if (uvLoc >= 0) {
        gl.enableVertexAttribArray(uvLoc);
        gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, stride, 2 * Float32Array.BYTES_PER_ELEMENT);
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
      gl.bindVertexArray(null);
    }
    this.texturedVao = texturedVao;
    this.texturedBuffer = texturedBuffer;
    this.indexBuffer = indexBuffer;

    const flatVao = gl.createVertexArray();
    const flatBuffer = gl.createBuffer();
    if (flatVao && flatBuffer && this.flatProgram) {
      gl.bindVertexArray(flatVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, flatBuffer);
      const posLoc = gl.getAttribLocation(this.flatProgram, 'aPos');
      if (posLoc >= 0) {
        gl.enableVertexAttribArray(posLoc);
        gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
      }
      gl.bindVertexArray(null);
    }
    this.flatVao = flatVao;
    this.flatBuffer = flatBuffer;
  }

  /** 设置 CSS 尺寸与设备像素比 */
  resize(cssWidth: number, cssHeight: number, dpr = 1): void {
    const width = Math.max(1, Math.round(cssWidth));
    const height = Math.max(1, Math.round(cssHeight));
    const ratio = Math.min(3, Math.max(1, Number.isFinite(dpr) ? dpr : 1));
    this.cssWidth = width;
    this.cssHeight = height;
    this.dpr = ratio;
    const pixelWidth = Math.max(1, Math.round(width * ratio));
    const pixelHeight = Math.max(1, Math.round(height * ratio));
    if (this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight) {
      this.canvas.width = pixelWidth;
      this.canvas.height = pixelHeight;
    }
  }

  get viewportCssWidth(): number {
    return this.cssWidth;
  }

  get viewportCssHeight(): number {
    return this.cssHeight;
  }

  /** 上传/替换图片纹理 */
  setImage(name: string, source: TexImageSource): void {
    const gl = this.gl;
    if (!gl || !this.supported) return;
    const existing = this.textures.get(name);
    if (existing) gl.deleteTexture(existing);
    const texture = gl.createTexture();
    if (!texture) return;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    this.textures.set(name, texture);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  removeImage(name: string): void {
    const gl = this.gl;
    const texture = this.textures.get(name);
    if (!gl || !texture) return;
    gl.deleteTexture(texture);
    this.textures.delete(name);
  }

  hasImage(name: string): boolean {
    return this.textures.has(name);
  }

  render(scene: MeshPreviewScene): void {
    const gl = this.gl;
    const texturedProgram = this.texturedProgram;
    const flatProgram = this.flatProgram;
    if (!gl || !texturedProgram || !flatProgram || !this.supported || this.disposed) return;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);

    const canvas = scene.compiled.document.canvas;
    const transform = computeCharacterViewTransform(canvas, this.cssWidth, this.cssHeight, scene.view);
    const hidden = new Set(scene.hiddenMeshIds ?? []);
    const highlighted = new Set(scene.highlightMeshIds ?? []);
    const highlightedDeformers = new Set(scene.highlightDeformerIds ?? []);

    // ── 1) 纹理网格（compiled.meshes 已按 zIndex 升序）──
    const meshIndexById = new Map<string, number>();
    scene.compiled.meshes.forEach((compiledMesh, meshIndex) => {
      meshIndexById.set(compiledMesh.mesh.id, meshIndex);
    });
    gl.useProgram(texturedProgram);
    gl.uniform1i(gl.getUniformLocation(texturedProgram, 'uImage'), 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(this.texturedVao);
    for (let index = 0; index < scene.compiled.meshes.length; index += 1) {
      const compiledMesh = scene.compiled.meshes[index];
      if (!compiledMesh) continue;
      const mesh = compiledMesh.mesh;
      const isMaskMesh = mesh.isMask === true;
      if (hidden.has(mesh.id)) continue;
      const texture = this.textures.get(mesh.image);
      const poseVertices = scene.pose.meshVertices[index];
      if (!texture || !poseVertices) continue;
      // 遮罩网格仅用于裁剪其他网格，不直接绘制
      if (isMaskMesh) continue;
      let renderVertices: ArrayLike<number> = poseVertices;
      let renderUv: readonly number[] = mesh.uv;
      let renderIndices: readonly number[] = mesh.indices;
      if (mesh.mask) {
        const maskIndex = meshIndexById.get(mesh.mask.meshId);
        const maskCompiled = maskIndex !== undefined ? scene.compiled.meshes[maskIndex] : undefined;
        const maskPose = maskIndex !== undefined ? scene.pose.meshVertices[maskIndex] : undefined;
        if (!maskCompiled || !maskPose || maskCompiled.mesh.isMask !== true) continue;
        const clipped = clipMeshByMask(
          { vertices: poseVertices, uv: mesh.uv, indices: mesh.indices },
          { vertices: maskPose, uv: maskCompiled.mesh.uv, indices: maskCompiled.mesh.indices },
        );
        if (clipped.indices.length < 3) continue;
        renderVertices = clipped.vertices;
        renderUv = clipped.uv;
        renderIndices = clipped.indices;
      }
      const vertices = buildTexturedVertices(renderUv, renderVertices, transform);
      const indices = renderIndices;
      if (vertices.length === 0 || indices.length < 3 || !this.texturedBuffer || !this.indexBuffer) continue;
      if (indices.length > 65535) continue;

      gl.bindBuffer(gl.ARRAY_BUFFER, this.texturedBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.DYNAMIC_DRAW);
      const indexData = new Uint16Array(indices.length);
      for (let i = 0; i < indices.length; i += 1) indexData[i] = indices[i] ?? 0;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indexData, gl.DYNAMIC_DRAW);

      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1f(gl.getUniformLocation(texturedProgram, 'uOpacity'), mesh.opacity * compiledMesh.groupOpacity);
      this.applyBlendMode(gl, mesh.blendMode);
      gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_SHORT, 0);
    }
    gl.bindVertexArray(null);

    // ── 2) 叠加层（线框/顶点/控制网格/框选）──
    gl.useProgram(flatProgram);
    gl.bindVertexArray(this.flatVao);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const colorLoc = this.flatProgram ? gl.getUniformLocation(this.flatProgram, 'uColor') : null;
    const sizeLoc = this.flatProgram ? gl.getUniformLocation(this.flatProgram, 'uPointSize') : null;

    const drawSegments = (segments: Float32Array, color: Rgba): void => {
      if (segments.length < 4 || !this.flatBuffer) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.flatBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, segments, gl.DYNAMIC_DRAW);
      if (colorLoc) gl.uniform4f(colorLoc, color[0], color[1], color[2], color[3]);
      if (sizeLoc) gl.uniform1f(sizeLoc, 1);
      gl.drawArrays(gl.LINES, 0, segments.length / 2);
    };
    const drawPoints = (points: Float32Array, color: Rgba, size: number): void => {
      if (points.length < 2 || !this.flatBuffer) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.flatBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, points, gl.DYNAMIC_DRAW);
      if (colorLoc) gl.uniform4f(colorLoc, color[0], color[1], color[2], color[3]);
      if (sizeLoc) gl.uniform1f(sizeLoc, size * this.dpr);
      gl.drawArrays(gl.POINTS, 0, points.length / 2);
    };

    // 网格线框
    for (let index = 0; index < scene.compiled.meshes.length; index += 1) {
      const compiledMesh = scene.compiled.meshes[index];
      if (!compiledMesh) continue;
      const mesh = compiledMesh.mesh;
      if (hidden.has(mesh.id)) continue;
      const selected = mesh.id === scene.selectedMeshId;
      const highlightedMesh = highlighted.has(mesh.id);
      const isMaskMesh = mesh.isMask === true;
      // 遮罩网格始终显示辅助线框，便于选择和编辑遮罩区域
      if (!scene.showWireframe && !selected && !highlightedMesh && !isMaskMesh) continue;
      const poseVertices = scene.pose.meshVertices[index];
      if (!poseVertices) continue;
      const segments = buildWireframeSegments(poseVertices, mesh.indices, transform);
      const color = selected
        ? COLOR_WIRE_SELECTED
        : highlightedMesh
          ? COLOR_WIRE_HIGHLIGHT
          : isMaskMesh
            ? COLOR_MASK
            : COLOR_WIRE_DIM;
      drawSegments(segments, color);
      if (selected) {
        const points = buildPointPositions(poseVertices, transform);
        drawPoints(points, COLOR_POINT, 4);
        const selectedPoints = buildPointPositions(poseVertices, transform, scene.selectedVertices);
        drawPoints(selectedPoints, COLOR_POINT_SELECTED, 9);
      }
    }

    // 变形器控制网格 / 枢轴
    for (let index = 0; index < scene.compiled.deformers.length; index += 1) {
      const compiledDeformer = scene.compiled.deformers[index];
      if (!compiledDeformer) continue;
      const selected = compiledDeformer.deformer.id === scene.selectedDeformerId;
      const childHighlighted = highlightedDeformers.has(compiledDeformer.deformer.id);
      if (!selected && !childHighlighted && !scene.showDeformerGrid) continue;
      const pose = scene.pose.deformerPoses[index];
      if (!pose) continue;
      const ancestorChain = getDeformerAncestorIndices(scene.compiled, index);
      const toRoot = (x: number, y: number) =>
        mapPointThroughDeformerChain(scene.compiled, scene.pose, ancestorChain, x, y);
      if (compiledDeformer.type === 'warp') {
        const { cols, rows } = compiledDeformer.deformer;
        const displayed = new Float64Array(pose.length);
        for (let i = 0; i + 1 < pose.length; i += 2) {
          const mapped = toRoot(pose[i] ?? 0, pose[i + 1] ?? 0);
          displayed[i] = mapped.x;
          displayed[i + 1] = mapped.y;
        }
        const segments = buildControlGridSegments(displayed, cols, rows, transform);
        const gridColor = selected
          ? COLOR_DEFORMER_SELECTED
          : childHighlighted
            ? COLOR_WIRE_HIGHLIGHT
            : COLOR_DEFORMER;
        drawSegments(segments, gridColor);
        const points = buildPointPositions(displayed, transform);
        drawPoints(points, gridColor, selected ? 8 : childHighlighted ? 6 : 5);
      } else {
        const pivotLocal = compiledDeformer.deformer.pivot;
        const pivot = toRoot(pivotLocal.x, pivotLocal.y);
        const radius = Math.max(10, 14 / Math.max(0.01, transform.scale));
        const segments: number[] = [];
        const steps = 32;
        for (let i = 0; i < steps; i += 1) {
          const a0 = (i / steps) * Math.PI * 2;
          const a1 = ((i + 1) / steps) * Math.PI * 2;
          const p0 = modelToClip(
            transform,
            pivot.x + Math.cos(a0) * radius,
            pivot.y + Math.sin(a0) * radius,
          );
          const p1 = modelToClip(
            transform,
            pivot.x + Math.cos(a1) * radius,
            pivot.y + Math.sin(a1) * radius,
          );
          segments.push(p0.x, p0.y, p1.x, p1.y);
        }
        // 旋转 / 缩放手柄：沿局部 +X 方向固定模型长度，经本节点姿态与祖先链映射
        const handleLength = 28 / Math.max(0.01, transform.scale);
        const localHandle = mapPointThroughDeformer(
          compiledDeformer,
          pose,
          pivotLocal.x + handleLength,
          pivotLocal.y,
        );
        const handle = toRoot(localHandle.x, localHandle.y);
        const centerClip = modelToClip(transform, pivot.x, pivot.y);
        const handleClip = modelToClip(transform, handle.x, handle.y);
        segments.push(centerClip.x, centerClip.y, handleClip.x, handleClip.y);
        segments.push(centerClip.x - 0.025, centerClip.y, centerClip.x + 0.025, centerClip.y);
        segments.push(centerClip.x, centerClip.y - 0.025, centerClip.x, centerClip.y + 0.025);
        const color = selected
          ? COLOR_DEFORMER_SELECTED
          : childHighlighted
            ? COLOR_WIRE_HIGHLIGHT
            : COLOR_DEFORMER;
        drawSegments(Float32Array.from(segments), color);
        drawPoints(Float32Array.from([centerClip.x, centerClip.y]), color, 9);
        drawPoints(Float32Array.from([handleClip.x, handleClip.y]), color, selected ? 8 : 6);
      }
    }

    // 框选创建变形器
    if (scene.rubberRect) {
      drawSegments(buildRectSegments(scene.rubberRect, transform), COLOR_RUBBER);
    }
    if (scene.pivotPreview) {
      const point = modelToClip(transform, scene.pivotPreview.x, scene.pivotPreview.y);
      drawPoints(Float32Array.from([point.x, point.y]), COLOR_PIVOT, 10);
    }

    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  private applyBlendMode(gl: WebGL2RenderingContext, mode: string): void {
    gl.blendEquation(gl.FUNC_ADD);
    switch (mode) {
      case 'add':
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ONE, gl.ONE);
        break;
      case 'multiply':
        gl.blendFuncSeparate(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        break;
      case 'screen':
        gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_COLOR, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        break;
      case 'normal':
      default:
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        break;
    }
  }

  /** 便于调试/命中测试：模型坐标 → 屏幕 CSS 坐标 */
  modelPointToScreen(
    document: CompiledCharacterModel['document'],
    view: CharacterViewState,
    x: number,
    y: number,
  ): { x: number; y: number } {
    const transform = computeCharacterViewTransform(document.canvas, this.cssWidth, this.cssHeight, view);
    return modelToScreen(transform, x, y);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    if (!gl) return;
    for (const texture of this.textures.values()) gl.deleteTexture(texture);
    this.textures.clear();
    if (this.texturedVao) gl.deleteVertexArray(this.texturedVao);
    if (this.flatVao) gl.deleteVertexArray(this.flatVao);
    if (this.texturedBuffer) gl.deleteBuffer(this.texturedBuffer);
    if (this.indexBuffer) gl.deleteBuffer(this.indexBuffer);
    if (this.flatBuffer) gl.deleteBuffer(this.flatBuffer);
    if (this.texturedProgram) gl.deleteProgram(this.texturedProgram);
    if (this.flatProgram) gl.deleteProgram(this.flatProgram);
    this.gl = null;
  }
}
