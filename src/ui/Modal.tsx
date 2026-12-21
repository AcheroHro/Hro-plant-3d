import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

/**
 * Base de todas las ventanas: se cierran con Esc, el foco queda adentro mientras están abiertas y
 * vuelve a donde estaba al cerrar. Con una ventana abierta se puede agrandar la pantalla con dos
 * dedos (en el visor no, porque ahí los dos dedos mueven el modelo).
 */

const stack: symbol[] = [];
let modals = 0;
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const LOCKED = 'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover';
const ZOOMABLE = 'width=device-width, initial-scale=1.0, maximum-scale=5.0, user-scalable=yes, viewport-fit=cover';

/** Al volver a bloquear, el navegador regresa solo a tamaño normal */
function syncZoom() {
  document.querySelector('meta[name="viewport"]')?.setAttribute('content', modals ? ZOOMABLE : LOCKED);
}

/** Esc para lo que no es una ventana (menú de pieza, recorrido): solo responde lo que se abrió último */
export function useEscape(active: boolean, onEscape: () => void): void {
  const run = useRef(onEscape);
  run.current = onEscape;
  useEffect(() => {
    if (!active) return;
    const id = Symbol('esc');
    stack.push(id);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || stack[stack.length - 1] !== id) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      run.current();
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      stack.splice(stack.indexOf(id), 1);
    };
  }, [active]);
}

interface ModalProps {
  label: string;
  onClose: () => void;
  /** Clases del fondo: alineación, relleno y nivel */
  className?: string;
  /** Cerrar tocando afuera */
  closeOnBackdrop?: boolean;
  children: React.ReactNode;
}

export const Modal: React.FC<ModalProps> = ({
  label,
  onClose,
  className = 'z-50 flex items-center justify-center p-2 sm:p-4 bg-black/75 backdrop-blur-sm',
  closeOnBackdrop = false,
  children
}) => {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const id = Symbol(label);
    const before = document.activeElement as HTMLElement | null;
    stack.push(id);
    modals++;
    syncZoom();
    if (!box.current?.contains(document.activeElement)) box.current?.focus({ preventScroll: true });

    const onKey = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== id) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        // Sin esto, al cerrar una ventana el mismo Esc cerraría también la de abajo
        e.stopImmediatePropagation();
        close.current();
        return;
      }
      if (e.key !== 'Tab' || !box.current) return;
      const items = Array.from(box.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const at = document.activeElement;
      if (!box.current.contains(at) || (e.shiftKey ? at === first || at === box.current : at === last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      stack.splice(stack.indexOf(id), 1);
      modals--;
      syncZoom();
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
    // La ventana se monta al abrir y se desmonta al cerrar
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return createPortal(
    <div
      ref={box}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      tabIndex={-1}
      className={`fixed inset-0 select-none outline-none text-slate-100 ${className}`}
      onPointerDown={(e) => {
        if (closeOnBackdrop && e.target === e.currentTarget) onClose();
      }}
    >
      {children}
    </div>,
    document.body
  );
};
