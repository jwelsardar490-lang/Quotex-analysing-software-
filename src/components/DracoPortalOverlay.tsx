import React, {useEffect, useRef} from 'react';

export interface PortalTransitionRequest {
  id: number;
}

interface DracoPortalOverlayProps {
  request: PortalTransitionRequest | null;
  stageClipRef: React.RefObject<HTMLDivElement | null>;
  stageTransformRef: React.RefObject<HTMLDivElement | null>;
  modalClipRef?: React.RefObject<HTMLDivElement | null>;
  modalTransformRef?: React.RefObject<HTMLDivElement | null>;
  destinationReadyRef: React.MutableRefObject<boolean>;
  onCommitDestination: () => void;
  onComplete: (id: number) => void;
}

interface WarpParticle {
  angle: number;
  offset: number;
  speed: number;
  spin: number;
  length: number;
  width: number;
  bright: boolean;
}

interface QualityProfile {
  maxDpr: number;
  tunnelRings: number;
  meridians: number;
  outerArcs: number;
  innerArcs: number;
  particles: number;
  wobbleSteps: number;
}

const TOTAL_DURATION_MS = 820;
const MAX_APEX_WAIT_MS = 1400;
const PHASE_OPEN_END = 0.16;
const PHASE_SWALLOW_END = 0.44;
const PHASE_APEX_END = 0.50;
const PHASE_EMERGE_CORE_END = 0.68;
const PHASE_EXPAND_END = 0.88;

function resolveQualityProfile(vw: number): QualityProfile {
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
  const isMobile = vw < 768;
  if (isMobile || cores <= 4) {
    return {
      maxDpr: 1,
      tunnelRings: 10,
      meridians: 12,
      outerArcs: 8,
      innerArcs: 6,
      particles: 34,
      wobbleSteps: 28,
    };
  }
  return {
    maxDpr: 1.5,
    tunnelRings: 16,
    meridians: 20,
    outerArcs: 12,
    innerArcs: 8,
    particles: 64,
    wobbleSteps: 40,
  };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function easeOutCubic(x: number): number {
  const t = clamp01(x);
  return 1 - Math.pow(1 - t, 3);
}

function easeOutQuart(x: number): number {
  const t = clamp01(x);
  return 1 - Math.pow(1 - t, 4);
}

function easeInCubic(x: number): number {
  const t = clamp01(x);
  return t * t * t;
}

function easeInOutCubic(x: number): number {
  const t = clamp01(x);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function createParticles(count: number): WarpParticle[] {
  return Array.from({length: count}, (_, i) => ({
    angle: (i / count) * Math.PI * 2,
    offset: ((i * 0.6180339887) % 1),
    speed: 0.82 + ((i * 29) % 100) / 115,
    spin: (0.72 + ((i * 13) % 9) * 0.1) * (i % 2 === 0 ? 1 : -1),
    length: 14 + ((i * 19) % 26),
    width: 1 + ((i * 7) % 3) * 0.55,
    bright: i % 4 === 0,
  }));
}

function resetStageStyles(
  clipEl: HTMLDivElement | null,
  transformEl: HTMLDivElement | null,
): void {
  if (clipEl) {
    clipEl.style.position = '';
    clipEl.style.zIndex = '';
    clipEl.style.clipPath = '';
    clipEl.style.removeProperty('-webkit-clip-path');
    clipEl.style.pointerEvents = '';
    clipEl.style.willChange = '';
  }
  if (transformEl) {
    transformEl.style.transform = '';
    transformEl.style.transformOrigin = '';
    transformEl.style.opacity = '';
    transformEl.style.willChange = '';
  }
}

/**
 * True full-page 3D circular red-neon portal transition.
 *
 * Layer order (keeps SidebarNav at z-60 and mobile backdrop at z-55 always above):
 *   - z-[51] bgCanvas: deep obsidian-crimson dimensional space + symmetrical 3D
 *     receding/surging perspective wormhole cavity centered on the live workspace.
 *   - z-[52] stageClipRef > stageTransformRef: the ACTUAL full page, locked in the
 *     exact same rAF tick to an un-transformed circular clip-path and a perspective
 *     3D scale centered identically on the portal apex.
 *   - z-[53] fgCanvas: blazing circular red-neon horizon rim, counter-rotating
 *     symmetrical tech rings, energy flare corona, and directional warp sparks rendered
 *     over the clipped edge so both outgoing and incoming pages truly pass THROUGH
 *     the portal with zero text, poster, or card overlay.
 */
export const DracoPortalOverlay: React.FC<DracoPortalOverlayProps> = ({
  request,
  stageClipRef,
  stageTransformRef,
  modalClipRef,
  modalTransformRef,
  destinationReadyRef,
  onCommitDestination,
  onComplete,
}) => {
  const bgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const callbacksRef = useRef({onCommitDestination, onComplete});
  callbacksRef.current = {onCommitDestination, onComplete};

  useEffect(() => {
    if (!request) return;

    const bgCanvas = bgCanvasRef.current;
    const fgCanvas = fgCanvasRef.current;
    const clipEl = stageClipRef.current;
    const transformEl = stageTransformRef.current;
    const mClipEl = modalClipRef?.current ?? null;
    const mTransformEl = modalTransformRef?.current ?? null;

    if (!bgCanvas || !fgCanvas || !clipEl || !transformEl) {
      callbacksRef.current.onCommitDestination();
      callbacksRef.current.onComplete(request.id);
      return;
    }

    const bgCtx = bgCanvas.getContext('2d', {alpha: true});
    const fgCtx = fgCanvas.getContext('2d', {alpha: true});
    if (!bgCtx || !fgCtx) {
      callbacksRef.current.onCommitDestination();
      callbacksRef.current.onComplete(request.id);
      return;
    }

    let vw = Math.max(1, window.innerWidth);
    let vh = Math.max(1, window.innerHeight);
    let profile = resolveQualityProfile(vw);
    let particles = createParticles(profile.particles);

    const resize = () => {
      vw = Math.max(1, window.innerWidth);
      vh = Math.max(1, window.innerHeight);
      const nextProfile = resolveQualityProfile(vw);
      if (nextProfile.particles !== profile.particles) {
        particles = createParticles(nextProfile.particles);
      }
      profile = nextProfile;
      const dpr = Math.min(window.devicePixelRatio || 1, profile.maxDpr);
      const bw = Math.max(1, Math.floor(vw * dpr));
      const bh = Math.max(1, Math.floor(vh * dpr));
      bgCanvas.width = bw;
      bgCanvas.height = bh;
      fgCanvas.width = bw;
      fgCanvas.height = bh;
      bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      fgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize, {passive: true});

    // Elevate both workspace page & modal stage wrappers strictly between bgCanvas (51) and fgCanvas (53)
    clipEl.style.position = 'relative';
    clipEl.style.zIndex = '52';
    clipEl.style.pointerEvents = 'none';
    clipEl.style.willChange = 'clip-path';
    transformEl.style.willChange = 'transform, opacity';

    if (mClipEl && mTransformEl) {
      mClipEl.style.zIndex = '52';
      mClipEl.style.pointerEvents = 'none';
      mClipEl.style.willChange = 'clip-path';
      mTransformEl.style.willChange = 'transform, opacity';
    }

    const requestId = request.id;
    let rafId = 0;
    let portalElapsedMs = 0;
    let apexWaitMs = 0;
    let postCommitFrames = 0;
    let committed = false;
    let finished = false;
    let depthPhase = 0;
    let spinAccumRad = 0;
    let lastNowMs = 0;

    const finalize = () => {
      if (!committed) {
        committed = true;
        callbacksRef.current.onCommitDestination();
      }
      if (!finished) {
        finished = true;
        window.clearTimeout(safetyTimer);
        resetStageStyles(clipEl, transformEl);
        resetStageStyles(mClipEl, mTransformEl);
        callbacksRef.current.onComplete(requestId);
      }
    };

    // Safety timer guarantees navigation always unlocks even if background tab throttles rAF
    const safetyTimer = window.setTimeout(finalize, TOTAL_DURATION_MS + MAX_APEX_WAIT_MS + 420);

    const applyLayerTransform = (
      targetClip: HTMLDivElement,
      targetTransform: HTMLDivElement,
      clipRadiusPx: number | null,
      scale: number,
      opacity: number,
      originX: number,
      originY: number,
    ) => {
      if (clipRadiusPx === null) {
        targetClip.style.clipPath = '';
        targetClip.style.removeProperty('-webkit-clip-path');
      } else {
        const value = `circle(${Math.max(0, clipRadiusPx).toFixed(1)}px at ${originX.toFixed(1)}px ${originY.toFixed(1)}px)`;
        targetClip.style.clipPath = value;
        targetClip.style.setProperty('-webkit-clip-path', value);
      }
      targetTransform.style.transformOrigin = `${originX.toFixed(1)}px ${originY.toFixed(1)}px`;
      targetTransform.style.transform =
        Math.abs(scale - 1) < 0.0005
          ? ''
          : `perspective(1100px) scale3d(${scale.toFixed(4)}, ${scale.toFixed(4)}, 1)`;
      targetTransform.style.opacity = opacity >= 0.999 ? '1' : opacity.toFixed(3);
    };

    const applyStagePortal = (
      clipRadiusPx: number | null,
      scale: number,
      opacity: number,
      localCx: number,
      localCy: number,
      viewportCx: number,
      viewportCy: number,
    ) => {
      applyLayerTransform(clipEl, transformEl, clipRadiusPx, scale, opacity, localCx, localCy);
      if (mClipEl && mTransformEl) {
        applyLayerTransform(mClipEl, mTransformEl, clipRadiusPx, scale, opacity, viewportCx, viewportCy);
      }
    };

    const drawWormholeCavity = (
      cx: number,
      cy: number,
      radius: number,
      voidAlpha: number,
      tunnelIntensity: number,
      coreFlare: number,
      spinRad: number,
      maxCornerDist: number,
    ) => {
      // Deep obsidian-crimson space framing the transitioning page
      if (voidAlpha > 0.005) {
        const bgGrad = bgCtx.createRadialGradient(
          cx,
          cy,
          Math.max(0, radius * 0.2),
          cx,
          cy,
          maxCornerDist,
        );
        bgGrad.addColorStop(0, `rgba(26, 2, 8, ${(voidAlpha * 0.98).toFixed(3)})`);
        bgGrad.addColorStop(0.45, `rgba(9, 1, 4, ${(voidAlpha * 0.99).toFixed(3)})`);
        bgGrad.addColorStop(1, `rgba(3, 0, 1, ${voidAlpha.toFixed(3)})`);
        bgCtx.fillStyle = bgGrad;
        bgCtx.fillRect(0, 0, vw, vh);
      }

      if (radius < 2 || tunnelIntensity <= 0.01) return;

      // Symmetrical outer dimensional atmosphere radiating behind the circular rim
      const outerHaloR = radius * 1.48;
      const outerHalo = bgCtx.createRadialGradient(cx, cy, radius * 0.65, cx, cy, outerHaloR);
      outerHalo.addColorStop(0, `rgba(220, 38, 38, ${(0.34 * tunnelIntensity).toFixed(3)})`);
      outerHalo.addColorStop(0.55, `rgba(127, 29, 29, ${(0.16 * tunnelIntensity).toFixed(3)})`);
      outerHalo.addColorStop(1, 'rgba(127, 29, 29, 0)');
      bgCtx.fillStyle = outerHalo;
      bgCtx.beginPath();
      bgCtx.arc(cx, cy, outerHaloR, 0, Math.PI * 2);
      bgCtx.fill();

      // Deep circular portal cavity clipped symmetrically
      bgCtx.save();
      bgCtx.beginPath();
      bgCtx.arc(cx, cy, radius, 0, Math.PI * 2);
      bgCtx.clip();

      const cavity = bgCtx.createRadialGradient(cx, cy, 0, cx, cy, radius);
      cavity.addColorStop(0, '#190206');
      cavity.addColorStop(0.28, '#0c0104');
      cavity.addColorStop(0.68, '#26030a');
      cavity.addColorStop(0.92, '#7f1d1d');
      cavity.addColorStop(1, '#ef4444');
      bgCtx.fillStyle = cavity;
      bgCtx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);

      // Symmetrical converging curved longitudinal 3D meridian ribs
      const meridians = profile.meridians;
      const twistAmt = 0.72;
      bgCtx.lineWidth = 1.05;
      for (let m = 0; m < meridians; m += 1) {
        const outerA = (m / meridians) * Math.PI * 2 + spinRad * 0.85;
        const midA = outerA + twistAmt * 0.48;
        const innerA = outerA + twistAmt;
        const isMajor = m % 2 === 0;
        bgCtx.strokeStyle = isMajor
          ? `rgba(248, 113, 113, ${(0.32 * tunnelIntensity).toFixed(3)})`
          : `rgba(220, 38, 38, ${(0.17 * tunnelIntensity).toFixed(3)})`;
        bgCtx.beginPath();
        bgCtx.moveTo(cx + Math.cos(innerA) * (radius * 0.04), cy + Math.sin(innerA) * (radius * 0.04));
        bgCtx.quadraticCurveTo(
          cx + Math.cos(midA) * (radius * 0.52),
          cy + Math.sin(midA) * (radius * 0.52),
          cx + Math.cos(outerA) * radius,
          cy + Math.sin(outerA) * radius,
        );
        bgCtx.stroke();
      }

      // Perfectly centered perspective-projected 3D circular tunnel depth rings
      const rings = profile.tunnelRings;
      for (let i = 0; i < rings; i += 1) {
        const z = ((i / rings + depthPhase) % 1 + 1) % 1; // 0 = rim (near), 1 = core (far)
        const projScale = 1 / (1 + z * 5.2);
        const normScale = (projScale - 1 / 6.2) / (1 - 1 / 6.2);
        const projR = radius * normScale;
        if (projR < 1.5) continue;

        const nearFactor = 1 - z;
        const alpha = nearFactor * (0.28 + nearFactor * 0.62) * tunnelIntensity;
        bgCtx.beginPath();
        bgCtx.arc(cx, cy, projR, 0, Math.PI * 2);
        bgCtx.strokeStyle =
          i % 3 === 0
            ? `rgba(254, 202, 202, ${(alpha * 0.9).toFixed(3)})`
            : `rgba(239, 68, 68, ${alpha.toFixed(3)})`;
        bgCtx.lineWidth = Math.max(0.75, nearFactor * 2.8);
        bgCtx.stroke();
      }

      // Luminous crimson-white singularity pulse anchored at exact portal center
      const coreR = radius * (0.18 + coreFlare * 0.44);
      const coreGrad = bgCtx.createRadialGradient(cx, cy, 0, cx, cy, coreR);
      coreGrad.addColorStop(0, `rgba(255, 245, 245, ${(0.55 + coreFlare * 0.45).toFixed(3)})`);
      coreGrad.addColorStop(0.28, `rgba(252, 165, 165, ${(0.36 + coreFlare * 0.5).toFixed(3)})`);
      coreGrad.addColorStop(0.62, `rgba(220, 38, 38, ${(0.18 + coreFlare * 0.36).toFixed(3)})`);
      coreGrad.addColorStop(1, 'rgba(220, 38, 38, 0)');
      bgCtx.fillStyle = coreGrad;
      bgCtx.beginPath();
      bgCtx.arc(cx, cy, coreR, 0, Math.PI * 2);
      bgCtx.fill();

      bgCtx.restore();
    };

    const drawPortalRimAndParticles = (
      cx: number,
      cy: number,
      radius: number,
      intensity: number,
      spinRad: number,
      direction: 'in' | 'out',
      flowProgress: number,
      maxCornerDist: number,
      minDim: number,
    ) => {
      if (intensity <= 0.01 || radius < 2) return;

      // Crisp radial red-neon glow ring (zero ctx.shadowBlur for smooth Android Chrome FPS)
      const innerR = Math.max(0, radius * 0.78);
      const outerR = radius * 1.32;
      const corona = fgCtx.createRadialGradient(cx, cy, innerR, cx, cy, outerR);
      corona.addColorStop(0, 'rgba(220, 38, 38, 0)');
      corona.addColorStop(0.46, `rgba(185, 28, 28, ${(0.48 * intensity).toFixed(3)})`);
      corona.addColorStop(0.58, `rgba(239, 68, 68, ${(0.92 * intensity).toFixed(3)})`);
      corona.addColorStop(0.64, `rgba(255, 236, 236, ${(0.96 * intensity).toFixed(3)})`);
      corona.addColorStop(0.71, `rgba(239, 68, 68, ${(0.72 * intensity).toFixed(3)})`);
      corona.addColorStop(0.86, `rgba(153, 27, 27, ${(0.24 * intensity).toFixed(3)})`);
      corona.addColorStop(1, 'rgba(127, 29, 29, 0)');
      fgCtx.fillStyle = corona;
      fgCtx.beginPath();
      fgCtx.arc(cx, cy, outerR, 0, Math.PI * 2);
      fgCtx.fill();

      // Primary blazing circular horizon border
      fgCtx.beginPath();
      fgCtx.arc(cx, cy, radius, 0, Math.PI * 2);
      fgCtx.strokeStyle = `rgba(255, 232, 232, ${(0.92 * intensity).toFixed(3)})`;
      fgCtx.lineWidth = Math.max(1.8, Math.min(4.2, radius * 0.018));
      fgCtx.stroke();

      // Symmetrical undulating plasma filament tightly orbiting the rim
      const steps = profile.wobbleSteps;
      const amp = Math.min(6.5, radius * 0.024) * intensity;
      fgCtx.beginPath();
      for (let i = 0; i <= steps; i += 1) {
        const a = (i / steps) * Math.PI * 2;
        const r = radius + Math.sin(a * 6 + spinRad * 4.5) * amp;
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        if (i === 0) fgCtx.moveTo(x, y);
        else fgCtx.lineTo(x, y);
      }
      fgCtx.closePath();
      fgCtx.strokeStyle = `rgba(248, 113, 113, ${(0.75 * intensity).toFixed(3)})`;
      fgCtx.lineWidth = Math.max(1.2, Math.min(2.8, radius * 0.012));
      fgCtx.stroke();

      // Outer counter-spinning sci-fi orbital arc segments
      fgCtx.lineCap = 'round';
      const outerSpan = (Math.PI * 2) / profile.outerArcs;
      fgCtx.strokeStyle = `rgba(248, 113, 113, ${(0.78 * intensity).toFixed(3)})`;
      fgCtx.lineWidth = Math.max(1.4, Math.min(3.2, radius * 0.013));
      for (let s = 0; s < profile.outerArcs; s += 1) {
        const a0 = spinRad * 2.0 + s * outerSpan;
        fgCtx.beginPath();
        fgCtx.arc(cx, cy, radius * 1.07, a0, a0 + outerSpan * 0.48);
        fgCtx.stroke();
      }

      // Inner fast-spinning rose-white precision arcs
      const innerSpan = (Math.PI * 2) / profile.innerArcs;
      fgCtx.strokeStyle = `rgba(255, 241, 242, ${(0.72 * intensity).toFixed(3)})`;
      fgCtx.lineWidth = Math.max(1, Math.min(2.2, radius * 0.009));
      for (let s = 0; s < profile.innerArcs; s += 1) {
        const a0 = -spinRad * 2.9 + s * innerSpan;
        fgCtx.beginPath();
        fgCtx.arc(cx, cy, radius * 0.925, a0, a0 + innerSpan * 0.36);
        fgCtx.stroke();
      }

      // Directional red-neon warp particles pulled inward or propelled outward
      for (const pt of particles) {
        if (direction === 'in') {
          const d = ((pt.offset - flowProgress * pt.speed) % 1 + 1) % 1;
          const rOuter = radius * 0.72 + d * (maxCornerDist * 0.5);
          const rInner = Math.max(radius * 0.14, rOuter - pt.length * (0.65 + flowProgress * 0.75));
          const a = pt.angle + flowProgress * pt.spin;
          const alpha = Math.sin(d * Math.PI) * 0.85 * intensity;
          if (alpha <= 0.02) continue;
          fgCtx.strokeStyle = pt.bright
            ? `rgba(255, 238, 238, ${alpha.toFixed(3)})`
            : `rgba(239, 68, 68, ${(alpha * 0.88).toFixed(3)})`;
          fgCtx.lineWidth = pt.width;
          fgCtx.beginPath();
          fgCtx.moveTo(cx + Math.cos(a) * rOuter, cy + Math.sin(a) * rOuter);
          fgCtx.lineTo(cx + Math.cos(a) * rInner, cy + Math.sin(a) * rInner);
          fgCtx.stroke();
        } else {
          const burstDist = (pt.offset * 0.24 + flowProgress * pt.speed * 0.34) * minDim;
          const rOuter = radius + burstDist;
          const rInner = Math.max(0, rOuter - pt.length * (1.2 - flowProgress * 0.6));
          const a = pt.angle + spinRad * 0.28 * (pt.spin > 0 ? 1 : -1);
          const alpha = intensity * (0.42 + (1 - pt.offset) * 0.52);
          if (alpha <= 0.02) continue;
          fgCtx.strokeStyle = pt.bright
            ? `rgba(255, 240, 240, ${alpha.toFixed(3)})`
            : `rgba(248, 113, 113, ${(alpha * 0.88).toFixed(3)})`;
          fgCtx.lineWidth = pt.width;
          fgCtx.beginPath();
          fgCtx.moveTo(cx + Math.cos(a) * rInner, cy + Math.sin(a) * rInner);
          fgCtx.lineTo(cx + Math.cos(a) * rOuter, cy + Math.sin(a) * rOuter);
          fgCtx.stroke();
        }
      }
    };

    const drawFrame = (nowMs: number) => {
      if (finished) return;
      if (lastNowMs === 0) {
        lastNowMs = nowMs;
      }
      const dtMs = Math.min(50, Math.max(0, nowMs - lastNowMs));
      const dtSec = dtMs / 1000;
      lastNowMs = nowMs;

      const swallowEndMs = TOTAL_DURATION_MS * PHASE_SWALLOW_END;
      if (!committed) {
        portalElapsedMs = Math.min(swallowEndMs, portalElapsedMs + dtMs);
        if (portalElapsedMs >= swallowEndMs) {
          apexWaitMs += dtMs;
          if (destinationReadyRef.current || apexWaitMs >= MAX_APEX_WAIT_MS) {
            committed = true;
            callbacksRef.current.onCommitDestination();
          }
        }
      } else if (postCommitFrames < 2) {
        // Hold briefly inside the swirling singularity so React flushes and paints the destination
        postCommitFrames += 1;
      } else {
        portalElapsedMs = Math.min(TOTAL_DURATION_MS, portalElapsedMs + dtMs);
      }

      const t = clamp01(portalElapsedMs / TOTAL_DURATION_MS);

      // Anchor portal dead-center inside the visible live content viewport
      const rect = clipEl.getBoundingClientRect();
      const stageWidth = rect.width > 120 ? rect.width : vw;
      const stageLeft = rect.width > 120 ? rect.left : 0;
      const cx = stageLeft + stageWidth * 0.5;
      const cy = vh * 0.5;
      const localCx = cx - rect.left;
      const localCy = cy - rect.top;

      const minDim = Math.min(stageWidth, vh);
      const peakRadius = Math.max(112, Math.min(300, minDim * 0.39));
      const maxCornerDist =
        Math.hypot(Math.max(cx, vw - cx), Math.max(cy, vh - cy)) * 1.08;
      spinAccumRad += dtSec * ((Math.PI * 2.8) / (TOTAL_DURATION_MS / 1000));
      const spinRad = spinAccumRad;

      // Advance wormhole tunnel inward while swallowing, reverse sharply outward on emergence
      if (t < PHASE_SWALLOW_END) {
        depthPhase += dtSec * 3.1;
      } else if (t < PHASE_APEX_END) {
        depthPhase += dtSec * 1.6;
      } else {
        depthPhase -= dtSec * 3.9;
      }

      bgCtx.clearRect(0, 0, vw, vh);
      fgCtx.clearRect(0, 0, vw, vh);

      if (t < PHASE_OPEN_END) {
        // STEP 1-2: Open large symmetrical 3D circular portal while current page begins pulling inward
        const p = easeOutQuart(t / PHASE_OPEN_END);
        const portalR = peakRadius * (0.14 + p * 0.86);
        const voidAlpha = Math.min(0.96, p * 1.05);
        const clipR = maxCornerDist + (peakRadius * 1.02 - maxCornerDist) * easeInOutCubic(t / PHASE_OPEN_END);
        const scale = 1 - p * 0.16;

        applyStagePortal(clipR, scale, 1, localCx, localCy, cx, cy);
        drawWormholeCavity(cx, cy, portalR, voidAlpha, p, p * 0.25, spinRad, maxCornerDist);
        drawPortalRimAndParticles(cx, cy, portalR, 0.35 + p * 0.65, spinRad, 'in', p * 0.32, maxCornerDist, minDim);
      } else if (t < PHASE_SWALLOW_END) {
        // STEP 3: Current page zooms and vanishes symmetrically through the center of the portal
        const raw = (t - PHASE_OPEN_END) / (PHASE_SWALLOW_END - PHASE_OPEN_END);
        const pull = easeInCubic(raw);
        const clipPull = easeInOutCubic(raw);
        const portalR = peakRadius * (1 + Math.sin(raw * Math.PI) * 0.045);
        const clipR = peakRadius * 1.02 * (1 - clipPull);
        const scale = 0.84 * (1 - pull * 0.92);
        const opacity = raw < 0.72 ? 1 : 1 - (raw - 0.72) / 0.28;

        applyStagePortal(clipR, scale, opacity, localCx, localCy, cx, cy);
        drawWormholeCavity(cx, cy, portalR, 0.97, 1, 0.25 + pull * 0.75, spinRad, maxCornerDist);
        drawPortalRimAndParticles(cx, cy, portalR, 1, spinRad, 'in', 0.32 + raw * 0.68, maxCornerDist, minDim);
      } else if (t < PHASE_APEX_END || !committed || postCommitFrames < 2) {
        // STEP 4: Atomic destination commit & chunk-ready hold while screen is inside the singularity
        const raw = clamp01((t - PHASE_SWALLOW_END) / (PHASE_APEX_END - PHASE_SWALLOW_END));
        const portalR = peakRadius * (1.02 - Math.sin((raw + apexWaitMs * 0.0025) * Math.PI) * 0.04);

        applyStagePortal(0, 0.08, 0, localCx, localCy, cx, cy);
        drawWormholeCavity(cx, cy, portalR, 0.98, 1, 1, spinRad, maxCornerDist);
        drawPortalRimAndParticles(cx, cy, portalR, 1, spinRad, committed ? 'out' : 'in', raw * 0.14, maxCornerDist, minDim);
      } else if (t < PHASE_EMERGE_CORE_END) {
        // STEP 5: Destination page emerges out from the glowing singularity inside the portal
        const raw = (t - PHASE_APEX_END) / (PHASE_EMERGE_CORE_END - PHASE_APEX_END);
        const emerge = easeOutCubic(raw);
        const portalR = peakRadius * (1 + emerge * 0.06);
        const clipR = portalR * 0.985 * emerge;
        const scale = 0.08 + emerge * 0.72;
        const opacity = clamp01(raw / 0.42);

        applyStagePortal(clipR, scale, opacity, localCx, localCy, cx, cy);
        drawWormholeCavity(cx, cy, portalR, 0.97, 1, 1 - emerge * 0.55, spinRad, maxCornerDist);
        drawPortalRimAndParticles(cx, cy, portalR, 1, spinRad, 'out', 0.14 + raw * 0.42, maxCornerDist, minDim);
      } else if (t < PHASE_EXPAND_END) {
        // STEP 6: Portal & destination page expand smoothly outward together to fill the entire screen
        const raw = (t - PHASE_EMERGE_CORE_END) / (PHASE_EXPAND_END - PHASE_EMERGE_CORE_END);
        const expand = easeInOutCubic(raw);
        const settle = easeOutQuart(raw);
        const portalR = peakRadius * 1.06 + (maxCornerDist - peakRadius * 1.06) * expand;
        const clipR = portalR;
        const scale = 0.8 + settle * 0.2;
        const rimIntensity = Math.max(0.18, 1 - raw * 0.72);
        const voidAlpha = Math.max(0, 0.95 * (1 - raw * 0.95));

        applyStagePortal(clipR, scale, 1, localCx, localCy, cx, cy);
        drawWormholeCavity(cx, cy, portalR, voidAlpha, rimIntensity * 0.7, 0.18 * (1 - raw), spinRad, maxCornerDist);
        drawPortalRimAndParticles(cx, cy, portalR, rimIntensity, spinRad, 'out', 0.56 + raw * 0.44, maxCornerDist, minDim);
      } else {
        // STEP 7: Portal cleanly closes out past viewport edges leaving the new page fully interactive
        const raw = (t - PHASE_EXPAND_END) / (1 - PHASE_EXPAND_END);
        const fadeOut = 1 - easeOutCubic(raw);
        const closingR = maxCornerDist * (1 - raw * 0.02);

        applyStagePortal(null, 1, 1, localCx, localCy, cx, cy);
        if (fadeOut > 0.02) {
          drawPortalRimAndParticles(cx, cy, closingR, fadeOut * 0.28, spinRad, 'out', 1, maxCornerDist, minDim);
        }
      }

      if (t < 1 || !committed) {
        rafId = window.requestAnimationFrame(drawFrame);
      } else {
        finalize();
      }
    };

    rafId = window.requestAnimationFrame(drawFrame);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(safetyTimer);
      window.removeEventListener('resize', resize);
      resetStageStyles(clipEl, transformEl);
      resetStageStyles(mClipEl, mTransformEl);
      // Immediately release GPU/RAM canvas backing stores when portal finishes
      bgCanvas.width = 0;
      bgCanvas.height = 0;
      fgCanvas.width = 0;
      fgCanvas.height = 0;
    };
  }, [request, stageClipRef, stageTransformRef, modalClipRef, modalTransformRef, destinationReadyRef]);

  if (!request) return null;

  return (
    <>
      <canvas
        ref={bgCanvasRef}
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-[51] w-full h-full"
      />
      <canvas
        ref={fgCanvasRef}
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-[53] w-full h-full"
      />
    </>
  );
};
