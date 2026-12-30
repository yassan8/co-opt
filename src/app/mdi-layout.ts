export type MdiTileRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

type MdiTileLayoutOptions = {
  gap?: number;
  minWidth?: number;
  minHeight?: number;
  targetAspectRatio?: number;
};

export function calculateMdiTileLayout(
  windowCount: number,
  desktopWidth: number,
  desktopHeight: number,
  options: MdiTileLayoutOptions = {},
): MdiTileRect[] {
  const count = Math.max(0, Math.floor(Number(windowCount) || 0));
  if (count === 0) return [];

  const gap = Math.max(0, Math.floor(options.gap ?? 12));
  const minWidth = Math.max(1, Math.floor(options.minWidth ?? 420));
  const minHeight = Math.max(1, Math.floor(options.minHeight ?? 280));
  const targetAspectRatio = Math.max(0.1, options.targetAspectRatio ?? 1.5);
  const width = Math.max(1, Math.floor(Number(desktopWidth) || 1));
  const height = Math.max(1, Math.floor(Number(desktopHeight) || 1));
  const maxColumnsThatFit = Math.max(1, Math.floor((width - gap) / (minWidth + gap)));
  const maxColumns = Math.min(count, maxColumnsThatFit);

  let bestColumns = 1;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let columns = 1; columns <= maxColumns; columns += 1) {
    const rows = Math.ceil(count / columns);
    const tileWidth = Math.max(1, Math.floor((width - gap * (columns + 1)) / columns));
    const tileHeight = Math.max(minHeight, Math.floor((height - gap * (rows + 1)) / rows));
    const aspectPenalty = Math.abs(Math.log((tileWidth / tileHeight) / targetAspectRatio));
    const emptySlotPenalty = ((columns * rows) - count) / count;
    const score = aspectPenalty + emptySlotPenalty;
    if (score < bestScore) {
      bestScore = score;
      bestColumns = columns;
    }
  }

  const rows = Math.ceil(count / bestColumns);
  const tileWidth = Math.max(1, Math.floor((width - gap * (bestColumns + 1)) / bestColumns));
  const tileHeight = Math.max(minHeight, Math.floor((height - gap * (rows + 1)) / rows));

  return Array.from({ length: count }, (_, index) => {
    const row = Math.floor(index / bestColumns);
    const column = index % bestColumns;
    const itemsInRow = Math.min(bestColumns, count - row * bestColumns);
    const rowWidth = itemsInRow * tileWidth + Math.max(0, itemsInRow - 1) * gap;
    const rowStartX = Math.max(gap, Math.floor((width - rowWidth) / 2));
    return {
      x: rowStartX + column * (tileWidth + gap),
      y: gap + row * (tileHeight + gap),
      width: tileWidth,
      height: tileHeight,
    };
  });
}

// Store only geometry for this tab. Never replay URLs, lens data or analysis results.
export type MdiWindowLayout = MdiTileRect & {
  open: boolean;
  minimized: boolean;
  maximized: boolean;
  restoreBounds?: MdiTileRect | null;
  zIndex: number;
};

// Only the optimizer's own MDI frame handles this event. Keep its previous
// layout separate from restoreBounds, which belongs to maximize/unmaximize.
export const optimizerViewEvent = 'coopt:optimizer-view';
export const optimizerStatusEvent = 'coopt:optimizer-status';

export type MonitorWindow = MdiWindowLayout & {
  beforeMonitor?: Pick<MdiWindowLayout, 'maximized' | 'restoreBounds'> & MdiTileRect;
};

export function optimizerWindow<T extends MonitorWindow>(win: T, compact: boolean): T {
  if (compact === Boolean(win.beforeMonitor)) return win;
  if (!compact) return { ...win, ...win.beforeMonitor, beforeMonitor: undefined };
  const { x, y, width, height, maximized, restoreBounds } = win;
  return {
    ...win, beforeMonitor: { x, y, width, height, maximized, restoreBounds },
    width: Math.min(width, 386), height: Math.min(height, 246),
    maximized: false, restoreBounds: null,
  };
}

const defaultLayoutKey = 'coopt.workspace.windowLayout';

export function rememberMdiLayout(windows: Record<string, MdiWindowLayout>, focus: string, desktop: HTMLElement, layoutKey=defaultLayoutKey) {
  const items = Object.entries(windows).map(([id, w]) => ({
    id, open: w.open, minimized: w.minimized, maximized: w.maximized,
    x: w.x, y: w.y, width: w.width, height: w.height, zIndex: w.zIndex,
    restoreBounds: w.maximized ? w.restoreBounds : null,
  }));
  try {
    sessionStorage.setItem(layoutKey, JSON.stringify({
      items, focus, width: desktop.clientWidth, height: desktop.clientHeight,
      left: desktop.scrollLeft, top: desktop.scrollTop,
    }));
  } catch { /* The live workspace still works when browser storage is unavailable. */ }
}

export function recallMdiLayout(desktop: HTMLElement, layoutKey=defaultLayoutKey) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(layoutKey) || 'null');
    if (!Array.isArray(saved?.items)) return;
    const width = Math.max(320, desktop.clientWidth), height = Math.max(180, desktop.clientHeight);
    const fit = (rect: MdiTileRect): MdiTileRect | null => {
      if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return null;
      let {x, y, width: w, height: h} = rect;
      if (x < 0 || y < 0 || w < 1 || h < 1) return null;
      // A tiled desktop can intentionally extend below the viewport.
      if (width < saved.width) { w = Math.min(w, width); x = Math.min(x, width - w); }
      if (height < saved.height) { h = Math.min(h, height); y = Math.min(y, height - h); }
      return { x, y, width: w, height: h };
    };
    const items = new Map<string, MdiWindowLayout>();
    for (const item of saved.items) {
      const rect = fit(item);
      if (!rect || typeof item.id !== 'string' || typeof item.open !== 'boolean' ||
          !Number.isSafeInteger(item.zIndex) || item.zIndex < 0) continue;
      const restoreBounds = item.maximized ? fit(item.restoreBounds) : null;
      items.set(item.id, {
        ...(restoreBounds ? { x: 0, y: 0, width, height } : rect),
        maximized: !!restoreBounds, restoreBounds, open: item.open,
        minimized: item.minimized === true, zIndex: item.zIndex,
      });
    }
    return { items, focus: String(saved.focus), left: Number(saved.left) || 0, top: Number(saved.top) || 0 };
  } catch { return; }
}
