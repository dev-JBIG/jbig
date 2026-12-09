import { ComponentType, lazy } from "react";

/** 마지막으로 새 배포 때문에 새로고침한 시각. 같은 실패로 새로고침을 되풀이하지 않게 한다 */
export const CHUNK_RELOAD_KEY = "jbig-chunk-reload-at";
const RELOAD_GUARD_MS = 10_000;

/** 나눠 받는 코드 파일(chunk)을 못 받았을 때 나는 오류인지 */
export const isChunkLoadError = (error: unknown): boolean => {
    const e = error as { name?: string; message?: string } | null;
    if (!e) return false;
    if (e.name === "ChunkLoadError") return true;
    return /Loading (CSS )?chunk [\w-]+ failed|Failed to fetch dynamically imported module|Importing a module script failed/i.test(
        e.message ?? ""
    );
};

/**
 * chunk 를 못 받았으면 페이지를 한 번 새로고침한다(true). 이미 방금 새로고침했으면 false.
 * 배포하면 예전 chunk 파일이 서버에서 사라지므로, 열어 둔 예전 화면이 다른 화면으로 넘어갈 때 이 오류가 난다.
 * 새로고침하면 새 index.html 과 새 chunk 를 받는다.
 */
export const reloadOnceForChunkError = (error: unknown): boolean => {
    if (!isChunkLoadError(error)) return false;
    let last = 0;
    try {
        last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || 0);
    } catch {
        // 저장소를 못 쓰면 새로고침을 막을 방법이 없으니 되풀이 위험을 피해 새로고침하지 않는다
        return false;
    }
    if (Date.now() - last < RELOAD_GUARD_MS) return false;
    try {
        sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
    } catch {
        return false;
    }
    window.location.reload();
    return true;
};

/** React.lazy 와 같고, 새 배포로 chunk 를 못 받으면 한 번 새로고침한다 */
export function lazyWithReload<T extends ComponentType<any>>(factory: () => Promise<{ default: T }>) {
    return lazy(() =>
        factory().catch((error: unknown) => {
            // 새로고침하는 동안은 오류 화면을 띄우지 않고 기다린다
            if (reloadOnceForChunkError(error)) return new Promise<{ default: T }>(() => {});
            throw error;
        })
    );
}
