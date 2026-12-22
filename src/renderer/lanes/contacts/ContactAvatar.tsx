import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Contact, PictureSize } from "../../../shared/types/contacts";
import { initialsOf } from "../../editor/contact/contact-words";
import { useLatest } from "../../ui/use-latest";

/** How long the pointer rests on an avatar before its large picture shows. */
const LARGE_PICTURE_DELAY_MS = 1500;

/** How far the large picture stands off the avatar. */
const LARGE_PICTURE_OFFSET = 8;

/** Each picture that came, by its size and its address's key: a row shown again draws it at once. One not
 *  kept yet is left out: its key names every later picture not kept yet too. */
const pictures = new Map<string, string>();

/** Each picture being asked for, however many rows show its address. */
const asking = new Map<string, Promise<string | null>>();

/** What names an address's picture: its id, and when its small one was kept, "new" where none is yet. */
function pictureKey(addressId: number, kept: number | "none" | undefined): string {
  return `${addressId}:${kept ?? "new"}`;
}

/** Asks main for the address's picture of `size`, once however many ask: what does not come is asked
 *  for again on the next call, main answering at once for one it gave up on. */
function askPicture(addressId: number, cacheKey: string, size: PictureSize): Promise<string | null> {
  let asked = asking.get(cacheKey);
  if (!asked) {
    asked = window.tet.contacts
      .picture(addressId, size)
      .then((image) => {
        if (image !== null && !cacheKey.endsWith(pictureKey(addressId, undefined))) {
          pictures.set(cacheKey, image);
        }
        return image;
      })
      .finally(() => asking.delete(cacheKey));
    asking.set(cacheKey, asked);
  }
  return asked;
}

/** The picture of `size` of the address `key` names, as it came; asked for while `ask` holds and it has
 *  not come, the view drawn again once it does. */
function usePicture(addressId: number | undefined, key: string | undefined, size: PictureSize, ask: boolean): string | undefined {
  const cacheKey = key === undefined ? undefined : `${size} ${key}`;
  const [came, setCame] = useState<{ cacheKey: string; image: string }>();
  useEffect(() => {
    if (addressId === undefined || cacheKey === undefined || !ask || pictures.has(cacheKey)) {
      return;
    }
    let current = true;
    void askPicture(addressId, cacheKey, size).then((image) => {
      if (current && image !== null) {
        setCame({ cacheKey, image });
      }
    });
    return () => {
      current = false;
    };
  }, [addressId, cacheKey, size, ask]);
  if (cacheKey === undefined) {
    return undefined;
  }
  return pictures.get(cacheKey) ?? (came?.cacheKey === cacheKey ? came.image : undefined);
}

/** An avatar the pointer rests on: its address, the small picture it shows, and where it stands. */
export interface PictureHover {
  addressId: number;
  key: string;
  small: string;
  anchor: DOMRect;
}

/**
 * A contact's avatar: the profile picture of its first WhatsApp address that has one to show, else
 * the first letters of its name. A picture is asked for only while its row is shown, and one not kept
 * yet only while WhatsApp is connected (`online`); what does not come is asked for again next time
 * the row is shown. The pointer resting on a picture (`LARGE_PICTURE_DELAY_MS`) is told (`onHover`),
 * for `LargePicture`; leaving it or pressing a button ends it. Its row's tooltip gives way to it.
 */
export function ContactAvatar({
  contact,
  name,
  online,
  onHover,
}: {
  contact: Contact;
  name: string;
  online: boolean;
  onHover: (hover: PictureHover | undefined) => void;
}) {
  const address = contact.addresses.find((entry) => entry.channel === "whatsapp" && entry.picture !== "none");
  const addressId = address?.id;
  const kept = address?.channel === "whatsapp" ? address.picture : undefined;
  const key = addressId === undefined ? undefined : pictureKey(addressId, kept);
  // One not kept yet is asked of WhatsApp, which answers only while connected.
  const image = usePicture(addressId, key, "small", kept !== undefined || online);
  const resting = useRef<ReturnType<typeof setTimeout>>(undefined);
  const told = useRef(false);

  const leave = (): void => {
    clearTimeout(resting.current);
    if (told.current) {
      told.current = false;
      onHover(undefined);
    }
  };
  // A row scrolled out of the window, or its contact gone, takes its large picture along.
  const latestLeave = useLatest(leave);
  useEffect(() => () => latestLeave.current(), [latestLeave]);

  if (addressId === undefined || key === undefined || image === undefined) {
    return <span className="user-avatar">{initialsOf(name)}</span>;
  }
  return (
    <span
      className="user-avatar"
      title=""
      onPointerEnter={(event) => {
        const avatar = event.currentTarget;
        clearTimeout(resting.current);
        resting.current = setTimeout(() => {
          told.current = true;
          onHover({ addressId, key, small: image, anchor: avatar.getBoundingClientRect() });
        }, LARGE_PICTURE_DELAY_MS);
      }}
      onPointerLeave={leave}
      onPointerDown={leave}
    >
      <img src={image} alt="" draggable={false} />
    </span>
  );
}

/**
 * The large picture of the avatar the pointer rests on (`ContactAvatar`), right of it, on its other
 * side where the window has no room: the small one stands in until the large one came, and stays
 * where it does not (WhatsApp not connected to ask). Placed on the node before it paints, as
 * `ContextMenu` places itself.
 */
export function LargePicture({ hover }: { hover: PictureHover }) {
  const { addressId, key, small, anchor } = hover;
  const large = usePicture(addressId, key, "large", true);
  const popup = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = popup.current;
    if (!element) {
      return;
    }
    const { width, height } = element.getBoundingClientRect();
    const right = anchor.right + LARGE_PICTURE_OFFSET;
    const left = right + width > window.innerWidth ? anchor.left - LARGE_PICTURE_OFFSET - width : right;
    const top = Math.min(anchor.top + anchor.height / 2 - height / 2, window.innerHeight - height);
    element.style.left = `${Math.max(0, left)}px`;
    element.style.top = `${Math.max(0, top)}px`;
  });

  return (
    <div ref={popup} className="contact-picture-popup">
      <img src={large ?? small} alt="" draggable={false} />
    </div>
  );
}
