import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
    fetchNotifications,
    fetchUnreadNotificationCount,
    markNotificationRead,
    NotificationItem,
} from "../../API/req";
import { useUser } from "../Utils/UserContext";
import { useAlert } from "../Utils/AlertContext";
import scheduleIdleTask from "../Utils/scheduleIdleTask";
import {
    disableWebPush,
    enableWebPush,
    getWebPushStatus,
    syncExistingPushSubscription,
    WebPushStatus,
} from "../../Utils/pwa";

/**
 * 헤더 알림: 안 읽은 개수(첫 화면이 한가할 때 한 번, 그 뒤 30초마다), 드롭다운 열기와 목록 조회,
 * 알림 눌러 글로 이동하며 읽음 처리, 모두 읽음, 모바일/웹 푸시 알림 구독 토글.
 */
export const useNotifications = (isLogin: boolean) => {
    const [notificationOpen, setNotificationOpen] = useState(false);
    const [notifications, setNotifications] = useState<NotificationItem[]>([]);
    const [unreadCount, setUnreadCount] = useState(0);
    const [pushStatus, setPushStatus] = useState<WebPushStatus>("unsupported");
    const [pushBusy, setPushBusy] = useState(false);
    const { accessToken } = useUser();
    const { showAlert } = useAlert();
    const navigate = useNavigate();

    // 로그인 시 푸시 상태 확인 및 기존 구독 동기화
    useEffect(() => {
        if (!accessToken || !isLogin) {
            setPushStatus("unsupported");
            return;
        }
        let cancelled = false;
        const initPush = async () => {
            const status = await getWebPushStatus();
            if (cancelled) return;
            setPushStatus(status);
            if (status === "subscribed") {
                await syncExistingPushSubscription();
            }
        };
        const cancelSync = scheduleIdleTask(() => {
            void initPush();
        }, { timeout: 3000, fallbackDelayMs: 2000 });
        return () => {
            cancelled = true;
            cancelSync();
        };
    }, [accessToken, isLogin]);

    // 알림 개수 주기적으로 조회 (30초마다)
    useEffect(() => {
        if (!accessToken || !isLogin) {
            setUnreadCount(0);
            return;
        }

        let cancelled = false;

        const loadUnreadCount = async () => {
            try {
                const count = await fetchUnreadNotificationCount();
                if (cancelled) return;
                setUnreadCount(count);
            } catch (err) {
                console.error('[Notification] Failed to fetch unread count:', err);
            }
        };

        const cancelFirstLoad = scheduleIdleTask(loadUnreadCount, { timeout: 2500, fallbackDelayMs: 1500 });

        // 30초마다 알림 개수 갱신
        const interval = setInterval(loadUnreadCount, 30000);

        return () => {
            cancelled = true;
            cancelFirstLoad();
            clearInterval(interval);
        };
    }, [accessToken, isLogin]);

    // 알림 드롭다운 열 때 알림 목록 조회
    const handleOpenNotifications = async () => {
        if (!accessToken) {
            showAlert({ message: "로그인이 필요합니다.", type: 'warning' });
            navigate("/signin");
            return;
        }
        
        const wasOpen = notificationOpen;
        setNotificationOpen(prev => !prev);
        
        if (!wasOpen) {
            try {
                const data = await fetchNotifications();
                setNotifications(data);
                
                // 빈 배열이지만 unreadCount가 있다면 재조회 시도
                if (data.length === 0 && unreadCount > 0) {
                    console.warn('[Notification] Empty notifications but unreadCount > 0, rechecking...');
                    // 알림 개수 다시 확인
                    const newCount = await fetchUnreadNotificationCount();
                    setUnreadCount(newCount);
                }
            } catch (err) {
                console.error('[Notification] Failed to fetch notifications:', err);
                // 토큰 갱신 실패로 로그아웃된 경우는 이미 interceptor에서 처리됨
                setNotificationOpen(false);
            }
        }
    };

    // 알림 클릭 시 해당 게시글로 이동
    const handleNotificationClick = async (notification: NotificationItem) => {
        if (!accessToken) return;
        
        setNotificationOpen(false);
        
        // 게시글이나 게시판이 삭제된 경우 처리
        if (!notification.board_id || !notification.post_id) {
            showAlert({ 
                message: "삭제된 게시글입니다.", 
                type: 'warning' 
            });
            
            // 읽음 처리만 진행
            try {
                await markNotificationRead(notification.id);
                if (!notification.is_read) setUnreadCount(prev => Math.max(0, prev - 1));
                setNotifications(prev =>
                    prev.map(n => n.id === notification.id ? { ...n, is_read: true } : n)
                );
            } catch (err) {
                console.error('[Notification] Failed to mark as read:', err);
            }
            return;
        }
        
        // 페이지 이동
        navigate(`/board/${notification.board_id}/${notification.post_id}`);
        
        // 읽음 처리는 백그라운드에서
        try {
            await markNotificationRead(notification.id);
            if (!notification.is_read) setUnreadCount(prev => Math.max(0, prev - 1));
            setNotifications(prev =>
                prev.map(n => n.id === notification.id ? { ...n, is_read: true } : n)
            );
        } catch (err) {
            console.error('[Notification] Failed to mark as read:', err);
        }
    };

    // 전체 읽음 처리
    const handleMarkAllRead = async () => {
        if (!accessToken) return;
        try {
            await markNotificationRead();
            setUnreadCount(0);
            setNotifications(prev => prev.map(n => ({ ...n, is_read: true })));
        } catch (err) {
            console.error('[Notification] Failed to mark all as read:', err);
        }
    };

    // 모바일·웹 푸시 알림 토글
    const handleTogglePush = async () => {
        if (!accessToken || pushBusy) return;
        if (pushStatus === "ios-install-required") {
            showAlert({
                message: "Safari 공유 버튼 → '홈 화면에 추가' 후 앱에서 알림을 켤 수 있어요.",
                type: "info",
            });
            return;
        }
        if (pushStatus === "denied") {
            showAlert({
                message: "브라우저 설정에서 JBIG 알림 권한을 허용해 주세요.",
                type: "warning",
            });
            return;
        }
        setPushBusy(true);
        try {
            if (pushStatus === "subscribed") {
                const next = await disableWebPush();
                setPushStatus(next);
                showAlert({ message: "푸시 알림을 껐습니다.", type: "info" });
            } else {
                const next = await enableWebPush();
                setPushStatus(next);
                if (next === "subscribed") {
                    showAlert({ message: "푸시 알림이 켜졌습니다.", type: "success" });
                } else if (next === "denied") {
                    showAlert({
                        message: "알림 권한이 차단되었습니다. 브라우저 설정에서 허용해 주세요.",
                        type: "warning",
                    });
                }
            }
        } catch (err) {
            console.error('[Notification] Push toggle failed:', err);
            showAlert({ message: "푸시 알림 설정에 실패했습니다.", type: "error" });
        } finally {
            setPushBusy(false);
        }
    };

    return {
        notificationOpen,
        setNotificationOpen,
        notifications,
        unreadCount,
        pushStatus,
        pushBusy,
        handleOpenNotifications,
        handleNotificationClick,
        handleMarkAllRead,
        handleTogglePush,
    };
};
