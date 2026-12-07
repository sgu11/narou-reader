'use client';

import { useEffect, useRef } from 'react';

export function PacingBar() {
  const fillRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let frameId = 0;
    const update = () => {
      frameId = 0;
      const height = document.documentElement.scrollHeight - window.innerHeight;
      const progress = height > 0 ? Math.max(0, Math.min(1, window.scrollY / height)) : 0;
      if (fillRef.current) fillRef.current.style.transform = `scaleX(${progress})`;
    };
    const schedule = () => {
      if (!frameId) frameId = requestAnimationFrame(update);
    };
    update();
    const resize = new ResizeObserver(schedule);
    resize.observe(document.body);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    return () => {
      resize.disconnect();
      cancelAnimationFrame(frameId);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, []);

  return (
    <div
      className="pointer-events-none fixed inset-x-0 top-0 z-30 h-[2px] w-full bg-transparent"
      aria-hidden="true"
    >
      <div
        ref={fillRef}
        className="h-full origin-left bg-accent motion-safe:transition-transform motion-safe:duration-150"
        style={{ transform: 'scaleX(0)' }}
      />
    </div>
  );
}
