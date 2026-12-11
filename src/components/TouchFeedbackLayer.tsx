import React, {useEffect, useRef} from 'react';

const INTERACTIVE_SELECTOR = [
  'button:not(:disabled)',
  'a[href]',
  '[role="button"]:not([aria-disabled="true"])',
  '[role="tab"]:not([aria-disabled="true"])',
  '[data-ra-interactive="true"]',
  '.ra-card-interactive',
].join(',');

const DROPLET_COLORS = [
  'rgba(239, 68, 68, 0.92)', // Crimson red neon
  'rgba(248, 113, 113, 0.88)', // Light red highlight
  'rgba(203, 213, 225, 0.85)', // Silver water reflection
  'rgba(255, 255, 255, 0.9)', // Pure highlight
] as const;

const MAX_ACTIVE_DROPLETS = 22;
const MAX_ACTIVE_RIPPLES = 3;

interface WaterDroplet {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  color: string;
  alpha: number;
  gravity: number;
}

interface SplashRipple {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  alpha: number;
}

export const TouchFeedbackLayer: React.FC = React.memo(() => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dropletsRef = useRef<WaterDroplet[]>([]);
  const ripplesRef = useRef<SplashRipple[]>([]);
  const animFrameRef = useRef<number | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', {alpha: true});
    if (!ctx) return;

    const motionMq = window.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null;
    let reducedMotion = motionMq ? motionMq.matches : false;
    let viewWidth = window.innerWidth || 360;
    let viewHeight = window.innerHeight || 640;
    let lastFrameMs = 0;
    const springTimers = new WeakMap<HTMLElement, number>();
    const springRafs = new WeakMap<HTMLElement, number>();

    const handleResize = () => {
      viewWidth = window.innerWidth || 360;
      viewHeight = window.innerHeight || 640;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.floor(viewWidth * dpr);
      canvas.height = Math.floor(viewHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    let resizeTimer: number | null = null;
    const onResize = () => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(handleResize, 120);
    };

    const onMotionChange = (e: MediaQueryListEvent) => {
      reducedMotion = e.matches;
      if (reducedMotion) {
        dropletsRef.current.length = 0;
        ripplesRef.current.length = 0;
        if (animFrameRef.current !== null) {
          cancelAnimationFrame(animFrameRef.current);
          animFrameRef.current = null;
        }
        ctx.clearRect(0, 0, viewWidth, viewHeight);
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        dropletsRef.current.length = 0;
        ripplesRef.current.length = 0;
        if (animFrameRef.current !== null) {
          cancelAnimationFrame(animFrameRef.current);
          animFrameRef.current = null;
        }
        ctx.clearRect(0, 0, viewWidth, viewHeight);
      }
    };

    handleResize();

    const animate = (nowMs: number) => {
      const dtScale = lastFrameMs > 0 ? Math.min(2, Math.max(0.5, (nowMs - lastFrameMs) / 16.67)) : 1;
      lastFrameMs = nowMs;

      ctx.clearRect(0, 0, viewWidth, viewHeight);

      const droplets = dropletsRef.current;
      const ripples = ripplesRef.current;

      // Update and draw impact ripples using lightweight outer glow stroke (no shadowBlur GPU stall)
      for (let i = ripples.length - 1; i >= 0; i--) {
        const r = ripples[i];
        r.radius += 2.1 * dtScale;
        r.alpha -= 0.052 * dtScale;

        if (r.alpha <= 0 || r.radius >= r.maxRadius) {
          ripples.splice(i, 1);
          continue;
        }

        ctx.beginPath();
        ctx.arc(r.x, r.y, r.radius, 0, Math.PI * 2);
        ctx.globalAlpha = r.alpha * 0.28;
        ctx.strokeStyle = 'rgba(239, 68, 68, 1)';
        ctx.lineWidth = 4.5;
        ctx.stroke();

        ctx.globalAlpha = r.alpha * 0.8;
        ctx.strokeStyle = 'rgba(248, 113, 113, 1)';
        ctx.lineWidth = 1.25;
        ctx.stroke();
      }

      // Update and draw 3D water droplets without per-particle save/restore or shadowBlur
      for (let i = droplets.length - 1; i >= 0; i--) {
        const d = droplets[i];
        d.vy += d.gravity * dtScale;
        d.x += d.vx * dtScale;
        d.y += d.vy * dtScale;
        d.alpha -= 0.032 * dtScale;

        if (d.alpha <= 0 || d.y > viewHeight + 40) {
          droplets.splice(i, 1);
          continue;
        }

        const clampedAlpha = Math.max(0, d.alpha);

        // Soft crimson halo replacing expensive Canvas shadowBlur
        ctx.globalAlpha = clampedAlpha * 0.24;
        ctx.fillStyle = 'rgba(239, 68, 68, 1)';
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.radius + 1.8, 0, Math.PI * 2);
        ctx.fill();

        // Droplet body
        ctx.globalAlpha = clampedAlpha;
        ctx.fillStyle = d.color;
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.radius, 0, Math.PI * 2);
        ctx.fill();

        // Glass specular white dot highlight for 3D look
        if (d.radius > 2) {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
          ctx.beginPath();
          ctx.arc(d.x - d.radius * 0.3, d.y - d.radius * 0.3, Math.max(1, d.radius * 0.32), 0, Math.PI * 2);
          ctx.fill();
        }
      }

      ctx.globalAlpha = 1;

      if (droplets.length > 0 || ripples.length > 0) {
        animFrameRef.current = requestAnimationFrame(animate);
      } else {
        animFrameRef.current = null;
        lastFrameMs = 0;
      }
    };

    const triggerSplash = (clientX: number, clientY: number, targetEl: HTMLElement | null, isTouch: boolean) => {
      if (reducedMotion || document.visibilityState === 'hidden') return;

      // Element 3D tap spring without forcing synchronous layout reflow on pointerdown
      if (targetEl && !targetEl.classList.contains('ra-center-orb')) {
        const prevTimer = springTimers.get(targetEl);
        if (prevTimer !== undefined) window.clearTimeout(prevTimer);
        const prevRaf = springRafs.get(targetEl);
        if (prevRaf !== undefined) cancelAnimationFrame(prevRaf);

        const hadClass = targetEl.classList.contains('ra-tap-spring');
        const applyClass = () => {
          targetEl.classList.add('ra-tap-spring');
          const id = window.setTimeout(() => {
            targetEl.classList.remove('ra-tap-spring');
            springTimers.delete(targetEl);
          }, 185);
          springTimers.set(targetEl, id);
        };

        if (hadClass) {
          targetEl.classList.remove('ra-tap-spring');
          springRafs.set(targetEl, requestAnimationFrame(applyClass));
        } else {
          applyClass();
        }
      }

      const ripples = ripplesRef.current;
      if (ripples.length >= MAX_ACTIVE_RIPPLES) {
        ripples.shift();
      }
      ripples.push({
        x: clientX,
        y: clientY,
        radius: 4,
        maxRadius: 28,
        alpha: 0.72,
      });

      const droplets = dropletsRef.current;
      const count = isTouch || viewWidth < 640 ? 7 : 10;
      const overflow = droplets.length + count - MAX_ACTIVE_DROPLETS;
      if (overflow > 0) {
        droplets.splice(0, overflow);
      }

      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.35;
        const speed = Math.random() * 4.4 + 1.8;
        droplets.push({
          x: clientX,
          y: clientY,
          vx: Math.cos(angle) * speed * (0.65 + Math.random() * 0.6),
          vy: -Math.abs(Math.sin(angle) * speed) - (Math.random() * 3.4 + 1.4),
          radius: Math.random() * 2.1 + 1.3,
          color: DROPLET_COLORS[i % DROPLET_COLORS.length],
          alpha: 0.82,
          gravity: 0.48 + Math.random() * 0.1,
        });
      }

      if (animFrameRef.current === null) {
        lastFrameMs = performance.now();
        animFrameRef.current = requestAnimationFrame(animate);
      }
    };

    const resolveTarget = (rawTarget: EventTarget | null): HTMLElement | null => {
      if (!(rawTarget instanceof Element)) return null;
      const el = rawTarget.closest(INTERACTIVE_SELECTOR);
      if (!(el instanceof HTMLElement)) return null;
      if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') {
        return null;
      }
      return el;
    };

    const handlePointerDown = (ev: PointerEvent) => {
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      const targetEl = resolveTarget(ev.target);
      triggerSplash(ev.clientX, ev.clientY, targetEl, ev.pointerType === 'touch');
    };

    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      if (ev.repeat) return;
      const targetEl = resolveTarget(ev.target);
      if (!targetEl) return;
      const tag = targetEl.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      const rect = targetEl.getBoundingClientRect();
      triggerSplash(rect.left + rect.width / 2, rect.top + rect.height / 2, targetEl, false);
    };

    window.addEventListener('resize', onResize, {passive: true});
    document.addEventListener('visibilitychange', onVisibilityChange);
    motionMq?.addEventListener?.('change', onMotionChange);
    document.addEventListener('pointerdown', handlePointerDown, {passive: true, capture: true});
    document.addEventListener('keydown', handleKeyDown, {passive: true, capture: true});

    return () => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      motionMq?.removeEventListener?.('change', onMotionChange);
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
      if (animFrameRef.current !== null) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[9999] w-full h-full"
    />
  );
});
