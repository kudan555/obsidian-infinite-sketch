import { Stroke } from "./types";

export interface HistoryCommand {
  undo(strokes: Stroke[]): Stroke[];
  redo(strokes: Stroke[]): Stroke[];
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

  undo(strokes: Stroke[]): Stroke[] | null {
    const cmd = this.undoStack.pop();
    if (!cmd) return null;
    this.redoStack.push(cmd);
    return cmd.undo(strokes);
  }

  redo(strokes: Stroke[]): Stroke[] | null {
    const cmd = this.redoStack.pop();
    if (!cmd) return null;
    this.undoStack.push(cmd);
    return cmd.redo(strokes);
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

export function createAddStrokesCommand(added: Stroke[]): HistoryCommand {
  const ids = new Set(added.map((s) => s.id));
  const snapshots = added.map(cloneStroke);
  return {
    undo: (strokes) => strokes.filter((s) => !ids.has(s.id)),
    redo: (strokes) => [...strokes, ...snapshots.map(cloneStroke)],
  };
}

export function createRemoveStrokesCommand(removed: Stroke[]): HistoryCommand {
  const ids = new Set(removed.map((s) => s.id));
  const snapshots = removed.map(cloneStroke);
  return {
    undo: (strokes) => [...strokes, ...snapshots.map(cloneStroke)],
    redo: (strokes) => strokes.filter((s) => !ids.has(s.id)),
  };
}

export function createModifyStrokesCommand(
  before: Stroke[],
  after: Stroke[]
): HistoryCommand {
  const beforeMap = new Map(before.map((s) => [s.id, cloneStroke(s)]));
  const afterMap = new Map(after.map((s) => [s.id, cloneStroke(s)]));
  return {
    undo: (strokes) =>
      strokes.map((s) => (beforeMap.has(s.id) ? cloneStroke(beforeMap.get(s.id)!) : s)),
    redo: (strokes) =>
      strokes.map((s) => (afterMap.has(s.id) ? cloneStroke(afterMap.get(s.id)!) : s)),
  };
}

/** Used by slice eraser: replaces original strokes with split remaining pieces. */
export function createSnapshotReplaceCommand(
  beforeAll: Stroke[],
  afterAll: Stroke[]
): HistoryCommand {
  const beforeSnap = beforeAll.map(cloneStroke);
  const afterSnap = afterAll.map(cloneStroke);
  return {
    undo: () => beforeSnap.map(cloneStroke),
    redo: () => afterSnap.map(cloneStroke),
  };
}
