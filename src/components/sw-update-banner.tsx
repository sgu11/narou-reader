'use client';

import { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useTranslation } from '@/lib/i18n/client';
import { reduceMotionTransition } from '@/lib/ui/motion';

export function SWUpdateBanner() {
  const { t } = useTranslation();
  const [waiting, setWaiting] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [online, setOnline] = useState(true);
  const reduceMotion = useReducedMotion();
  const transition = reduceMotionTransition(Boolean(reduceMotion));

  useEffect(() => {
    if (typeof navigator === 'undefined') return;
    const syncOnline = () => setOnline(navigator.onLine);
    const id = window.setTimeout(syncOnline, 0);
    window.addEventListener('online', syncOnline);
    window.addEventListener('offline', syncOnline);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener('online', syncOnline);
      window.removeEventListener('offline', syncOnline);
    };
  }, []);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;

    let active = true;
    const onUpdateFound = (registration: ServiceWorkerRegistration) => {
      const installing = registration.installing;
      if (installing) {
        installing.onstatechange = () => {
          if (active && installing.state === 'installed' && navigator.serviceWorker.controller) {
            setWaiting(true);
          }
        };
      }
      if (active && registration.waiting && navigator.serviceWorker.controller) {
        setWaiting(true);
      }
    };

    let observedReg: ServiceWorkerRegistration | undefined;
    const handleUpdateFound = () => {
      if (observedReg) onUpdateFound(observedReg);
    };

    const attach = (reg: ServiceWorkerRegistration | undefined) => {
      if (!active || !reg || observedReg === reg) return;
      observedReg = reg;
      onUpdateFound(reg);
      reg.addEventListener('updatefound', handleUpdateFound);
    };

    void navigator.serviceWorker
      .getRegistration()
      .then((reg) => {
        if (!active) return;
        if (reg) {
          attach(reg);
          return;
        }
        // getRegistration can resolve before the sibling effect finishes registering the worker.
        void navigator.serviceWorker.ready.then(attach).catch(() => {});
      })
      .catch(() => {});

    return () => {
      active = false;
      observedReg?.removeEventListener('updatefound', handleUpdateFound);
    };
  }, []);

  function handleRefresh() {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    setWaiting(false);
    let reloaded = false;
    const reloadOnce = () => {
      if (reloaded) return;
      reloaded = true;
      window.location.reload();
    };
    navigator.serviceWorker?.addEventListener('controllerchange', reloadOnce, { once: true });
    void navigator.serviceWorker?.getRegistration().then((reg) => {
      if (reg?.waiting) {
        reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      } else {
        reloadOnce();
      }
    });
    window.setTimeout(reloadOnce, 1500);
  }

  return (
    <AnimatePresence>
      {waiting && online && !dismissed ? (
        <motion.div
          initial={reduceMotion ? false : { opacity: 0, y: -12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -12 }}
          transition={transition}
          className="flex flex-wrap items-center justify-center gap-3 bg-accent/95 px-4 py-2 text-sm font-medium text-accent-contrast shadow-pop"
        >
          <span role="status">{t('offline.swUpdateAvailable')}</span>
          <button
            type="button"
            onClick={handleRefresh}
            className="rounded-full bg-white/20 px-3 py-0.5 text-xs transition-colors hover:bg-white/30"
          >
            {t('offline.swUpdateRefresh')}
          </button>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            className="rounded-full px-3 py-0.5 text-xs underline hover:bg-white/20"
          >
            {t('offline.swUpdateDismiss')}
          </button>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
