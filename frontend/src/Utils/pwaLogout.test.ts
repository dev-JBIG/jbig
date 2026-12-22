import { clearWebPushOnLogout, disableWebPush } from "./pwa";
import { currentSessionId, unsubscribeWebPush } from "../API/req";

jest.mock("../API/req", () => ({
    currentSessionId: jest.fn(),
    fetchVapidPublicKey: jest.fn(),
    subscribeWebPush: jest.fn(),
    unsubscribeWebPush: jest.fn(),
}));

const unsubscribe = jest.fn();
let warn: jest.SpyInstance;

beforeEach(() => {
    jest.clearAllMocks();
    unsubscribe.mockResolvedValue(true);
    (currentSessionId as jest.Mock).mockReturnValue("a");
    (unsubscribeWebPush as jest.Mock).mockResolvedValue(undefined);
    const getSubscription = async () => ({ endpoint: "https://push.example/1", unsubscribe });
    Object.defineProperty(navigator, "serviceWorker", {
        configurable: true,
        value: { getRegistration: async () => ({ pushManager: { getSubscription } }) },
    });
    Object.assign(window, { PushManager: class {}, Notification: { permission: "granted" } });
    warn = jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
    warn.mockRestore();
    delete (navigator as any).serviceWorker;
    delete (window as any).PushManager;
    delete (window as any).Notification;
});

test("로그아웃하면 기기와 서버의 푸시 구독을 모두 지운다", async () => {
    await clearWebPushOnLogout();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(unsubscribeWebPush).toHaveBeenCalledWith("https://push.example/1");
});

test("기기 구독을 끊는 사이 다른 계정으로 바뀌면 서버 구독은 지우지 않는다", async () => {
    unsubscribe.mockImplementation(async () => {
        (currentSessionId as jest.Mock).mockReturnValue("b");
        return true;
    });
    await disableWebPush();
    expect(unsubscribeWebPush).not.toHaveBeenCalled();
});

test("서버가 응답하지 않아도 기기 구독은 끊고 로그아웃을 막지 않는다", async () => {
    (unsubscribeWebPush as jest.Mock).mockReturnValue(new Promise(() => {}));
    await clearWebPushOnLogout(20);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
});

test("기기 구독을 끊었으면 서버 요청이 실패해도 꺼진 것으로 본다", async () => {
    (unsubscribeWebPush as jest.Mock).mockRejectedValue(new Error("network"));
    await expect(disableWebPush()).resolves.toBe("unsubscribed");
});

test("기기와 서버 모두 실패하면 실패로 알리되 로그아웃은 계속된다", async () => {
    unsubscribe.mockRejectedValue(new Error("local"));
    (unsubscribeWebPush as jest.Mock).mockRejectedValue(new Error("network"));
    await expect(disableWebPush()).rejects.toThrow("network");
    await expect(clearWebPushOnLogout()).resolves.toBeUndefined();
});
