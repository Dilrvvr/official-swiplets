import { defineAction, defineExtension } from "@swipt/api/swiplet";

import { readParts } from "./parts";

export default defineExtension({
  actions: {
    parts: defineAction({
      title: "Identify the Suppliers of the Parts",
      run: (_, { signal }) => readParts(signal),
    }),
  },
});
