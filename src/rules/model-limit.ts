// A model's own weekly limit: the window `seven_day_<scope>` and the name it is shown under.

const SCOPED_WINDOW = /^seven_day_([a-z0-9_]{1,24})$/;

/** The scope key of a model's own weekly window (`fable`); null for any other window. */
export function modelScope(window: string): string | null {
  return SCOPED_WINDOW.exec(window)?.[1] ?? null;
}

/** The scope as a name: `_` as a space, the first letter up (the model's display name is not stored). */
export function scopeName(scope: string): string {
  const words = scope.replaceAll("_", " ");
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}
