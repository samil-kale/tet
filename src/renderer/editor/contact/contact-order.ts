import type { Contact } from "../../../shared/types/contacts";

/** Whether nothing that orders the contacts changed but messages being read. */
function onlyRead(before: ReadonlyMap<number, Contact>, next: readonly Contact[]): boolean {
  return (
    before.size === next.length &&
    next.every((contact) => {
      const old = before.get(contact.id);
      return (
        old !== undefined && old.last?.at === contact.last?.at && old.openNotes === contact.openNotes && (old.unread || !contact.unread)
      );
    })
  );
}

/**
 * `next`, main's newest list, in the order `shown` had while messages were only read since: a contact
 * read by the click opening it stays under the pointer, for a double click's second, and takes its new
 * place with the next change that orders the contacts anew.
 */
export function keepOrder(shown: readonly Contact[] | undefined, next: readonly Contact[]): readonly Contact[] {
  const before = new Map(shown?.map((contact) => [contact.id, contact]));
  if (!shown || !onlyRead(before, next)) {
    return next;
  }
  const byId = new Map(next.map((contact) => [contact.id, contact]));
  return shown.flatMap((contact) => byId.get(contact.id) ?? []);
}
