import { preferredLocalizations } from "@swipt/api/localization";

import locales from "../locales.json";

const table: Record<string, typeof locales.en> = locales;

export const [language] = preferredLocalizations(Object.keys(locales));

export const strings = table[language] ?? locales.en;
