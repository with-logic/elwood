/** A list of at least one item, and the guard that narrows a list to one (PRD §5.4). */

/** A list of at least one item. */
export type NonEmpty<T> = readonly [T, ...T[]];

/** Whether `items` holds at least one item. */
export const isNonEmpty = <T>(items: readonly T[]): items is NonEmpty<T> => items.length > 0;
