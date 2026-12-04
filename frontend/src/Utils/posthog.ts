import { useEffect, useState } from "react";
import type { PostHog } from "posthog-js";

export const LOGIN_EMAIL_FLAG_KEY = "jbnu-email-input-ab";

export type LoginEmailVariant = "control" | "fixed_suffix";
export type LoginSurface = "page" | "modal";

const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";
const OVERRIDE_QUERY_PARAM = "exp_email";

let posthogClient: PostHog | null = null;
let initPromise: Promise<PostHog | null> | null = null;
let loginRecordingRefs = 0;
let recordingStarted = false;

/**
 * PostHog Feature Flag 반환값을 실험 변형 키로 정규화한다.
 * - 대시보드에서 다변량(control / fixed_suffix 또는 control / test)으로 만들든,
 *   불리언(50% rollout true / false)으로 만들든 모두 동작하도록 허용한다.
 */
export const normalizeLoginEmailVariant = (raw: unknown): LoginEmailVariant => {
    if (raw === true || raw === "fixed_suffix" || raw === "test") {
        return "fixed_suffix";
    }
    return "control";
};

/** QA·개발자 미리보기용 URL 쿼리(?exp_email=control | ?exp_email=fixed_suffix) */
export const getLoginEmailQueryOverride = (): LoginEmailVariant | null => {
    if (typeof window === "undefined") return null;
    try {
        const value = new URLSearchParams(window.location.search).get(OVERRIDE_QUERY_PARAM);
        if (value === "control" || value === "fixed_suffix") return value;
    } catch {
        // ignore invalid location
    }
    return null;
};

export const isPostHogConfigured = (): boolean =>
    Boolean(posthogClient || process.env.REACT_APP_POSTHOG_KEY?.trim());

/**
 * 앱 시작 시 1회 호출. REACT_APP_POSTHOG_KEY가 설정된 경우에만 posthog-js를 비동기 청크로 로드·초기화한다.
 * 메인 번들 크기를 늘리지 않으면서, 사용자가 로그인 화면을 열기 전에 Feature Flag를 미리 불러온다.
 */
export const initPostHog = (): Promise<PostHog | null> => {
    if (posthogClient) return Promise.resolve(posthogClient);
    if (initPromise) return initPromise;

    const apiKey = process.env.REACT_APP_POSTHOG_KEY?.trim();
    if (!apiKey) return Promise.resolve(null);

    const apiHost = process.env.REACT_APP_POSTHOG_HOST?.trim() || DEFAULT_POSTHOG_HOST;
    initPromise = import(/* webpackChunkName: "posthog" */ "posthog-js")
        .then(({ default: ph }) => {
            ph.init(apiKey, {
                api_host: apiHost,
                person_profiles: "identified_only",
                capture_pageview: false,
                autocapture: false,
                disable_session_recording: true,
                session_recording: {
                    maskAllInputs: true,
                },
            });
            posthogClient = ph;
            return ph;
        })
        .catch(() => {
            initPromise = null;
            return null;
        });

    return initPromise;
};

/** 로그인 실험용 이벤트 전송. URL 강제 미리보기 중에는 실험 데이터를 오염시키지 않도록 전송하지 않는다. */
export const captureLoginExperimentEvent = (
    eventName: string,
    properties: Record<string, unknown>
): void => {
    if (getLoginEmailQueryOverride() !== null) return;
    if (posthogClient) {
        posthogClient.capture(eventName, properties);
        return;
    }
    if (initPromise) {
        void initPromise.then((ph) => {
            if (ph && getLoginEmailQueryOverride() === null) {
                ph.capture(eventName, properties);
            }
        });
    }
};

/**
 * 로그인 화면/모달의 이메일 입력 A/B 테스트 변형을 반환한다.
 * - PostHog 대시보드에서 `jbnu-email-input-ab` 플래그를 50:50으로 설정하면 자동으로 분배·노출 기록된다.
 * - PostHog 미설정·로딩 실패 시에는 안전하게 기존 방식("control")으로 폴백한다.
 */
export const useLoginEmailExperiment = (
    locked: boolean = false
): {
    variant: LoginEmailVariant;
    isReady: boolean;
} => {
    const queryOverride = getLoginEmailQueryOverride();

    const [state, setState] = useState<{ variant: LoginEmailVariant; isReady: boolean }>(() => {
        if (queryOverride) {
            return { variant: queryOverride, isReady: true };
        }
        if (!isPostHogConfigured()) {
            return { variant: "control", isReady: true };
        }
        if (posthogClient) {
            const current = posthogClient.getFeatureFlag(LOGIN_EMAIL_FLAG_KEY);
            if (current !== undefined) {
                return { variant: normalizeLoginEmailVariant(current), isReady: true };
            }
        }
        return { variant: "control", isReady: false };
    });

    useEffect(() => {
        if (queryOverride || !isPostHogConfigured() || locked) return;

        let cancelled = false;
        let unsubscribe: (() => void) | undefined;

        const attach = (ph: PostHog | null) => {
            if (cancelled) return;
            if (!ph) {
                setState({ variant: "control", isReady: true });
                return;
            }
            const current = ph.getFeatureFlag(LOGIN_EMAIL_FLAG_KEY);
            if (current !== undefined) {
                setState({ variant: normalizeLoginEmailVariant(current), isReady: true });
                return;
            }
            unsubscribe = ph.onFeatureFlags(() => {
                if (cancelled) return;
                const flagValue = ph.getFeatureFlag(LOGIN_EMAIL_FLAG_KEY);
                setState({
                    variant: normalizeLoginEmailVariant(flagValue),
                    isReady: true,
                });
            });
        };

        if (posthogClient) {
            attach(posthogClient);
        } else {
            void initPostHog().then(attach);
        }

        return () => {
            cancelled = true;
            if (typeof unsubscribe === "function") unsubscribe();
        };
    }, [queryOverride, locked]);

    return state;
};

/**
 * 로그인 화면(페이지·모달)이 마운트된 동안에만 PostHog 세션 리플레이를 켠다.
 * 참조 카운팅으로 페이지와 모달이 겹쳐도 마지막 로그인 UI가 닫힐 때 정확히 중지한다.
 * (초기화 시 maskAllInputs: true가 적용되어 모든 입력 텍스트는 마스킹된다.)
 */
export const useLoginSessionRecording = (): void => {
    useEffect(() => {
        if (!isPostHogConfigured()) return;

        let cancelled = false;
        loginRecordingRefs += 1;

        const startIfActive = (ph: PostHog | null) => {
            if (cancelled || !ph || loginRecordingRefs <= 0 || recordingStarted) return;
            recordingStarted = true;
            ph.startSessionRecording();
        };

        if (posthogClient) {
            startIfActive(posthogClient);
        } else {
            void initPostHog().then(startIfActive);
        }

        return () => {
            cancelled = true;
            loginRecordingRefs = Math.max(0, loginRecordingRefs - 1);
            if (loginRecordingRefs === 0 && recordingStarted) {
                recordingStarted = false;
                posthogClient?.stopSessionRecording();
            }
        };
    }, []);
};

/** 테스트 전용 내부 상태 리셋 */
export const __resetPostHogStateForTest = (client: PostHog | null = null): void => {
    posthogClient = client;
    initPromise = null;
    loginRecordingRefs = 0;
    recordingStarted = false;
};
