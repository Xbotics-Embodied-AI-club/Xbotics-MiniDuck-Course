/**
 * Undo history of whole-state snapshots. Callers record once per finished gesture or button press,
 * so one undo takes back everything that gesture changed, including blocks it pushed along.
 */
export class EditHistory<T> {
  private snapshots: string[];
  private at = 0;

  constructor(
    initial: T,
    private readonly depth = 200,
  ) {
    this.snapshots = [JSON.stringify(initial)];
  }

  get canUndo(): boolean {
    return this.at > 0;
  }

  get canRedo(): boolean {
    return this.at < this.snapshots.length - 1;
  }

  /** Remember `state` as the newest step and drop whatever had been undone; repeating a state is no step. */
  record(state: T): void {
    const snapshot = JSON.stringify(state);
    if (snapshot === this.snapshots[this.at]) return;
    this.snapshots = [...this.snapshots.slice(0, this.at + 1), snapshot].slice(-(this.depth + 1));
    this.at = this.snapshots.length - 1;
  }

  undo(): T | null {
    return this.step(-1);
  }

  redo(): T | null {
    return this.step(1);
  }

  private step(by: number): T | null {
    const next = this.at + by;
    if (next < 0 || next >= this.snapshots.length) return null;
    this.at = next;
    return JSON.parse(this.snapshots[next]) as T;
  }
}
