import { platformOf } from "../../shared/platform";

/** The platform the main process runs on. */
export const PLATFORM = platformOf(process.platform);
