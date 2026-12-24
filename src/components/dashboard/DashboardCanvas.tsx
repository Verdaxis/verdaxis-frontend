import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  GripVertical,
  Loader2,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-react';

import { useNamespace } from '../../hooks/useNamespace';
import type { DashboardSaveResult } from '../../hooks/useDashboardLayout';
import { InfoTip } from '../ui/InfoTip';
import { foldAway, positionsOf, rubberBand, slideFrom } from '../motion/effects';
import {
  GRID_COLUMNS,
  ROW_UNIT_REM,
  WIDGET_CATALOG,
  addWidget,
  canAddWidget,
  canMove,
  canResize,
  layoutsEqual,
  moveWidget,
  normalizeLayout,
  placeWidget,
  readingOrder,
  removeWidget,
  resizeWidget,
  rowBelow,
  type DashboardLayout,
  type DashboardWidget,
  type DashboardWidgetType,
  type MoveDirection,
  type ResizeDirection,
} from '../../utils/dashboardLayout';

interface DashboardCanvasProps {
  layout: DashboardLayout;
  defaultLayout: DashboardLayout;
  editing: boolean;
  onEditingChange: (editing: boolean) => void;
  /** Widgets the current view can show. Others are neither drawn nor offered. */
  isAvailable: (type: DashboardWidgetType) => boolean;
  renderWidget: (type: DashboardWidgetType) => React.ReactNode;
  onSave: (layout: DashboardLayout) => Promise<DashboardSaveResult>;
  /** Called with the outcome so the page can say whether the layout was kept. */
  onSaved?: (result: DashboardSaveResult) => void;
}

const MOVES: { direction: MoveDirection; Icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }> }[] = [
  { direction: 'left', Icon: ArrowLeft },
  { direction: 'right', Icon: ArrowRight },
  { direction: 'up', Icon: ArrowUp },
  { direction: 'down', Icon: ArrowDown },
];
const RESIZES: ResizeDirection[] = ['wider', 'narrower', 'taller', 'shorter'];

const controlButtonClass = 'inline-flex h-8 items-center justify-center gap-1 rounded-md border border-slate-300 bg-white px-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700';

const toolbarButtonClass = 'inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700';

/** CSS variables read by the md+ placement classes; see `cellClassName`. */
const cellStyle = (widget: DashboardWidget): React.CSSProperties => ({
  '--dash-col': `${widget.x + 1} / span ${widget.w}`,
  '--dash-row': `${widget.y + 1} / span ${widget.h}`,
  '--dash-h': `${widget.h * ROW_UNIT_REM}rem`,
} as React.CSSProperties);

// Below md the grid is one column in saved order (every cell spans the row).
// From md up the cell is placed on the 12-column grid. Spacing between rows is
// the cell's bottom padding, so a stacked default layout has the same 1.5rem
// rhythm as the page had before it became customizable.
const cellClassName = 'col-span-full min-w-0 pb-6 md:[grid-column:var(--dash-col)] md:[grid-row:var(--dash-row)]';

// Marks the place where a dragged widget will land. Its size is the widget's own.
const landingClassName = "relative before:absolute before:inset-x-0 before:bottom-6 before:top-0 before:rounded-xl before:border-2 before:border-dashed before:border-sky-400 before:content-['']";

/** `gap-x-6` of the grid, in px. */
const COLUMN_GAP = 24;
/** How near the pointer must be to the edge of the scroll container to scroll it, in px. */
const SCROLL_EDGE = 64;
const MAX_SCROLL_STEP = 16;
/** How far a dragged widget can leave the grid, in px. Less than the page padding, so the page does not grow. */
const OVERDRAG = 8;

/** Keeps `value` between 0 and `max`, with resistance past both ends. */
const hold = (value: number, max: number): number => {
  const inside = Math.min(Math.max(value, 0), Math.max(max, 0));
  return inside + rubberBand(value - inside, OVERDRAG);
};

const scrollParentOf = (element: HTMLElement): HTMLElement | null => {
  let parent = element.parentElement;
  while (parent && !/auto|scroll/.test(getComputedStyle(parent).overflowY)) parent = parent.parentElement;
  return parent;
};

/** Renders `commit` at once and slides `elements` from their old places to their new ones. */
const slideThrough = (elements: Element[], commit: () => void): void => {
  const before = positionsOf(elements);
  flushSync(commit);
  // A slide that still runs would count as part of the new place.
  for (const element of elements) element.getAnimations?.().forEach((animation) => animation.cancel());
  slideFrom(before);
};

const frameClassName = (widget: DashboardWidget): string => (
  WIDGET_CATALOG[widget.type].sizing === 'fixed'
    ? 'h-[28rem] overflow-auto md:h-[var(--dash-h)]'
    : 'md:min-h-[var(--dash-h)]'
);

export const DashboardCanvas: React.FC<DashboardCanvasProps> = ({
  layout,
  defaultLayout,
  editing,
  onEditingChange,
  isAvailable,
  renderWidget,
  onSave,
  onSaved,
}) => {
  const { t } = useNamespace('dashboard');
  const [draft, setDraft] = useState<DashboardLayout | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  /** The held widget, and the layout if it were dropped now. */
  const [drag, setDrag] = useState<{ id: string; layout: DashboardLayout } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<{ id: string; action: string } | null>(null);
  /** Widgets that fold away. They are still in the layout. */
  const leaving = useRef(new Set<string>());
  /** Lets go of the held widget without a change of the layout. Set only during a drag. */
  const releaseDrag = useRef<(() => void) | null>(null);

  // Edits apply to the widgets this view can show. Others are not carried along.
  const visible = useCallback((source: DashboardLayout): DashboardLayout => ({
    version: 1,
    widgets: normalizeLayout(source.widgets.filter((widget) => isAvailable(widget.type))),
  }), [isAvailable]);

  useEffect(() => {
    if (!editing) {
      releaseDrag.current?.();
      leaving.current.clear();
      setDrag(null);
      setDraft(null);
      setPickerOpen(false);
    }
  }, [editing]);
  useEffect(() => () => releaseDrag.current?.(), []);

  const working = useMemo(
    () => (editing ? (drag?.layout ?? draft ?? visible(layout)) : visible(layout)),
    [drag, draft, editing, layout, visible],
  );
  const workingRef = useRef(working);
  workingRef.current = working;
  // The order of the DOM holds still during a drag: a moved node loses its pointer capture.
  const ordered = useMemo(() => (drag ? working.widgets : readingOrder(working.widgets)), [drag, working]);
  const widgetLabel = useCallback(
    (type: DashboardWidgetType) => t(`commandCenter.customize.widgets.${type}.title`),
    [t],
  );

  // Reordering moves DOM nodes, which drops keyboard focus; put it back.
  useLayoutEffect(() => {
    const target = pendingFocus.current;
    if (!target || !gridRef.current) return;
    pendingFocus.current = null;
    const cell = gridRef.current.querySelector<HTMLElement>(`[data-widget-id="${target.id}"]`);
    if (!cell) {
      addButtonRef.current?.focus();
      return;
    }
    const button = cell.querySelector<HTMLButtonElement>(`[data-action="${target.action}"]`);
    if (button && !button.disabled) button.focus();
    else cell.querySelector<HTMLElement>('[data-widget-controls]')?.focus();
  }, [working]);

  const describePosition = (next: DashboardLayout, widget: DashboardWidget): string => {
    const order = readingOrder(next.widgets);
    return t('commandCenter.customize.announce.position', {
      widget: widgetLabel(widget.type),
      column: widget.x + 1,
      position: order.findIndex((entry) => entry.id === widget.id) + 1,
      count: order.length,
    });
  };

  const apply = (next: DashboardLayout, message: string, focus?: { id: string; action: string }) => {
    pendingFocus.current = focus ?? null;
    setDraft(next);
    setAnnouncement(message);
  };

  const handleMove = (widget: DashboardWidget, direction: MoveDirection) => {
    const next = moveWidget(working, widget.id, direction);
    const moved = next.widgets.find((entry) => entry.id === widget.id) as DashboardWidget;
    slideThrough([...(gridRef.current?.children ?? [])], () => {
      apply(next, describePosition(next, moved), { id: widget.id, action: `move-${direction}` });
    });
  };

  const handleResize = (widget: DashboardWidget, direction: ResizeDirection) => {
    const next = resizeWidget(working, widget.id, direction);
    const resized = next.widgets.find((entry) => entry.id === widget.id) as DashboardWidget;
    apply(
      next,
      t('commandCenter.customize.announce.resized', {
        widget: widgetLabel(widget.type),
        width: resized.w,
        height: resized.h,
      }),
      { id: widget.id, action: `resize-${direction}` },
    );
  };

  const startDrag = (event: React.PointerEvent<HTMLElement>, widget: DashboardWidget) => {
    const root = rootRef.current;
    const grid = gridRef.current;
    const cell = event.currentTarget.closest<HTMLElement>('[data-widget-id]');
    const frame = cell?.firstElementChild as HTMLElement | null | undefined;
    if (event.button !== 0 || releaseDrag.current || leaving.current.size > 0 || !root || !grid || !cell || !frame) return;

    const { pointerId } = event;
    event.currentTarget.setPointerCapture?.(pointerId);
    const start: DashboardLayout = { version: 1, widgets: ordered };
    const from = { x: event.clientX, y: event.clientY };
    let point = from;
    const corner = cell.getBoundingClientRect();
    const grab = { x: from.x - corner.left, y: from.y - corner.top };
    const height = cell.offsetHeight;
    const cells = [...grid.children] as HTMLElement[];
    const others = cells.filter((entry) => entry !== cell);
    // Measured once: the place of the pointer alone then decides the layout, so
    // two layouts cannot alternate under a pointer that holds still.
    const middles = new Map(others.map((entry) => [entry.dataset.widgetId, {
      y: entry.offsetTop + entry.offsetHeight / 2,
      startsBelow: entry.offsetTop >= cell.offsetTop + height,
    }]));
    const scroller = scrollParentOf(grid);
    const anchoring = scroller?.style.overflowAnchor ?? '';
    let shown = start;
    let frameId = 0;

    const keepHeight = () => { root.style.minHeight = `${root.offsetHeight}px`; };

    const follow = () => {
      const area = grid.getBoundingClientRect();
      const left = point.x - grab.x - area.left;
      const top = point.y - grab.y - area.top;
      const column = Math.round(left / ((area.width + COLUMN_GAP) / GRID_COLUMNS));
      const row = rowBelow(start, widget.id, column, (id) => {
        const middle = middles.get(id);
        return middle !== undefined && (middle.startsBelow ? top + height : top) > middle.y;
      });
      const next = placeWidget(start, widget.id, column, row);
      if (!layoutsEqual(next, shown)) {
        shown = next;
        slideThrough(others, () => setDrag({ id: widget.id, layout: next }));
        keepHeight();
      }
      const x = hold(left, area.width - cell.offsetWidth) - cell.offsetLeft;
      const y = hold(top, grid.offsetHeight - cell.offsetHeight) - cell.offsetTop;
      frame.style.transform = `translate(${x}px, ${y}px)`;
    };

    const tick = () => {
      if (scroller) {
        const view = scroller.getBoundingClientRect();
        // Only toward the side the pointer moved to, so a widget taken near an edge holds still.
        const past = point.y > from.y
          ? Math.max(point.y - (view.bottom - SCROLL_EDGE), 0)
          : Math.min(point.y - (view.top + SCROLL_EDGE), 0);
        if (past && point.y !== from.y) {
          scroller.scrollTop += Math.min(Math.max(past / 4, -MAX_SCROLL_STEP), MAX_SCROLL_STEP);
        }
      }
      follow();
      frameId = requestAnimationFrame(tick);
    };

    const release = () => {
      releaseDrag.current = null;
      cancelAnimationFrame(frameId);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKeyDown, true);
      frame.style.transform = '';
      // Stays above its neighbours while it settles.
      frame.style.zIndex = '1';
      root.style.minHeight = '';
      if (scroller) scroller.style.overflowAnchor = anchoring;
    };

    const finish = (drop: boolean) => {
      const landed = drop && !layoutsEqual(shown, start)
        ? shown.widgets.find((entry) => entry.id === widget.id)
        : undefined;
      slideThrough([...others, frame], () => {
        release();
        if (landed) apply(shown, describePosition(shown, landed), { id: widget.id, action: 'drag' });
        setDrag(null);
      });
    };

    const onMove = (moved: PointerEvent) => {
      if (moved.pointerId === pointerId) point = { x: moved.clientX, y: moved.clientY };
    };
    const onUp = (up: PointerEvent) => {
      if (up.pointerId !== pointerId) return;
      onMove(up);
      follow();
      finish(true);
    };
    const onCancel = (cancelled: PointerEvent) => {
      if (cancelled.pointerId === pointerId) finish(false);
    };
    const onKeyDown = (key: KeyboardEvent) => {
      if (key.key !== 'Escape') return;
      key.preventDefault();
      key.stopPropagation();
      finish(false);
    };

    releaseDrag.current = release;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKeyDown, true);
    cell.getAnimations?.().forEach((animation) => animation.cancel());
    // A page that gets shorter, or that scrolls to keep its content still, would move the grid under the pointer.
    keepHeight();
    if (scroller) scroller.style.overflowAnchor = 'none';
    frame.style.zIndex = '20';
    setDrag({ id: widget.id, layout: start });
    frameId = requestAnimationFrame(tick);
  };

  const handleRemove = (widget: DashboardWidget, button: HTMLElement) => {
    if (leaving.current.has(widget.id)) return;
    leaving.current.add(widget.id);
    void foldAway(button.closest('[data-widget-id]'), () => {
      // Reset, or the end of editing, was faster than the fold.
      if (!leaving.current.delete(widget.id)) return;
      apply(
        removeWidget(workingRef.current, widget.id),
        t('commandCenter.customize.announce.removed', { widget: widgetLabel(widget.type) }),
      );
    });
  };

  const handleAdd = (type: DashboardWidgetType) => {
    const next = addWidget(working, type);
    setPickerOpen(false);
    apply(
      next,
      t('commandCenter.customize.announce.added', { widget: widgetLabel(type) }),
      { id: type, action: 'move-up' },
    );
  };

  const handleReset = () => {
    leaving.current.clear();
    apply(visible(defaultLayout), t('commandCenter.customize.announce.reset'));
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const result = await onSave([...leaving.current].reduce((next, id) => removeWidget(next, id), working));
      setAnnouncement(t(result === 'saved'
        ? 'commandCenter.customize.announce.saved'
        : 'commandCenter.customize.announce.memoryOnly'));
      onSaved?.(result);
      onEditingChange(false);
    } finally {
      setSaving(false);
    }
  };

  const addable = (Object.keys(WIDGET_CATALOG) as DashboardWidgetType[])
    .filter((type) => isAvailable(type) && canAddWidget(working, type));
  const isDefault = layoutsEqual(working, visible(defaultLayout));

  return (
    <div
      ref={rootRef}
      onClickCapture={(event) => {
        // No other edit, and no save, while a widget is held.
        if (releaseDrag.current) event.stopPropagation();
      }}
    >
      {editing && (
        <div
          role="group"
          aria-label={t('commandCenter.customize.toolbarLabel')}
          className="mb-4 rounded-lg border border-sky-200 bg-sky-50 p-3 dark:border-sky-900/60 dark:bg-sky-950/30"
        >
          <div className="flex flex-wrap items-center gap-2">
            <button
              ref={addButtonRef}
              type="button"
              onClick={() => setPickerOpen((open) => !open)}
              aria-expanded={pickerOpen}
              aria-controls="dashboard-widget-picker"
              className={toolbarButtonClass}
            >
              <Plus className="h-4 w-4" aria-hidden />
              {t('commandCenter.customize.addWidget')}
            </button>
            <button type="button" onClick={handleReset} disabled={isDefault} className={toolbarButtonClass}>
              <RotateCcw className="h-4 w-4" aria-hidden />
              {t('commandCenter.customize.reset')}
            </button>
            <InfoTip about={t('commandCenter.customize.toolbarLabel')}>{t('commandCenter.customize.hint')}</InfoTip>
            <div className="ml-auto flex items-center gap-2">
              <button type="button" onClick={() => onEditingChange(false)} disabled={saving} className={toolbarButtonClass}>
                {t('commandCenter.customize.cancel')}
              </button>
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={saving}
                className="inline-flex items-center gap-2 rounded-md bg-emerald-600 px-3 py-2 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
                {saving ? t('commandCenter.customize.saving') : t('commandCenter.customize.save')}
              </button>
            </div>
          </div>
          {pickerOpen && (
            <div
              id="dashboard-widget-picker"
              role="group"
              aria-label={t('commandCenter.customize.pickerLabel')}
              className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3"
            >
              {addable.length === 0 ? (
                <p className="text-sm text-slate-600 dark:text-slate-400">{t('commandCenter.customize.addWidgetNone')}</p>
              ) : addable.map((type) => (
                <div
                  key={type}
                  className="flex items-center rounded-md border border-slate-200 bg-white pr-2 transition-colors hover:border-sky-400 dark:border-slate-700 dark:bg-slate-900"
                >
                  <button
                    type="button"
                    onClick={() => handleAdd(type)}
                    data-picker-type={type}
                    className="min-w-0 flex-1 rounded-md p-3 text-left text-sm font-semibold text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 dark:text-white"
                  >
                    {t('commandCenter.customize.addNamed', { widget: widgetLabel(type) })}
                  </button>
                  <InfoTip about={widgetLabel(type)}>{t(`commandCenter.customize.widgets.${type}.description`)}</InfoTip>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div role="status" aria-live="polite" className="sr-only" data-testid="dashboard-announcer">{announcement}</div>

      {ordered.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 px-6 py-10 text-center dark:border-slate-700">
          <h2 className="text-base font-semibold text-slate-700 dark:text-slate-200">{t('commandCenter.customize.emptyTitle')}</h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            {t(editing ? 'commandCenter.customize.emptyEditBody' : 'commandCenter.customize.emptyBody')}
          </p>
        </div>
      ) : (
        <div
          ref={gridRef}
          data-dashboard-grid
          data-editing={editing ? 'true' : undefined}
          className="relative -mb-6 grid grid-cols-1 items-start gap-x-6 md:grid-cols-12"
        >
          {ordered.map((widget) => {
            const label = widgetLabel(widget.type);
            const held = drag?.id === widget.id;
            return (
              <div
                key={widget.id}
                data-widget-id={widget.id}
                data-widget-type={widget.type}
                className={held ? `${cellClassName} ${landingClassName}` : cellClassName}
                style={cellStyle(widget)}
              >
                {editing ? (
                  <div
                    className={`relative rounded-[20px] p-2 ring-2 ring-sky-400/60 transition-[scale] duration-150 motion-reduce:transition-none ${
                      held
                        ? 'bg-sky-50 shadow-2xl [scale:1.01] motion-reduce:[scale:none] dark:bg-slate-900'
                        : 'bg-sky-50/50 dark:bg-sky-950/20'
                    }`}
                  >
                    <div
                      role="group"
                      aria-label={t('commandCenter.customize.controlsLabel', { widget: label })}
                      data-widget-controls
                      tabIndex={-1}
                      className="mb-2 flex flex-wrap items-center gap-1"
                    >
                      {/* For a pointer only. The buttons do the same from the keyboard. */}
                      <span
                        aria-hidden="true"
                        title={t('commandCenter.customize.drag', { widget: label })}
                        data-drag-handle
                        onPointerDown={(event) => startDrag(event, widget)}
                        className={`inline-flex h-8 w-8 touch-none select-none items-center justify-center rounded-md text-sky-800 hover:bg-sky-100 dark:text-sky-200 dark:hover:bg-sky-900/40 ${held ? 'cursor-grabbing' : 'cursor-grab'}`}
                      >
                        <GripVertical className="h-4 w-4" />
                      </span>
                      <span className="mr-2 text-xs font-bold uppercase tracking-wide text-sky-800 dark:text-sky-200">{label}</span>
                      {MOVES.map(({ direction, Icon }) => (
                        <button
                          key={direction}
                          type="button"
                          data-action={`move-${direction}`}
                          aria-label={t(`commandCenter.customize.move.${direction}`, { widget: label })}
                          title={t(`commandCenter.customize.move.${direction}`, { widget: label })}
                          disabled={!canMove(working, widget.id, direction)}
                          onClick={() => handleMove(widget, direction)}
                          className={controlButtonClass}
                        >
                          <Icon className="h-4 w-4" aria-hidden />
                        </button>
                      ))}
                      {RESIZES.map((direction) => (
                        <button
                          key={direction}
                          type="button"
                          data-action={`resize-${direction}`}
                          aria-label={t(`commandCenter.customize.resize.${direction}`, { widget: label })}
                          disabled={!canResize(working, widget.id, direction)}
                          onClick={() => handleResize(widget, direction)}
                          className={controlButtonClass}
                        >
                          {t(`commandCenter.customize.resizeShort.${direction}`)}
                        </button>
                      ))}
                      <button
                        type="button"
                        data-action="remove"
                        aria-label={t('commandCenter.customize.remove', { widget: label })}
                        title={t('commandCenter.customize.remove', { widget: label })}
                        onClick={(event) => handleRemove(widget, event.currentTarget)}
                        className={`${controlButtonClass} ml-auto text-red-700 dark:text-red-300`}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </button>
                    </div>
                    {/* Inert: a preview, so a stray click cannot confirm a trade. */}
                    <div inert className={`pointer-events-none select-none ${frameClassName(widget)}`}>
                      {renderWidget(widget.type)}
                    </div>
                  </div>
                ) : (
                  <div className={frameClassName(widget)}>{renderWidget(widget.type)}</div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
