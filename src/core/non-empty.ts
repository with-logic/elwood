/** A list of at least one item, and the guard that narrows a list to a non-empty list (PRD §5.4). */

/** A list of at least one item. */
export type NonEmpty<T> = readonly [T, ...T[]];

/** Whether `items` holds a first item: a sparse list's missing first item is not one. */
export const isNonEmpty = <T>(items: readonly T[]): items is NonEmpty<T> => Object.hasOwn(items, 0);
