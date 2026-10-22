import {afterEach, describe, expect, it, vi} from "vitest";
import {openBroadcastChannel} from "./broadcastChannel";

/* A CSATORNA-NYITÓ. A „másik lapot" egy második, azonos nevű csatorna játssza (Node-ban az
   azonos nevű csatornák egy folyamaton belül is üzennek egymásnak). */
describe("openBroadcastChannel", () => {
    afterEach(() => { vi.unstubAllGlobals(); });

    it("a megadott nevű csatornát nyitja: az azonos nevű másik lap megkapja az üzenetét", async () => {
        const opened = openBroadcastChannel("broadcast-channel-test");
        const peer = new BroadcastChannel("broadcast-channel-test");
        try {
            const received = new Promise((resolve) => { peer.onmessage = (event) => resolve(event.data); });

            opened?.postMessage("szia");

            expect(await received).toBe("szia");
        } finally {
            opened?.close();
            peer.close();
        }
    });

    it("BroadcastChannel nélkül (régi böngésző) `null`-t ad, nem hibázik", () => {
        vi.stubGlobal("BroadcastChannel", undefined);

        expect(openBroadcastChannel("broadcast-channel-test")).toBeNull();
    });

    it("ha a csatornának van `unref`-je (Node), meghívja — különben a teszt-folyamat nem engedné el", () => {
        const unref = vi.fn();
        vi.stubGlobal("BroadcastChannel", class { unref = unref; });

        openBroadcastChannel("broadcast-channel-test");

        expect(unref).toHaveBeenCalledTimes(1);
    });
});
