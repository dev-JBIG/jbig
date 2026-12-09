import { CHUNK_RELOAD_KEY, isChunkLoadError, reloadOnceForChunkError } from "./chunkReload";

const reload = jest.fn();
const originalLocation = window.location;

beforeAll(() => {
    Object.defineProperty(window, "location", { configurable: true, value: { ...originalLocation, reload } });
});
afterAll(() => {
    Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
});
beforeEach(() => {
    reload.mockClear();
    sessionStorage.clear();
});

const chunkError = () => Object.assign(new Error("Loading chunk 123 failed. (missing: /static/js/123.abc.chunk.js)"), { name: "ChunkLoadError" });

test("chunk 를 못 받은 오류만 가려낸다", () => {
    expect(isChunkLoadError(chunkError())).toBe(true);
    expect(isChunkLoadError(new Error("Loading CSS chunk 7 failed."))).toBe(true);
    expect(isChunkLoadError(new TypeError("Cannot read properties of undefined"))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
});

test("새 배포로 chunk 를 못 받으면 한 번만 새로고침한다", () => {
    expect(reloadOnceForChunkError(chunkError())).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(CHUNK_RELOAD_KEY)).not.toBeNull();
    // 새로고침 직후 또 실패하면 되풀이하지 않고 오류 화면에 맡긴다
    expect(reloadOnceForChunkError(chunkError())).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
});

test("다른 오류로는 새로고침하지 않는다", () => {
    expect(reloadOnceForChunkError(new Error("render failed"))).toBe(false);
    expect(reload).not.toHaveBeenCalled();
});

test("로그인 정리(jbig- / jbig_ 키 삭제)에 새로고침 기록이 지워지지 않는다", () => {
    expect(/^jbig[_-]/.test(CHUNK_RELOAD_KEY)).toBe(false);
});
