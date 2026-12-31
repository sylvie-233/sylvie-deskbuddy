import Phaser from 'phaser';
import type { PetEmotion } from '@deskbuddy/types';
import { PET_EMOTIONS } from '@deskbuddy/core';
import { normalizePlaceholderEffectName } from './sceneUtils';

/**
 * 占位角色与占位特效的配色（薰衣草 + 蜜桃主题，与桌面端设计变量保持一致）。
 * 所有颜色均为 0xRRGGBB，便于 Phaser Graphics 直接使用。
 */
export const PLACEHOLDER_PALETTE = {
  outline: 0x4a3b5c,
  shadow: 0x3b2d4f,
  hair: 0x9b85d6,
  hairDark: 0x7c66bd,
  hairLight: 0xc7b8f2,
  earInner: 0xf4b8c8,
  face: 0xffe6d5,
  faceShadow: 0xf7cdb8,
  eye: 0x3b2d4f,
  blush: 0xff9fb5,
  mouth: 0x6b4355,
  tongue: 0xff8fa3,
  outfit: 0xb9a7e8,
  outfitDark: 0x8e7bd0,
  belly: 0xfff4e8,
  collar: 0xffb38a,
  bow: 0xff8f6b,
  paw: 0xffeadb,
  pawPad: 0xffb3c1,
  tailTip: 0xfff4e8,
  tear: 0x7cc4ff,
  anger: 0xff6b6b,
  listening: 0xffb38a,
  white: 0xffffff,
  starYellow: 0xffe066,
  starCream: 0xfff1a8,
  starGold: 0xffc857,
  heartPink: 0xff8fa3,
  heartRose: 0xff7096,
  heartLight: 0xffb3c1,
  mint: 0x9fe3d0,
  sky: 0x8fc7ff,
  bubble: 0x7c66bd,
} as const;

const PET_EMOTION_SET = new Set<string>(PET_EMOTIONS);

/** 占位角色构造参数：设计尺寸与可选的中心点（默认画布水平居中、高度 52% 处） */
export interface PlaceholderCharacterOptions {
  width: number;
  height: number;
  centerX?: number;
  centerY?: number;
}

/** 占位特效播放参数 */
export interface PlaceholderEffectOptions {
  /** 表现强度：影响数量与缩放，默认 1，取值会被钳制到 0.25~2.5 */
  intensity?: number;
}

type AddTween = (config: Phaser.Types.Tweens.TweenBuilderConfig) => void;

interface EffectRecord {
  container: Phaser.GameObjects.Container;
  tweens: Phaser.Tweens.Tween[];
  timer: Phaser.Time.TimerEvent | null;
  disposed: boolean;
}

/** 确定性伪随机数生成器：保证占位特效每次播放的分布稳定可复现 */
class EffectRandom {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  next(): number {
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    return this.state / 0x100000000;
  }

  range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }
}

function createStarPoints(
  outerRadius: number,
  innerRadius: number,
  points: number,
  rotation: number,
): Phaser.Math.Vector2[] {
  const result: Phaser.Math.Vector2[] = [];
  const step = Math.PI / points;
  for (let i = 0; i < points * 2; i += 1) {
    const radius = i % 2 === 0 ? outerRadius : innerRadius;
    const angle = rotation + i * step;
    result.push(new Phaser.Math.Vector2(Math.cos(angle) * radius, Math.sin(angle) * radius));
  }
  return result;
}

function drawSparkleShape(g: Phaser.GameObjects.Graphics, size: number, color: number, alpha = 1): void {
  g.fillStyle(color, alpha);
  g.fillPoints(createStarPoints(size, size * 0.3, 4, -Math.PI / 2), true);
}

function drawStarShape(g: Phaser.GameObjects.Graphics, size: number, color: number, alpha = 1): void {
  g.fillStyle(color, alpha);
  g.fillPoints(createStarPoints(size, size * 0.46, 5, -Math.PI / 2), true);
}

function drawHeartShape(g: Phaser.GameObjects.Graphics, size: number, color: number, alpha = 1): void {
  g.fillStyle(color, alpha);
  g.fillCircle(-size * 0.42, -size * 0.28, size * 0.5);
  g.fillCircle(size * 0.42, -size * 0.28, size * 0.5);
  g.fillTriangle(-size * 0.88, -size * 0.1, size * 0.88, -size * 0.1, 0, size * 0.95);
}

function drawSweatDrop(g: Phaser.GameObjects.Graphics, size: number, color: number, alpha = 0.95): void {
  g.fillStyle(color, alpha);
  g.fillCircle(0, size * 0.3, size * 0.55);
  g.fillTriangle(-size * 0.48, size * 0.16, size * 0.48, size * 0.16, 0, -size * 0.9);
  g.fillStyle(PLACEHOLDER_PALETTE.white, Math.min(0.85, alpha * 0.75));
  g.fillCircle(-size * 0.16, size * 0.18, size * 0.16);
}

/**
 * 程序化绘制的占位猫耳伙伴：
 * - 支持 11 种表情、眨眼、说话口型、倾听提示；
 * - 暴露 root / head / pawLeft / pawRight / tail 供 PetScene 做动作补间；
 * - 内部只使用 Graphics + Container，不依赖任何外部美术资源。
 */
export class PlaceholderCharacter {
  readonly root: Phaser.GameObjects.Container;
  readonly shadow: Phaser.GameObjects.Graphics;
  readonly head: Phaser.GameObjects.Container;
  readonly pawLeft: Phaser.GameObjects.Container;
  readonly pawRight: Phaser.GameObjects.Container;
  readonly tail: Phaser.GameObjects.Container;
  readonly baseX: number;
  readonly baseY: number;
  readonly headBaseX = 0;
  readonly headBaseY = -45;
  readonly pawLeftBaseX = -64;
  readonly pawLeftBaseY = 64;
  readonly pawLeftBaseAngle = 24;
  readonly pawRightBaseX = 64;
  readonly pawRightBaseY = 64;
  readonly pawRightBaseAngle = -24;

  private readonly face: Phaser.GameObjects.Graphics;
  private readonly listeningIcon: Phaser.GameObjects.Graphics;
  private emotionValue: PetEmotion = 'neutral';
  private blink = false;
  private speaking = false;
  private mouthOpenness = 0;
  private listening = false;
  private visibleState = true;
  private destroyed = false;

  constructor(scene: Phaser.Scene, options: PlaceholderCharacterOptions) {
    this.baseX = options.centerX ?? options.width / 2;
    this.baseY = options.centerY ?? Math.round(options.height * 0.52);

    // 地面椭圆阴影独立于角色 root，避免跳跃动作把影子一起带飞
    this.shadow = scene.add.graphics().setDepth(4);
    this.drawShadow();

    this.root = scene.add.container(this.baseX, this.baseY).setDepth(10);

    this.tail = scene.add.container(48, 96);
    const tailGraphics = scene.add.graphics();
    this.drawTail(tailGraphics);
    this.tail.add(tailGraphics);
    this.root.add(this.tail);

    const bodyGraphics = scene.add.graphics();
    this.drawBody(bodyGraphics);
    this.root.add(bodyGraphics);

    this.head = scene.add.container(this.headBaseX, this.headBaseY);
    const headBaseGraphics = scene.add.graphics();
    this.drawHeadBase(headBaseGraphics);
    this.head.add(headBaseGraphics);

    this.face = scene.add.graphics();
    this.head.add(this.face);

    this.listeningIcon = scene.add.graphics();
    this.drawListeningIcon(this.listeningIcon);
    this.listeningIcon.setVisible(false);
    this.head.add(this.listeningIcon);

    this.root.add(this.head);

    // 手臂绘制在头部之后：挥手/指/托腮时爪子会叠在头发前方，不会被遮住
    this.pawLeft = scene.add
      .container(this.pawLeftBaseX, this.pawLeftBaseY)
      .setAngle(this.pawLeftBaseAngle);
    const leftArmGraphics = scene.add.graphics();
    this.drawArm(leftArmGraphics);
    this.pawLeft.add(leftArmGraphics);
    this.root.add(this.pawLeft);

    this.pawRight = scene.add
      .container(this.pawRightBaseX, this.pawRightBaseY)
      .setAngle(this.pawRightBaseAngle);
    const rightArmGraphics = scene.add.graphics();
    this.drawArm(rightArmGraphics);
    this.pawRight.add(rightArmGraphics);
    this.root.add(this.pawRight);

    this.redrawFace();
  }

  get emotion(): PetEmotion {
    return this.emotionValue;
  }

  get isDestroyed(): boolean {
    return this.destroyed;
  }

  setEmotion(emotion: PetEmotion): void {
    if (this.destroyed || !PET_EMOTION_SET.has(emotion)) return;
    if (this.emotionValue === emotion) return;
    this.emotionValue = emotion;
    this.redrawFace();
  }

  setBlink(blink: boolean): void {
    if (this.destroyed || this.blink === blink) return;
    this.blink = blink;
    this.redrawFace();
  }

  setSpeaking(speaking: boolean): void {
    if (this.destroyed) return;
    const next = Boolean(speaking);
    if (!next) this.mouthOpenness = 0;
    if (this.speaking === next && next) return;
    this.speaking = next;
    this.redrawFace();
  }

  /** 兼容旧接口：开口为 1、闭合为 0 */
  setMouthOpen(open: boolean): void {
    this.setMouthOpenness(open ? 1 : 0);
  }

  /** 设置说话时的嘴部开合度（0 闭合 ~ 1 最大张开），便于形成明显的口型动画 */
  setMouthOpenness(openness: number): void {
    if (this.destroyed) return;
    const clamped = Number.isFinite(openness) ? Math.min(1, Math.max(0, openness)) : 0;
    const next = Math.round(clamped * 100) / 100;
    if (this.mouthOpenness === next) return;
    this.mouthOpenness = next;
    this.redrawFace();
  }

  setListening(listening: boolean): void {
    if (this.destroyed) return;
    const next = Boolean(listening);
    if (this.listening === next) return;
    this.listening = next;
    this.listeningIcon.setVisible(next);
  }

  get visible(): boolean {
    return this.visibleState;
  }

  setVisible(visible: boolean): void {
    if (this.destroyed) return;
    this.visibleState = Boolean(visible);
    this.root.setVisible(this.visibleState);
    this.shadow.setVisible(this.visibleState);
  }

  /** 恢复中立姿态（并清除眨眼状态），用于动作开始/结束以及待机循环重启 */
  resetPose(): void {
    if (this.destroyed) return;
    this.root.setPosition(this.baseX, this.baseY).setAngle(0).setScale(1, 1).setAlpha(1);
    this.head.setPosition(this.headBaseX, this.headBaseY).setAngle(0);
    this.tail.setAngle(0);
    this.pawLeft.setPosition(this.pawLeftBaseX, this.pawLeftBaseY).setAngle(this.pawLeftBaseAngle);
    this.pawRight.setPosition(this.pawRightBaseX, this.pawRightBaseY).setAngle(this.pawRightBaseAngle);
    if (this.blink) {
      this.blink = false;
      this.redrawFace();
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.root.destroy();
    this.shadow.destroy();
  }

  // ── 绘制：阴影 / 尾巴 / 身体 / 手臂 / 头部 ────────────────────────────

  private drawShadow(): void {
    const g = this.shadow;
    g.clear();
    g.fillStyle(PLACEHOLDER_PALETTE.shadow, 0.08);
    g.fillEllipse(this.baseX, this.baseY + 146, 174, 30);
    g.fillStyle(PLACEHOLDER_PALETTE.shadow, 0.12);
    g.fillEllipse(this.baseX, this.baseY + 144, 136, 22);
  }

  private drawTail(g: Phaser.GameObjects.Graphics): void {
    const samples = 14;
    const points: Array<{ x: number; y: number; r: number }> = [];
    for (let i = 0; i <= samples; i += 1) {
      const t = i / samples;
      const inv = 1 - t;
      const x = inv * inv * 0 + 2 * inv * t * 74 + t * t * 46;
      const y = inv * inv * 0 + 2 * inv * t * -6 + t * t * -88;
      const r = 14 - t * 5;
      points.push({ x, y, r });
    }
    g.clear();
    g.fillStyle(PLACEHOLDER_PALETTE.hairDark, 1);
    for (const p of points) {
      g.fillCircle(p.x, p.y, p.r + 3);
    }
    g.fillStyle(PLACEHOLDER_PALETTE.hair, 1);
    for (const p of points) {
      g.fillCircle(p.x, p.y, p.r);
    }
    g.fillStyle(PLACEHOLDER_PALETTE.tailTip, 1);
    for (let i = samples - 4; i <= samples; i += 1) {
      const p = points[i];
      if (p) g.fillCircle(p.x, p.y, p.r * 0.9);
    }
  }

  private drawBody(g: Phaser.GameObjects.Graphics): void {
    g.clear();
    // 裙装/身体轮廓
    g.fillStyle(PLACEHOLDER_PALETTE.outfitDark, 1);
    g.fillEllipse(0, 82, 144, 118);
    g.fillStyle(PLACEHOLDER_PALETTE.outfit, 1);
    g.fillEllipse(0, 82, 136, 110);
    // 腹部浅色区域
    g.fillStyle(PLACEHOLDER_PALETTE.belly, 1);
    g.fillEllipse(0, 94, 78, 66);
    // 领巾
    g.fillStyle(PLACEHOLDER_PALETTE.collar, 1);
    g.fillEllipse(0, 32, 106, 28);
    // 领结
    g.fillStyle(PLACEHOLDER_PALETTE.bow, 1);
    g.fillTriangle(0, 34, -22, 22, -22, 46);
    g.fillTriangle(0, 34, 22, 22, 22, 46);
    g.fillStyle(PLACEHOLDER_PALETTE.collar, 1);
    g.fillCircle(0, 34, 6);
    // 胸口小爱心
    drawHeartAt(g, 0, 96, 11, PLACEHOLDER_PALETTE.blush, 0.85);
    // 双脚
    g.fillStyle(PLACEHOLDER_PALETTE.outfitDark, 1);
    g.fillEllipse(-38, 135, 46, 30);
    g.fillEllipse(38, 135, 46, 30);
    g.fillStyle(PLACEHOLDER_PALETTE.paw, 1);
    g.fillEllipse(-38, 133, 40, 25);
    g.fillEllipse(38, 133, 40, 25);
    g.fillStyle(PLACEHOLDER_PALETTE.pawPad, 0.85);
    g.fillCircle(-46, 133, 3.2);
    g.fillCircle(-38, 130, 3.2);
    g.fillCircle(-30, 133, 3.2);
    g.fillCircle(30, 133, 3.2);
    g.fillCircle(38, 130, 3.2);
    g.fillCircle(46, 133, 3.2);
  }

  private drawArm(g: Phaser.GameObjects.Graphics): void {
    g.clear();
    g.fillStyle(PLACEHOLDER_PALETTE.outfitDark, 1);
    g.fillEllipse(0, 18, 32, 58);
    g.fillStyle(PLACEHOLDER_PALETTE.outfit, 1);
    g.fillEllipse(0, 18, 26, 52);
    g.fillStyle(PLACEHOLDER_PALETTE.paw, 1);
    g.fillCircle(0, 42, 15);
    g.fillStyle(PLACEHOLDER_PALETTE.pawPad, 0.9);
    g.fillCircle(0, 44, 5);
    g.fillCircle(-6, 37, 2.6);
    g.fillCircle(5, 36, 2.6);
    g.fillCircle(0, 33, 2.6);
  }

  private drawHeadBase(g: Phaser.GameObjects.Graphics): void {
    g.clear();
    const p = PLACEHOLDER_PALETTE;

    // 猫耳（外耳 → 内耳高光 → 粉色耳内）
    g.fillStyle(p.hairDark, 1);
    g.fillTriangle(-60, -36, -88, -124, -18, -62);
    g.fillTriangle(60, -36, 88, -124, 18, -62);
    g.fillStyle(p.hair, 1);
    g.fillTriangle(-56, -40, -79, -113, -25, -64);
    g.fillTriangle(56, -40, 79, -113, 25, -64);
    g.fillStyle(p.earInner, 1);
    g.fillTriangle(-58, -58, -70, -102, -36, -70);
    g.fillTriangle(58, -58, 70, -102, 36, -70);

    // 后发与头部轮廓
    g.fillStyle(p.hairDark, 1);
    g.fillEllipse(0, -2, 176, 156);
    g.fillStyle(p.hair, 1);
    g.fillEllipse(0, -2, 168, 148);

    // 脸部
    g.fillStyle(p.faceShadow, 1);
    g.fillEllipse(0, 10, 134, 118);
    g.fillStyle(p.face, 1);
    g.fillEllipse(0, 8, 128, 112);

    // 刘海（三簇圆润发束）
    g.fillStyle(p.hair, 1);
    g.fillEllipse(-38, -28, 62, 44);
    g.fillEllipse(38, -28, 62, 44);
    g.fillEllipse(0, -36, 72, 46);
    // 高光
    g.fillStyle(p.hairLight, 0.6);
    g.fillEllipse(-42, -52, 38, 13);
    // 两侧鬓发
    g.fillStyle(p.hairDark, 1);
    g.fillEllipse(-68, 20, 30, 90);
    g.fillEllipse(68, 20, 30, 90);
    g.fillStyle(p.hair, 1);
    g.fillEllipse(-68, 18, 24, 84);
    g.fillEllipse(68, 18, 24, 84);

    // 右侧蝴蝶结
    g.fillStyle(p.bow, 1);
    g.fillTriangle(74, -58, 52, -73, 52, -43);
    g.fillTriangle(74, -58, 96, -73, 96, -43);
    g.fillStyle(p.collar, 1);
    g.fillCircle(74, -58, 7);

    // 小呆毛
    g.lineStyle(6, p.hairDark, 1);
    g.beginPath();
    g.arc(2, -86, 14, Math.PI * 1.05, Math.PI * 1.75);
    g.strokePath();
  }

  private drawListeningIcon(g: Phaser.GameObjects.Graphics): void {
    g.clear();
    const p = PLACEHOLDER_PALETTE;
    g.lineStyle(4, p.listening, 0.9);
    g.beginPath();
    g.arc(86, -38, 12, -Math.PI * 0.42, Math.PI * 0.42);
    g.strokePath();
    g.beginPath();
    g.arc(86, -38, 22, -Math.PI * 0.42, Math.PI * 0.42);
    g.strokePath();
    g.fillStyle(p.listening, 0.95);
    g.fillCircle(80, -38, 4.5);
  }

  // ── 绘制：表情（眼睛 / 眉毛 / 嘴 / 腮红 / 附加符号）───────────────────

  private redrawFace(): void {
    if (this.destroyed) return;
    const g = this.face;
    const emotion = this.emotionValue;
    g.clear();

    if (this.blink) {
      this.drawBlush(g, emotion);
      this.drawClosedEyes(g);
      this.drawMouth(g, emotion, this.speaking, this.mouthOpenness);
      this.drawExpressionExtras(g, emotion);
      return;
    }

    this.drawBlush(g, emotion);
    this.drawBrows(g, emotion);
    this.drawEyes(g, emotion);
    this.drawMouth(g, emotion, this.speaking, this.mouthOpenness);
    this.drawExpressionExtras(g, emotion);
  }

  private drawBlush(g: Phaser.GameObjects.Graphics, emotion: PetEmotion): void {
    const p = PLACEHOLDER_PALETTE;
    const alpha =
      emotion === 'shy' ? 0.7 : emotion === 'happy' || emotion === 'excited' ? 0.46 : emotion === 'sad' || emotion === 'annoyed' ? 0 : 0.26;
    if (alpha <= 0) return;
    g.fillStyle(p.blush, alpha);
    g.fillEllipse(-50, 30, 24, 11);
    g.fillEllipse(50, 30, 24, 11);
    if (emotion === 'shy') {
      g.lineStyle(2, 0xff7f9e, 0.85);
      for (const side of [-1, 1]) {
        const cx = side * 50;
        g.lineBetween(cx - 5, 32, cx - 1, 26);
        g.lineBetween(cx + 1, 32, cx + 5, 26);
      }
    }
  }

  private drawClosedEyes(g: Phaser.GameObjects.Graphics): void {
    const p = PLACEHOLDER_PALETTE;
    g.lineStyle(5, p.eye, 1);
    for (const x of [-29, 29]) {
      g.beginPath();
      g.arc(x, 10, 10, Math.PI * 0.15, Math.PI * 0.85);
      g.strokePath();
    }
  }

  private drawBrows(g: Phaser.GameObjects.Graphics, emotion: PetEmotion): void {
    const p = PLACEHOLDER_PALETTE;
    const browseColor = p.hairDark;
    g.lineStyle(4, browseColor, 0.95);
    switch (emotion) {
      case 'thinking':
        g.lineBetween(-41, -18, -19, -20);
        g.lineBetween(18, -27, 40, -22);
        break;
      case 'confused':
        g.lineBetween(-42, -23, -18, -24);
        g.lineBetween(18, -12, 40, -17);
        break;
      case 'surprised':
        g.lineBetween(-42, -25, -18, -27);
        g.lineBetween(18, -27, 42, -25);
        break;
      case 'focused':
        g.lineBetween(-42, -22, -18, -12);
        g.lineBetween(18, -12, 42, -22);
        break;
      case 'annoyed':
        g.lineBetween(-42, -23, -16, -9);
        g.lineBetween(16, -9, 42, -23);
        break;
      case 'sad':
        g.lineBetween(-42, -12, -18, -22);
        g.lineBetween(18, -22, 42, -12);
        break;
      case 'shy':
        g.lineBetween(-38, -18, -22, -20);
        g.lineBetween(22, -20, 38, -18);
        break;
      case 'happy':
      case 'excited':
        g.lineBetween(-40, -20, -19, -22);
        g.lineBetween(19, -22, 40, -20);
        break;
      case 'calm':
        g.lineBetween(-39, -15, -20, -17);
        g.lineBetween(20, -17, 39, -15);
        break;
      case 'neutral':
      default:
        g.lineBetween(-40, -14, -18, -15);
        g.lineBetween(18, -15, 40, -14);
        break;
    }
  }

  private drawEyes(g: Phaser.GameObjects.Graphics, emotion: PetEmotion): void {
    const p = PLACEHOLDER_PALETTE;
    switch (emotion) {
      case 'calm': {
        g.lineStyle(5, p.eye, 1);
        for (const x of [-29, 29]) {
          g.beginPath();
          g.arc(x, 12, 9, Math.PI * 0.15, Math.PI * 0.85);
          g.strokePath();
        }
        break;
      }
      case 'happy': {
        g.lineStyle(6, p.eye, 1);
        for (const x of [-29, 29]) {
          g.beginPath();
          g.arc(x, 15, 11, Math.PI * 1.15, Math.PI * 1.85);
          g.strokePath();
        }
        break;
      }
      case 'excited': {
        for (const x of [-29, 29]) {
          g.fillStyle(p.eye, 1);
          g.fillEllipse(x, 8, 23, 27);
          g.fillStyle(p.white, 1);
          g.fillCircle(x - 5, 2, 5);
          g.fillCircle(x + 5, 14, 2.4);
          g.fillStyle(p.starYellow, 1);
          g.fillCircle(x + 5, 2, 3.1);
        }
        break;
      }
      case 'thinking': {
        for (const x of [-29, 29]) {
          g.fillStyle(p.eye, 1);
          g.fillEllipse(x, 8, 18, 21);
          g.fillStyle(p.white, 1);
          g.fillCircle(x + 4, 3, 4);
          g.fillCircle(x - 3, 13, 1.8);
        }
        break;
      }
      case 'focused': {
        for (const x of [-29, 29]) {
          g.fillStyle(p.eye, 1);
          g.fillEllipse(x, 10, 22, 12);
          g.fillStyle(p.white, 0.92);
          g.fillCircle(x - 3, 7, 2.2);
        }
        break;
      }
      case 'confused': {
        g.fillStyle(p.eye, 1);
        g.fillEllipse(-29, 8, 18, 20);
        g.fillEllipse(29, 10, 17, 8);
        g.fillStyle(p.white, 1);
        g.fillCircle(-33, 4, 3.4);
        break;
      }
      case 'surprised': {
        for (const x of [-29, 29]) {
          g.fillStyle(p.white, 1);
          g.fillEllipse(x, 8, 22, 28);
          g.lineStyle(3, p.eye, 1);
          g.strokeEllipse(x, 8, 22, 28);
          g.fillStyle(p.eye, 1);
          g.fillCircle(x, 9, 7);
          g.fillStyle(p.white, 1);
          g.fillCircle(x - 2.4, 6, 2.4);
        }
        break;
      }
      case 'shy': {
        g.lineStyle(5, p.eye, 1);
        for (const x of [-29, 29]) {
          g.beginPath();
          g.arc(x, 9, 9, Math.PI * 0.15, Math.PI * 0.85);
          g.strokePath();
        }
        break;
      }
      case 'annoyed': {
        g.fillStyle(p.eye, 1);
        for (const x of [-29, 29]) {
          g.fillEllipse(x, 11, 20, 11);
        }
        g.lineStyle(4, p.eye, 1);
        for (const x of [-29, 29]) {
          g.lineBetween(x - 11, 6, x + 11, 6);
        }
        break;
      }
      case 'sad': {
        for (const x of [-29, 29]) {
          g.fillStyle(p.eye, 1);
          g.fillEllipse(x, 10, 18, 19);
          g.fillStyle(p.white, 1);
          g.fillCircle(x - 4, 5, 3.4);
          g.fillCircle(x + 3, 14, 1.6);
        }
        break;
      }
      case 'neutral':
      default: {
        for (const x of [-29, 29]) {
          g.fillStyle(p.eye, 1);
          g.fillEllipse(x, 8, 18, 22);
          g.fillStyle(p.white, 1);
          g.fillCircle(x - 4, 4, 4);
          g.fillCircle(x + 3, 13, 1.8);
        }
        break;
      }
    }
  }

  private drawMouth(
    g: Phaser.GameObjects.Graphics,
    emotion: PetEmotion,
    talking: boolean,
    openness: number,
  ): void {
    const p = PLACEHOLDER_PALETTE;
    if (talking) {
      // 说话口型优先于表情：即使开心/兴奋原本就是张嘴，也要在闭合与张开之间产生明显变化
      this.drawSpeakingMouth(g, openness);
      return;
    }
    switch (emotion) {
      case 'calm':
        g.lineStyle(4, p.mouth, 1);
        g.beginPath();
        g.arc(0, 35, 7, Math.PI * 0.2, Math.PI * 0.8);
        g.strokePath();
        break;
      case 'happy':
        this.drawOpenMouth(g, 24, 15);
        break;
      case 'excited':
        this.drawOpenMouth(g, 28, 19);
        break;
      case 'thinking':
        g.fillStyle(p.mouth, 0.9);
        g.fillEllipse(7, 39, 9, 11);
        break;
      case 'focused':
        g.lineStyle(4, p.mouth, 1);
        g.lineBetween(-8, 39, 8, 39);
        break;
      case 'confused':
        g.lineStyle(3.6, p.mouth, 1);
        g.beginPath();
        g.moveTo(-12, 40);
        g.lineTo(-6, 36);
        g.lineTo(0, 41);
        g.lineTo(6, 36);
        g.lineTo(12, 40);
        g.strokePath();
        break;
      case 'surprised':
        g.fillStyle(p.mouth, 0.92);
        g.fillEllipse(0, 41, 13, 17);
        g.fillStyle(p.tongue, 0.9);
        g.fillEllipse(0, 45, 7, 6);
        break;
      case 'shy':
        g.lineStyle(3.6, p.mouth, 1);
        g.beginPath();
        g.moveTo(-7, 39);
        g.lineTo(-3, 41);
        g.lineTo(0, 39);
        g.lineTo(3, 41);
        g.lineTo(7, 39);
        g.strokePath();
        break;
      case 'annoyed':
        g.lineStyle(4, p.mouth, 1);
        g.beginPath();
        g.arc(0, 43, 9, Math.PI * 1.15, Math.PI * 1.85);
        g.strokePath();
        break;
      case 'sad':
        g.lineStyle(4.4, p.mouth, 1);
        g.beginPath();
        g.arc(0, 44, 10, Math.PI * 1.15, Math.PI * 1.85);
        g.strokePath();
        break;
      case 'neutral':
      default:
        g.lineStyle(4, p.mouth, 1);
        g.beginPath();
        g.arc(0, 34, 9, Math.PI * 0.2, Math.PI * 0.8);
        g.strokePath();
        break;
    }
  }

  /** 说话中的嘴部：开合度接近 0 时是一条闭合的嘴线，张开时呈椭圆并露出舌头 */
  private drawSpeakingMouth(g: Phaser.GameObjects.Graphics, openness: number): void {
    const p = PLACEHOLDER_PALETTE;
    if (openness <= 0.08) {
      g.lineStyle(4.2, p.mouth, 1);
      g.beginPath();
      g.moveTo(-10, 40);
      g.lineTo(10, 40);
      g.strokePath();
      return;
    }
    const width = 16 + 22 * openness;
    const height = 6 + 18 * openness;
    g.fillStyle(p.mouth, 0.96);
    g.fillEllipse(0, 40, width, height);
    if (openness >= 0.3) {
      g.fillStyle(p.tongue, 0.95);
      g.fillEllipse(0, 40 + height * 0.26, width * 0.56, height * 0.42);
    }
    // 上唇高光，让大张口时层次更明显
    g.lineStyle(2, p.face, 0.35);
    g.beginPath();
    g.arc(0, 40 - height * 0.32, width * 0.34, Math.PI * 1.15, Math.PI * 1.85);
    g.strokePath();
  }

  private drawOpenMouth(g: Phaser.GameObjects.Graphics, width: number, height: number): void {
    const p = PLACEHOLDER_PALETTE;
    g.fillStyle(p.mouth, 0.95);
    g.fillEllipse(0, 40, width, height);
    g.fillStyle(p.tongue, 0.95);
    g.fillEllipse(0, 40 + height * 0.28, width * 0.55, height * 0.42);
  }

  private drawExpressionExtras(g: Phaser.GameObjects.Graphics, emotion: PetEmotion): void {
    const p = PLACEHOLDER_PALETTE;
    if (emotion === 'sad') {
      g.fillStyle(p.tear, 0.92);
      g.fillCircle(38, 30, 5);
      g.fillTriangle(33, 29, 43, 29, 38, 17);
      g.fillStyle(p.white, 0.75);
      g.fillCircle(36.4, 28.5, 1.5);
    }
    if (emotion === 'annoyed') {
      g.lineStyle(4, p.anger, 0.9);
      g.lineBetween(54, -64, 61, -57);
      g.lineBetween(68, -64, 61, -57);
      g.lineBetween(54, -50, 61, -57);
      g.lineBetween(68, -50, 61, -57);
    }
    if (emotion === 'thinking') {
      g.fillStyle(p.hair, 0.78);
      g.fillCircle(-74, -70, 7);
      g.fillCircle(-88, -84, 5);
      g.fillCircle(-98, -94, 3);
    }
  }
}

/** 以指定中心绘制爱心（Graphics 的图形均以 (0,0) 为基准，需要平移） */
function drawHeartAt(
  g: Phaser.GameObjects.Graphics,
  x: number,
  y: number,
  size: number,
  color: number,
  alpha = 1,
): void {
  g.fillStyle(color, alpha);
  g.fillCircle(x - size * 0.42, y - size * 0.28, size * 0.5);
  g.fillCircle(x + size * 0.42, y - size * 0.28, size * 0.5);
  g.fillTriangle(
    x - size * 0.88,
    y - size * 0.1,
    x + size * 0.88,
    y - size * 0.1,
    x,
    y + size * 0.95,
  );
}

export type { PlaceholderEffectKind } from './sceneUtils';
export { normalizePlaceholderEffectName } from './sceneUtils';

function normalizeEffectIntensity(intensity: number | undefined): number {
  if (typeof intensity !== 'number' || !Number.isFinite(intensity)) return 1;
  return Math.min(2.5, Math.max(0.25, intensity));
}

const MAX_ACTIVE_EFFECTS = 24;
const SPARKLE_COLORS = [0xfff1a8, 0xffffff, 0xffc9e0, 0xc7b8f2];
const STAR_COLORS = [0xffe066, 0xfff1a8, 0xffc857];
const HEART_COLORS = [0xff8fa3, 0xff7096, 0xffb3c1];
const CONFETTI_COLORS = [0x9b85d6, 0xffb38a, 0xff8fa3, 0xffe066, 0x9fe3d0, 0x8fc7ff];
const MUSIC_COLORS = ['#9b85d6', '#ff9fb5', '#8e7bd0'];
const MUSIC_SYMBOLS = ['♪', '♫'];
const QUESTION_COLORS = ['#8e7bd0', '#9b85d6'];
const EXCLAMATION_COLORS = ['#ff7f5c', '#ff6b6b'];

/**
 * 占位特效层：在角色周围生成 sparkle / stars / heart / confetti / question /
 * exclamation / sweat / music / dots 等小图形补间动画；未知特效回退为 sparkle。
 * 每个特效容器带独立生命周期计时器，销毁或 clear 时统一清理，不向场景泄漏对象。
 */
export class PlaceholderEffectLayer {
  private readonly scene: Phaser.Scene;
  private readonly layer: Phaser.GameObjects.Container;
  private readonly active: EffectRecord[] = [];
  private readonly rng: EffectRandom;
  private destroyed = false;

  constructor(scene: Phaser.Scene, originX: number, originY: number) {
    this.scene = scene;
    // 特效层固定在模型网格之上（模型 zIndex 合法上界为 1000，命中区 depth 100）
    this.layer = scene.add.container(originX, originY).setDepth(2000);
    this.rng = new EffectRandom(0x51f15e);
  }

  get activeCount(): number {
    return this.active.length;
  }

  play(effectName: string, opts: PlaceholderEffectOptions = {}): void {
    if (this.destroyed) return;
    const kind = normalizePlaceholderEffectName(effectName);
    const intensity = normalizeEffectIntensity(opts.intensity);
    const scale = 0.82 + Math.min(2, intensity) * 0.2;
    switch (kind) {
      case 'stars':
        this.playStars(intensity, scale);
        break;
      case 'heart':
        this.playHearts(intensity, scale);
        break;
      case 'confetti':
        this.playConfetti(intensity, scale);
        break;
      case 'question':
        this.playQuestion(intensity, scale);
        break;
      case 'exclamation':
        this.playExclamation(intensity, scale);
        break;
      case 'sweat':
        this.playSweat(intensity, scale);
        break;
      case 'music':
        this.playMusic(intensity, scale);
        break;
      case 'dots':
        this.playDots(scale);
        break;
      case 'sparkle':
      default:
        this.playSparkles(intensity, scale);
        break;
    }
  }

  clear(): void {
    for (const record of [...this.active]) {
      this.disposeRecord(record);
    }
    this.active.length = 0;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.clear();
    try {
      this.layer.destroy();
    } catch {
      // 场景销毁阶段忽略已失效对象
    }
  }

  // ── 内部：生命周期管理 ──────────────────────────────────────────────

  private createGraphic(container: Phaser.GameObjects.Container): Phaser.GameObjects.Graphics {
    const g = this.scene.add.graphics();
    container.add(g);
    return g;
  }

  private createText(
    container: Phaser.GameObjects.Container,
    text: string,
    color: string,
    fontSize: number,
  ): Phaser.GameObjects.Text {
    const label = this.scene.add.text(0, 0, text, {
      fontFamily: 'Arial, "Segoe UI", sans-serif',
      fontSize: `${Math.round(fontSize)}px`,
      fontStyle: 'bold',
      color,
    });
    label.setOrigin(0.5);
    container.add(label);
    return label;
  }

  private spawn(
    lifetimeMs: number,
    build: (container: Phaser.GameObjects.Container, addTween: AddTween) => void,
  ): void {
    if (this.destroyed) return;
    const container = this.scene.add.container(0, 0);
    this.layer.add(container);
    const record: EffectRecord = {
      container,
      tweens: [],
      timer: null,
      disposed: false,
    };
    this.active.push(record);
    const addTween: AddTween = (config) => {
      const tween = this.scene.tweens.add(config);
      record.tweens.push(tween);
    };
    try {
      build(container, addTween);
    } catch {
      // 单个特效绘制失败不影响角色与后续特效
    }
    record.timer = this.scene.time.delayedCall(Math.max(120, Math.ceil(lifetimeMs)), () => {
      record.timer = null;
      this.disposeRecord(record);
    });
    while (this.active.length > MAX_ACTIVE_EFFECTS) {
      const oldest = this.active[0];
      if (!oldest || oldest === record) break;
      this.disposeRecord(oldest);
    }
  }

  private disposeRecord(record: EffectRecord): void {
    if (record.disposed) return;
    record.disposed = true;
    const index = this.active.indexOf(record);
    if (index >= 0) this.active.splice(index, 1);
    if (record.timer) {
      const timer = record.timer;
      record.timer = null;
      timer.remove(false);
    }
    for (const tween of record.tweens) {
      try {
        tween.stop();
      } catch {
        // 忽略已销毁补间
      }
    }
    record.tweens.length = 0;
    try {
      record.container.destroy();
    } catch {
      // 容器可能已随场景销毁
    }
  }

  // ── 各类特效 ──────────────────────────────────────────────────────────

  private playSparkles(intensity: number, scale: number): void {
    const count = Math.max(3, Math.round(6 * Math.min(1.8, intensity)));
    const lifetime = 900 + count * 40;
    this.spawn(lifetime, (container, addTween) => {
      for (let i = 0; i < count; i += 1) {
        const g = this.createGraphic(container);
        const size = this.rng.range(7, 12) * scale;
        const color = SPARKLE_COLORS[i % SPARKLE_COLORS.length] ?? 0xffffff;
        drawSparkleShape(g, size, color);
        const angle = this.rng.range(-Math.PI * 0.92, -Math.PI * 0.08) + this.rng.range(-0.2, 0.2);
        const radius = this.rng.range(46, 92) * (0.72 + 0.28 * scale);
        const x = Math.cos(angle) * radius;
        const y = -100 + Math.sin(angle) * radius * 0.74;
        g.setPosition(x, y).setAlpha(0).setScale(0.3);
        const delay = i * 38;
        addTween({
          targets: g,
          alpha: { from: 0, to: 1 },
          scaleX: { from: 0.3, to: 1.15 },
          scaleY: { from: 0.3, to: 1.15 },
          angle: { from: -14, to: 14 },
          duration: 260,
          delay,
          hold: 80,
          yoyo: true,
          ease: 'Sine.easeOut',
        });
      }
    });
  }

  private playStars(intensity: number, scale: number): void {
    const count = Math.max(3, Math.round(6 * Math.min(1.8, intensity)));
    const lifetime = 1150 + count * 40;
    this.spawn(lifetime, (container, addTween) => {
      for (let i = 0; i < count; i += 1) {
        const g = this.createGraphic(container);
        const size = this.rng.range(9, 15) * scale;
        const color = STAR_COLORS[i % STAR_COLORS.length] ?? 0xffe066;
        drawStarShape(g, size, color);
        const startX = this.rng.range(-26, 26);
        const startY = -104 + this.rng.range(-10, 10);
        g.setPosition(startX, startY).setAlpha(0.95).setScale(0.35);
        const dx = this.rng.range(-74, 74);
        const dy = this.rng.range(-54, -20);
        const delay = i * 34;
        addTween({
          targets: g,
          x: { from: startX, to: startX + dx },
          y: { from: startY, to: startY + dy },
          alpha: { from: 0.95, to: 0 },
          angle: { from: this.rng.range(-30, 30), to: this.rng.range(-180, 180) },
          scaleX: { from: 0.35, to: 1.1 * scale },
          scaleY: { from: 0.35, to: 1.1 * scale },
          duration: 620 + this.rng.range(0, 120),
          delay,
          ease: 'Cubic.easeOut',
        });
      }
    });
  }

  private playHearts(intensity: number, scale: number): void {
    const count = Math.max(2, Math.round(4 * Math.min(1.8, intensity)));
    const lifetime = 1350 + count * 85;
    this.spawn(lifetime, (container, addTween) => {
      for (let i = 0; i < count; i += 1) {
        const g = this.createGraphic(container);
        const size = this.rng.range(8, 12) * scale;
        const color = HEART_COLORS[i % HEART_COLORS.length] ?? 0xff8fa3;
        drawHeartShape(g, size, color, 0.95);
        const startX = this.rng.range(-58, 58);
        const startY = this.rng.range(-78, -18);
        g.setPosition(startX, startY).setAlpha(0).setScale(0.4);
        const delay = i * 85;
        addTween({
          targets: g,
          alpha: { from: 0, to: 0.95 },
          scaleX: { from: 0.4, to: 1.05 },
          scaleY: { from: 0.4, to: 1.05 },
          duration: 200,
          delay,
          ease: 'Back.easeOut',
        });
        addTween({
          targets: g,
          x: { from: startX, to: startX + this.rng.range(-24, 24) },
          y: { from: startY, to: startY - this.rng.range(58, 92) },
          alpha: { from: 0.95, to: 0 },
          angle: { from: -10, to: 10 },
          duration: 900 + this.rng.range(0, 180),
          delay: delay + 160,
          ease: 'Sine.easeOut',
        });
      }
    });
  }

  private playConfetti(intensity: number, scale: number): void {
    const count = Math.max(10, Math.round(16 * Math.min(1.6, intensity)));
    const lifetime = 1320 + count * 22;
    this.spawn(lifetime, (container, addTween) => {
      for (let i = 0; i < count; i += 1) {
        const g = this.createGraphic(container);
        const w = this.rng.range(6, 10) * scale;
        const h = this.rng.range(9, 14) * scale;
        const color = CONFETTI_COLORS[i % CONFETTI_COLORS.length] ?? 0x9b85d6;
        g.fillStyle(color, 1);
        g.fillRect(-w / 2, -h / 2, w, h);
        const startX = this.rng.range(-22, 22);
        const startY = this.rng.range(-108, -72);
        g.setPosition(startX, startY).setAlpha(1);
        const delay = i * 18;
        addTween({
          targets: g,
          x: { from: startX, to: startX + this.rng.range(-118, 118) },
          y: { from: startY, to: startY + this.rng.range(52, 146) },
          angle: { from: this.rng.range(-60, 60), to: this.rng.range(-540, 540) },
          alpha: { from: 1, to: 0 },
          scaleX: { from: 1, to: scale },
          scaleY: { from: 1, to: scale },
          duration: this.rng.range(950, 1220),
          delay,
          ease: 'Cubic.easeOut',
        });
      }
    });
  }

  private playQuestion(intensity: number, scale: number): void {
    const count = intensity >= 1.5 ? 3 : intensity >= 0.9 ? 2 : 1;
    const lifetime = 1450 + count * 110;
    this.spawn(lifetime, (container, addTween) => {
      for (let i = 0; i < count; i += 1) {
        const color = QUESTION_COLORS[i % QUESTION_COLORS.length] ?? '#8e7bd0';
        const label = this.createText(container, '?', color, this.rng.range(28, 38) * scale);
        const startX = this.rng.range(-54, 54);
        const startY = -142 + this.rng.range(-14, 14);
        label.setPosition(startX, startY).setAlpha(0).setAngle(this.rng.range(-12, 12));
        const delay = i * 130;
        addTween({
          targets: label,
          y: { from: startY, to: startY - 26 },
          alpha: { from: 0, to: 1 },
          duration: 280,
          delay,
          hold: 320,
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
      }
    });
  }

  private playExclamation(intensity: number, scale: number): void {
    const count = intensity >= 1.6 ? 2 : 1;
    const lifetime = 1150 + count * 110;
    this.spawn(lifetime, (container, addTween) => {
      for (let i = 0; i < count; i += 1) {
        const color = EXCLAMATION_COLORS[i % EXCLAMATION_COLORS.length] ?? '#ff7f5c';
        const label = this.createText(container, '!', color, this.rng.range(38, 46) * scale);
        const startX = (i === 0 ? 0 : this.rng.range(-36, 36)) + this.rng.range(-12, 12);
        const startY = -142 + this.rng.range(-10, 10);
        label.setPosition(startX, startY).setAlpha(0).setScale(0.2).setAngle(this.rng.range(-12, 12));
        const delay = i * 130;
        addTween({
          targets: label,
          alpha: { from: 0, to: 1 },
          scaleX: { from: 0.2, to: 1.15 * scale },
          scaleY: { from: 0.2, to: 1.15 * scale },
          y: { from: startY, to: startY - 18 },
          duration: 190,
          delay,
          ease: 'Back.easeOut',
        });
        addTween({
          targets: label,
          alpha: { from: 1, to: 0 },
          y: { from: startY - 18, to: startY - 32 },
          duration: 250,
          delay: delay + 520,
          ease: 'Sine.easeIn',
        });
      }
    });
  }

  private playSweat(intensity: number, scale: number): void {
    const count = Math.max(1, Math.round(2 * Math.min(1.8, intensity)));
    const lifetime = 1200 + count * 140;
    this.spawn(lifetime, (container, addTween) => {
      for (let i = 0; i < count; i += 1) {
        const g = this.createGraphic(container);
        drawSweatDrop(g, this.rng.range(9, 13) * scale, PLACEHOLDER_PALETTE.tear, 0.95);
        const side = i % 2 === 0 ? 1 : -1;
        const startX = side * this.rng.range(40, 66);
        const startY = this.rng.range(-70, -36);
        g.setPosition(startX, startY).setAlpha(0.95).setScale(0.6);
        const delay = i * 130;
        addTween({
          targets: g,
          y: { from: startY, to: startY + this.rng.range(34, 54) },
          alpha: { from: 0.95, to: 0 },
          scaleX: { from: 0.6, to: 1.05 * scale },
          scaleY: { from: 0.6, to: 1.05 * scale },
          duration: this.rng.range(700, 950),
          delay,
          ease: 'Sine.easeIn',
        });
      }
    });
  }

  private playMusic(intensity: number, scale: number): void {
    const count = Math.max(2, Math.round(3 * Math.min(1.8, intensity)));
    const lifetime = 1400 + count * 120;
    this.spawn(lifetime, (container, addTween) => {
      for (let i = 0; i < count; i += 1) {
        const symbol = MUSIC_SYMBOLS[i % MUSIC_SYMBOLS.length] ?? '♪';
        const color = MUSIC_COLORS[i % MUSIC_COLORS.length] ?? '#9b85d6';
        const label = this.createText(container, symbol, color, this.rng.range(24, 32) * scale);
        const startX = this.rng.range(-62, 62);
        const startY = this.rng.range(-100, -72);
        label.setPosition(startX, startY).setAlpha(0.95).setAngle(this.rng.range(-12, 12));
        label.setScale(scale * 0.92);
        const delay = i * 120;
        addTween({
          targets: label,
          x: { from: startX, to: startX + this.rng.range(-22, 22) },
          y: { from: startY, to: startY - this.rng.range(32, 56) },
          alpha: { from: 0.95, to: 0 },
          angle: { from: this.rng.range(-14, 0), to: this.rng.range(0, 14) },
          duration: this.rng.range(950, 1220),
          delay,
          ease: 'Sine.easeOut',
        });
      }
    });
  }

  private playDots(scale: number): void {
    const lifetime = 1250;
    this.spawn(lifetime, (container, addTween) => {
      const bubble = this.createGraphic(container);
      bubble.fillStyle(PLACEHOLDER_PALETTE.white, 0.9);
      bubble.fillEllipse(0, -126, 82, 44);
      bubble.fillTriangle(-10, -108, 10, -108, 0, -88);
      bubble.lineStyle(3, PLACEHOLDER_PALETTE.bubble, 0.6);
      bubble.strokeEllipse(0, -126, 82, 44);

      const dotRadius = 5.6 * scale;
      for (let i = 0; i < 3; i += 1) {
        const dot = this.createGraphic(container);
        dot.fillStyle(PLACEHOLDER_PALETTE.bubble, 0.95);
        dot.fillCircle(0, 0, dotRadius);
        const x = -18 + i * 18;
        dot.setPosition(x, -126);
        addTween({
          targets: dot,
          y: { from: -126, to: -134 },
          duration: 190,
          delay: i * 130,
          yoyo: true,
          repeat: 1,
          ease: 'Sine.easeInOut',
        });
      }
    });
  }
}
