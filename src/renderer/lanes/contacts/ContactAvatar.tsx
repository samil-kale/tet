import { useEffect, useState } from "react";
import type { Contact } from "../../../shared/types/contacts";
import { initialsOf } from "../../editor/contact/contact-words";

/** Each picture that came, by its address and when it was kept: a row shown again draws it at once. */
const pictures = new Map<string, string>();

/** Each picture being asked for, however many rows show its address. */
const asking = new Map<string, Promise<void>>();

/**
 * A contact's avatar: the profile picture of its first WhatsApp address that has one to show, else
 * the first letters of its name. A picture is asked for only while its row is shown, and one not kept
 * yet only while WhatsApp is connected (`online`); what does not come is asked for again next time
 * the row is shown, main answering at once for an address it gave up on.
 */
export function ContactAvatar({ contact, name, online }: { contact: Contact; name: string; online: boolean }) {
  const address = contact.addresses.find((entry) => entry.channel === "whatsapp" && entry.picture !== "none");
  const addressId = address?.id;
  const kept = address?.channel === "whatsapp" ? address.picture : undefined;
  const key = addressId === undefined ? undefined : `${addressId}:${kept ?? "new"}`;
  const [, setCame] = useState<string>();

  useEffect(() => {
    if (addressId === undefined || key === undefined || pictures.has(key) || (kept === undefined && !online)) {
      return;
    }
    let current = true;
    let asked = asking.get(key);
    if (!asked) {
      asked = window.tet.contacts
        .picture(addressId)
        .then((image) => {
          if (image !== null) {
            pictures.set(key, image);
          }
        })
        .finally(() => asking.delete(key));
      asking.set(key, asked);
    }
    void asked.then(() => {
      if (current) {
        setCame(key);
      }
    });
    return () => {
      current = false;
    };
  }, [addressId, key, kept, online]);

  const image = key === undefined ? undefined : pictures.get(key);
  return <span className="user-avatar">{image === undefined ? initialsOf(name) : <img src={image} alt="" draggable={false} />}</span>;
}
