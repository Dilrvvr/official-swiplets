import { preferredLocalizations } from "@swipt/api/localization";

import locales from "../locales.json";

const table: Record<string, typeof locales.en> = locales;

export const strings =
  table[preferredLocalizations(Object.keys(locales))[0]] ?? locales.en;
