import React, { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MapPin, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { PORTS } from '../../../data';
import { readCurveSelection, readMarketplaceSelection } from '../../../utils/curveSelection';
import type { Port } from '../../../types';
import coast from '../assets/port-coast.svg';
import './PortMapLink.css';

type Selection = {
  ports: Port[];
  trigger: HTMLButtonElement;
  scopeKey?: string | null;
};
const MapContext = createContext<{
  selected?: Selection;
  open: (selection: Selection) => void;
  comparisonPort?: string;
  id: string;
} | null>(null);

const lookup = (name?: string) => PORTS.find(port => port.name === name);

export function PortMapLink({ port, ports = [], children }: {
  port: string;
  ports?: readonly string[];
  children?: React.ReactNode;
}) {
  const context = useContext(MapContext);
  const { t } = useTranslation('desk');
  const ref = useRef<HTMLButtonElement>(null);
  const primary = lookup(port);
  if (!context || !primary) return <>{children ?? port}</>;
  // A broad search has no implied second port. Only compare a named pair or the pinned draft.
  const others = [...new Set(ports.filter(name => name !== port))];
  const expanded = context.selected?.trigger === ref.current;
  return (
    <button type="button" className="vela-port-link" ref={ref}
      aria-label={t('portMap.open', { port })} aria-expanded={expanded}
      aria-controls={expanded ? context.id : undefined}
      onMouseDown={event => event.preventDefault()}
      onClick={event => {
        // Freeze the selected market at the tap. Later workspace changes cannot
        // rewrite an open comparison or move the underlying chart.
        const other = lookup(others.length === 1 ? others[0] : context.comparisonPort
          ?? readCurveSelection()?.port ?? readMarketplaceSelection()?.port);
        context.open({
          ports: other && other !== primary ? [primary, other] : [primary],
          trigger: event.currentTarget,
        });
      }}>
      <MapPin size={15} aria-hidden />{children ?? port}
    </button>
  );
}

// Equirectangular, fitting the shortest interval of longitude across the date line.
// The projected coast is local. No buyer queries or selected ports go to a tile server.
function PortMap({ selection, close, id }: { selection: Selection; close: () => void; id: string }) {
  const { ports, trigger } = selection;
  const { t } = useTranslation('desk');
  const frame = useRef<HTMLElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const [size, resize] = useState({ width: 360, height: 260 });
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width && entry.contentRect.height) resize(entry.contentRect);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (document.activeElement === trigger) dismiss.current?.focus({ preventScroll: true });
  }, [trigger]);

  const { width, height } = size;
  const [primary, other = primary] = ports;
  const { lat, lng } = primary.location;
  const dx = ((other.location.lng - lng + 540) % 360) - 180;
  const dy = other.location.lat - lat;
  const centerLat = lat + dy / 2;
  const centerLng = lng + dx / 2;
  const ratio = Math.cos(centerLat * Math.PI / 180);
  const inset = Math.min(24, height / 7);
  const scale = Math.min(45, width * 0.68 / Math.max(8, Math.abs(dx) * ratio),
    (height - inset * 2) * 0.75 / Math.max(6, Math.abs(dy)));
  const world = 360 * ratio * scale;
  const x = width / 2 - (180 + centerLng) * scale * ratio;
  const y = height / 2 - (90 - centerLat) * scale + inset;
  return (
    <section ref={frame} className="vela-port-map" aria-label={t('portMap.region')} id={id}>
      {[-world, 0, world].filter(offset => x + offset < width && x + offset + world > 0).map(offset =>
        <img key={offset} src={coast} alt="" aria-hidden="true" draggable={false}
          width={36000} height={18000} style={{ left: x + offset, top: y, width: world, height: 180 * scale }} />
      )}
      {ports.map((port, index) => {
        const left = width / 2 + (index ? 1 : -1) * dx * ratio * scale / 2;
        const top = height / 2 + inset - (index ? 1 : -1) * dy * scale / 2;
        return <span key={port.id} className="vela-port-pin" style={{ left, top }} data-primary={!index}>
          <strong style={left > width / 2 ? { right: 14 } : { left: 14 }}>{port.name}</strong>
        </span>;
      })}
      <button type="button" ref={dismiss} onClick={close} onMouseDown={event => event.preventDefault()}>
        <X size={16} aria-hidden />{t('portMap.close')}
      </button>
    </section>
  );
}

function availableWidth(trigger: HTMLButtonElement) {
  const space = trigger.closest('.desk-drawer')?.getBoundingClientRect().left ?? 0;
  return space >= 640 ? space : 0;
}

/** Keep the editor and workspace mounted. A wide desk can borrow the area beside it. */
export function PortMapScope({ scopeKey, comparisonPort, children }: React.PropsWithChildren<{
  scopeKey?: string | null;
  comparisonPort?: string;
}>) {
  const id = useId();
  const [selection, setSelection] = useState<Selection>();
  const [width, setWidth] = useState(0);
  const selected = selection?.scopeKey === scopeKey ? selection : undefined;
  useEffect(() => setSelection(undefined), [scopeKey]);
  const close = () => {
    if (selected && document.getElementById(id)?.contains(document.activeElement)) {
      selected.trigger.focus({ preventScroll: true });
    }
    setSelection(undefined);
  };
  useLayoutEffect(() => {
    if (!selected) return;
    const drawer = selected.trigger.closest('.desk-drawer');
    const measure = () => setWidth(availableWidth(selected.trigger));
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    if (drawer) observer?.observe(drawer);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [selected]);
  useEffect(() => {
    if (!selected) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing
        || document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      close();
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [selected, id]);

  const map = selected && <PortMap selection={selected} id={id} close={close} />;
  const open = (next: Selection) => {
    if (selected?.trigger === next.trigger) return close();
    setWidth(availableWidth(next.trigger));
    setSelection({ ...next, scopeKey });
  };
  return <MapContext.Provider value={{ selected, id, comparisonPort, open }}>
    {map && width > 0 ? createPortal(<div className="vela-port-side" style={{ width }}>{map}</div>, document.body) : map}
    {children}
  </MapContext.Provider>;
}
