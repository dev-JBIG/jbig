import { urlBase64ToUint8Array } from "./pwa";

describe("pwa utilities", () => {
    test("urlBase64ToUint8Array decodes base64url VAPID key", () => {
        // "hello" in base64url is "aGVsbG8" (no padding)
        const bytes = urlBase64ToUint8Array("aGVsbG8");
        expect(Array.from(bytes)).toEqual([104, 101, 108, 108, 111]);
    });

    test("urlBase64ToUint8Array handles - and _ characters", () => {
        // 0xfb, 0xff -> "+/8=" -> "-_8"
        const bytes = urlBase64ToUint8Array("-_8");
        expect(Array.from(bytes)).toEqual([0xfb, 0xff]);
    });
});
