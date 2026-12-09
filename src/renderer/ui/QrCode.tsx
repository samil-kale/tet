import qrcode from "qrcode-generator";
import { useMemo } from "react";

/** The cells of a code's own picture; scaled up by `.qr-code`, crisp. */
const CELL_PIXELS = 4;
/** The quiet zone a scanner needs around the code, in cells. */
const QUIET_CELLS = 2;

/**
 * A QR code for a phone to scan: black on white whatever the theme, as scanners read it best, drawn
 * by qrcode-generator as a picture of those two colours (THEMES.md).
 */
export function QrCode({ value, label }: { value: string; label: string }) {
  const source = useMemo(() => {
    const code = qrcode(0, "L");
    code.addData(value);
    code.make();
    return code.createDataURL(CELL_PIXELS, CELL_PIXELS * QUIET_CELLS);
  }, [value]);
  return <img className="qr-code" src={source} alt={label} draggable={false} />;
}
