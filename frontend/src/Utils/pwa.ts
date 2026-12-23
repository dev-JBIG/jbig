import {
    currentSessionId,
    fetchVapidPublicKey,
    subscribeWebPush,
    unsubscribeWebPush,
    WebPushSubscriptionPayload,
} from "../API/req";

export type WebPushStatus =
    | "unsupported"
    | "ios-install-required"
    | "denied"
    | "subscribed"
    | "unsubscribed";

export function urlBase64ToUint8Array(base64String: string): Uint8Array {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
    const rawData = window.atob(base64);
    const buffer = new ArrayBuffer(rawData.length);
    const outputArray = new Uint8Array(buffer);
    for (let i = 0; i < rawData.length; ++i) {
        outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
}

export function isIosDevice(): boolean {
    if (typeof navigator === "undefined") return false;
    const ua = navigator.userAgent || "";
    const isClassicIos = /iPad|iPhone|iPod/.test(ua);
    const isIpadOs = navigator.platform === "MacIntel" && (navigator.maxTouchPoints || 0) > 1;
    return isClassicIos || isIpadOs;
}

export function isStandalonePwa(): boolean {
    if (typeof window === "undefined") return false;
    const matchStandalone =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(display-mode: standalone)").matches;
    const navStandalone = Boolean((window.navigator as { standalone?: boolean }).standalone);
    return matchStandalone || navStandalone;
}

export function isPushApiAvailable(): boolean {
    return (
        typeof window !== "undefined" &&
        "serviceWorker" in navigator &&
        "PushManager" in window &&
        "Notification" in window
    );
}

export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
        return null;
    }
    try {
        return await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    } catch (err) {
        console.warn("[PWA] Service worker registration failed:", err);
        return null;
    }
}

async function getReadyRegistration(): Promise<ServiceWorkerRegistration | null> {
    if (!("serviceWorker" in navigator)) return null;
    const existing = await navigator.serviceWorker.getRegistration("/");
    if (existing) {
        return existing;
    }
    const registered = await registerServiceWorker();
    if (!registered) return null;
    return navigator.serviceWorker.ready;
}

function serializeSubscription(sub: PushSubscription): WebPushSubscriptionPayload | null {
    const json = sub.toJSON();
    const endpoint = json.endpoint || sub.endpoint;
    const p256dh = json.keys?.p256dh;
    const auth = json.keys?.auth;
    if (!endpoint || !p256dh || !auth) return null;
    return {
        endpoint,
        keys: { p256dh, auth },
    };
}

export async function getWebPushStatus(): Promise<WebPushStatus> {
    if (isIosDevice() && !isStandalonePwa()) {
        return "ios-install-required";
    }
    if (!isPushApiAvailable()) {
        return "unsupported";
    }
    if (Notification.permission === "denied") {
        return "denied";
    }
    try {
        const reg = await navigator.serviceWorker.getRegistration("/");
        const sub = await reg?.pushManager?.getSubscription();
        return sub ? "subscribed" : "unsubscribed";
    } catch {
        return "unsubscribed";
    }
}

export async function syncExistingPushSubscription(): Promise<void> {
    if (!isPushApiAvailable() || Notification.permission !== "granted") {
        return;
    }
    try {
        const reg = await navigator.serviceWorker.getRegistration("/");
        const sub = await reg?.pushManager?.getSubscription();
        if (!sub) return;
        const payload = serializeSubscription(sub);
        if (payload) {
            await subscribeWebPush(payload);
        }
    } catch (err) {
        console.warn("[PWA] Failed to sync existing push subscription:", err);
    }
}

export async function enableWebPush(): Promise<WebPushStatus> {
    if (isIosDevice() && !isStandalonePwa()) {
        return "ios-install-required";
    }
    if (!isPushApiAvailable()) {
        return "unsupported";
    }

    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
        return permission === "denied" ? "denied" : "unsubscribed";
    }

    const reg = await getReadyRegistration();
    if (!reg || !reg.pushManager) {
        return "unsupported";
    }

    const publicKey = await fetchVapidPublicKey();
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
        sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
        });
    }

    const payload = serializeSubscription(sub);
    if (!payload) {
        throw new Error("Push subscription keys are missing.");
    }
    await subscribeWebPush(payload);
    return "subscribed";
}

/**
 * 로그아웃하면 이 기기의 푸시 구독을 지운다. 남겨 두면 로그아웃한 뒤에도 댓글 내용이 담긴 알림이 이 기기에 계속 온다.
 * 로그인 토큰이 살아 있을 때(signout 전에) 불러야 한다. 실패하거나 느려도 로그아웃은 막지 않는다.
 */
export async function clearWebPushOnLogout(timeoutMs = 3000): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs); });
    try {
        await Promise.race([disableWebPush().then(() => undefined), timeout]);
    } catch (err) {
        console.warn("[PWA] Failed to clear push subscription on logout:", err);
    } finally {
        clearTimeout(timer);
    }
}

export async function disableWebPush(): Promise<WebPushStatus> {
    if (!isPushApiAvailable()) {
        return "unsupported";
    }
    const reg = await navigator.serviceWorker.getRegistration("/");
    const sub = await reg?.pushManager?.getSubscription();
    if (sub) {
        const endpoint = sub.endpoint;
        const sessionId = currentSessionId();
        // 기기 구독을 먼저 끊는다. 그러면 서버 요청이 늦거나 실패해도 알림이 더 오지 않고, 남은 서버 기록은 다음 발송 때 410 으로 정리된다
        const removedLocally = await sub.unsubscribe().catch(() => false);
        // 그 사이 계정이 바뀌었으면 서버 기록을 지우지 않는다. 새 계정의 구독을 지울 수 있다
        if (currentSessionId() !== sessionId) return "unsubscribed";
        try {
            await unsubscribeWebPush(endpoint);
        } catch (err) {
            if (!removedLocally) throw err;
        }
    }
    return "unsubscribed";
}
