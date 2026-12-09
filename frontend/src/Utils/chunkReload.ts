/**
 * 마지막으로 새 배포 때문에 새로고침한 시각. 같은 실패로 새로고침을 되풀이하지 않게 한다.
 * 로그인 정리(clearSessionCaches)가 지우는 `jbig-`, `jbig_` 키와 겹치지 않게 다른 이름을 쓴다.
 * 이 값은 로그인 세션이 아니라 탭의 복구 시도에 딸린 값이다.
 */
export const CHUNK_RELOAD_KEY = "chunk-reload-at";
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
 * 화면에 그려진 부품의 실패만 받는 AppErrorBoundary 에서만 부른다(이미 떠난 화면의 실패로 새로고침하지 않게).
 */
export const reloadOnceForChunkError = (error: unknown): boolean => {
    if (!isChunkLoadError(error)) return false;
    try {
        const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || 0);
        if (Date.now() - last < RELOAD_GUARD_MS) return false;
        sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
    } catch {
        // 저장소를 못 쓰면 되풀이를 막을 수 없으니 새로고침하지 않고 오류 화면에 맡긴다
        return false;
    }
    window.location.reload();
    return true;
};
