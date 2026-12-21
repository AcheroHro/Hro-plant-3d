import React, { Suspense } from 'react';
import { usePipingStore } from '../store/usePipingStore';

/**
 * Las ventanas se bajan recién cuando se abren, así la app arranca más rápido. Sin señal funcionan
 * igual: el service worker ya las dejó guardadas.
 */

/** Si la ventana no se pudo bajar (sin señal en la primera visita), avisa en vez de romper la app */
export class LoadGuard extends React.Component<{ onFail?: () => void; fallback?: React.ReactNode; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.error('No se pudo mostrar una parte de la app:', error);
    this.props.onFail?.();
  }
  render() {
    return this.state.failed ? (this.props.fallback ?? null) : this.props.children;
  }
}

export const LazyModal: React.FC<{ open: boolean; onFail: () => void; children: React.ReactNode }> = ({ open, onFail, children }) => {
  if (!open) return null;
  const fail = () => {
    onFail();
    usePipingStore.setState({ statusMessage: 'No se pudo abrir la ventana. Revisá la señal, recargá la app y probá de nuevo.' });
  };
  return (
    <LoadGuard onFail={fail}>
      <Suspense fallback={<div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center text-sm text-slate-200">Abriendo…</div>}>
        {children}
      </Suspense>
    </LoadGuard>
  );
};
