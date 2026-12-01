import { ImageItem, Stroke, TextItem } from "./types";

export interface DocState {
  strokes: Stroke[];
  texts: TextItem[];
  images: ImageItem[];
}

export interface HistoryCommand {
  undo(state: DocState): DocState;
  redo(state: DocState): DocState;
}

export class HistoryManager {
  private undoStack: HistoryCommand[] = [];
  private redoStack: HistoryCommand[] = [];
  private readonly maxEntries = 100;

  push(cmd: HistoryCommand): void {
    this.undoStack.push(cmd);
    if (this.undoStack.length > this.maxEntries) {
      this.undoStack.shift();
    }
    this.redoStack = [];
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(state: DocState): DocState | null {
    const cmd = this.undoStack.pop();
    if (!cmd) return null;
    this.redoStack.push(cmd);
    return cmd.undo(state);
  }

  redo(state: DocState): DocState | null {
    const cmd = this.redoStack.pop();
    if (!cmd) return null;
    this.undoStack.push(cmd);
    return cmd.redo(state);
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }
}

export function cloneStroke(s: Stroke): Stroke {
  return {
    ...s,
    points: s.points.map((p) => [p[0], p[1], p[2]]),
    bbox: [s.bbox[0], s.bbox[1], s.bbox[2], s.bbox[3]],
  };
}

export function cloneText(t: TextItem): TextItem {
  return {
    ...t,
    bbox: [t.bbox[0], t.bbox[1], t.bbox[2], t.bbox[3]],
  };
}

export function cloneImage(img: ImageItem): ImageItem {
  return {
    ...img,
    bbox: [img.bbox[0], img.bbox[1], img.bbox[2], img.bbox[3]],
  };
}

export function cloneState(state: DocState): DocState {
  return {
    strokes: state.strokes.map(cloneStroke),
    texts: state.texts.map(cloneText),
    images: state.images.map(cloneImage),
  };
}

export function createAddStrokesCommand(added: Stroke[]): HistoryCommand {
  const ids = new Set(added.map((s) => s.id));
  const snapshots = added.map(cloneStroke);
  return {
    undo: (st) => ({ ...st, strokes: st.strokes.filter((s) => !ids.has(s.id)) }),
    redo: (st) => ({ ...st, strokes: [...st.strokes, ...snapshots.map(cloneStroke)] }),
  };
}

export function createModifyStrokesCommand(
  before: Stroke[],
  after: Stroke[]
): HistoryCommand {
  const beforeMap = new Map(before.map((s) => [s.id, cloneStroke(s)]));
  const afterMap = new Map(after.map((s) => [s.id, cloneStroke(s)]));
  return {
    undo: (st) => ({
      ...st,
      strokes: st.strokes.map((s) =>
        beforeMap.has(s.id) ? cloneStroke(beforeMap.get(s.id)!) : s
      ),
    }),
    redo: (st) => ({
      ...st,
      strokes: st.strokes.map((s) =>
        afterMap.has(s.id) ? cloneStroke(afterMap.get(s.id)!) : s
      ),
    }),
  };
}

export function createStateSnapshotCommand(
  before: DocState,
  after: DocState
): HistoryCommand {
  const b = cloneState(before);
  const a = cloneState(after);
  return {
    undo: () => cloneState(b),
    redo: () => cloneState(a),
  };
}
