import { defineAction, defineExtension } from "@swipt/api/swiplet";

import { powerStates } from "./power";
import {
  addRecord,
  addSample,
  deleteRecord,
  isFull,
  isRecorded,
} from "./storage";

export default defineExtension({
  actions: {
    power: defineAction({
      title: "Watch the Power State",
      stream: (_, { signal }) => powerStates(signal),
    }),
    record: defineAction({
      title: "Record until Full or Unplugged",
      async *stream(_, { signal }): AsyncGenerator<number> {
        let record: number | undefined;
        try {
          for await (const state of powerStates(signal)) {
            if (state.adapter === undefined) return;
            if (record === undefined) {
              record = addRecord(state);
              yield record;
            } else {
              addSample(record, state);
            }
            if (isFull(state)) return;
          }
        } finally {
          if (record !== undefined && !isRecorded(record)) {
            deleteRecord(record);
          }
        }
      },
    }),
  },
});
