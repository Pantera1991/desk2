type Places = Record<string, HTMLElement>;
type Set = (update: (now: Places) => Places) => void;

/**
 * Refs for the empty elements of a template that a terminal, a chat or the front view is drawn into. React says by
 * itself when such an element comes, goes or gets another session, so nobody has to search the screen for them.
 * The ref of one place stays the same function, or React would take the element away and give it back at every render.
 */
export function tilePlaces<K extends string>(sets: Record<K, Set>): (kind: K, id: string) => (el: HTMLElement | null) => void {
  const refs = new Map<string, (el: HTMLElement | null) => void>();
  return (kind, id) => {
    const key = `${kind}:${id}`;
    const known = refs.get(key);
    if (known) return known;
    let last: HTMLElement | null = null;
    const ref = (el: HTMLElement | null) => {
      const gone = last;
      last = el;
      if (el) refs.set(key, ref);
      else refs.delete(key);
      sets[kind]((now) => {
        if (el) return now[id] === el ? now : { ...now, [id]: el };
        if (now[id] !== gone) return now;
        const { [id]: _, ...rest } = now;
        return rest;
      });
    };
    refs.set(key, ref);
    return ref;
  };
}
