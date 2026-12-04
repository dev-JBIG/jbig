import React, { useRef, useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import posthog, { type PostHog } from "posthog-js";
import {
    __resetPostHogStateForTest,
    captureLoginExperimentEvent,
    initPostHog,
    LOGIN_EMAIL_FLAG_KEY,
    normalizeLoginEmailVariant,
    useLoginEmailExperiment,
    useLoginSessionRecording,
} from "./posthog";
import LoginEmailField from "../Components/Utils/LoginEmailField";
import { splitJbnuInput } from "../Components/Utils/JbnuEmailInput";

jest.mock("posthog-js", () => ({
    __esModule: true,
    default: {
        init: jest.fn(),
        capture: jest.fn(),
        getFeatureFlag: jest.fn(),
        onFeatureFlags: jest.fn(),
        startSessionRecording: jest.fn(),
        stopSessionRecording: jest.fn(),
    },
}));

const mockedPostHog = posthog as jest.Mocked<typeof posthog>;

describe("posthog 로그인 A/B 테스트 유틸", () => {
    const originalKey = process.env.REACT_APP_POSTHOG_KEY;
    const originalHost = process.env.REACT_APP_POSTHOG_HOST;

    beforeEach(() => {
        jest.clearAllMocks();
        __resetPostHogStateForTest(null);
        delete process.env.REACT_APP_POSTHOG_KEY;
        delete process.env.REACT_APP_POSTHOG_HOST;
        window.history.replaceState({}, "", "/signin");
    });

    afterAll(() => {
        if (originalKey === undefined) delete process.env.REACT_APP_POSTHOG_KEY;
        else process.env.REACT_APP_POSTHOG_KEY = originalKey;
        if (originalHost === undefined) delete process.env.REACT_APP_POSTHOG_HOST;
        else process.env.REACT_APP_POSTHOG_HOST = originalHost;
    });

    test("normalizeLoginEmailVariant는 다변량·불리언 플래그 값을 안전하게 변환한다", () => {
        expect(normalizeLoginEmailVariant("fixed_suffix")).toBe("fixed_suffix");
        expect(normalizeLoginEmailVariant("test")).toBe("fixed_suffix");
        expect(normalizeLoginEmailVariant(true)).toBe("fixed_suffix");
        expect(normalizeLoginEmailVariant("control")).toBe("control");
        expect(normalizeLoginEmailVariant(false)).toBe("control");
        expect(normalizeLoginEmailVariant(undefined)).toBe("control");
    });

    test("REACT_APP_POSTHOG_KEY가 없으면 초기화하지 않고, 있으면 마스킹·수동 녹화 옵션으로 비동기 초기화한다", async () => {
        expect(await initPostHog()).toBeNull();
        expect(mockedPostHog.init).not.toHaveBeenCalled();

        process.env.REACT_APP_POSTHOG_KEY = "phc_test_key";
        expect(await initPostHog()).toBe(mockedPostHog);
        expect(mockedPostHog.init).toHaveBeenCalledWith(
            "phc_test_key",
            expect.objectContaining({
                api_host: "https://us.i.posthog.com",
                disable_session_recording: true,
                autocapture: false,
                capture_pageview: false,
                session_recording: { maskAllInputs: true },
            })
        );
    });

    test("useLoginEmailExperiment는 비동기 onFeatureFlags 로드 시 변형을 반영한다", () => {
        __resetPostHogStateForTest(mockedPostHog as unknown as PostHog);
        let flagValue: string | undefined = undefined;
        let registeredCallback: (() => void) | null = null;
        const unsubscribe = jest.fn();

        mockedPostHog.getFeatureFlag.mockImplementation(() => flagValue);
        mockedPostHog.onFeatureFlags.mockImplementation((cb) => {
            registeredCallback = () => cb([LOGIN_EMAIL_FLAG_KEY], { [LOGIN_EMAIL_FLAG_KEY]: "fixed_suffix" });
            return unsubscribe;
        });

        const Probe: React.FC = () => {
            const { variant, isReady } = useLoginEmailExperiment();
            return <div data-testid="probe">{`${variant}:${isReady}`}</div>;
        };

        const { unmount } = render(<Probe />);
        expect(screen.getByTestId("probe")).toHaveTextContent("control:false");

        act(() => {
            flagValue = "fixed_suffix";
            registeredCallback?.();
        });
        expect(screen.getByTestId("probe")).toHaveTextContent("fixed_suffix:true");

        unmount();
        expect(unsubscribe).toHaveBeenCalledTimes(1);
    });

    test("URL 쿼리 ?exp_email=fixed_suffix는 강제 미리보기로 동작하고 실험 이벤트 전송을 막는다", () => {
        __resetPostHogStateForTest(mockedPostHog as unknown as PostHog);
        window.history.replaceState({}, "", "/signin?exp_email=fixed_suffix");

        const Probe: React.FC = () => {
            const { variant, isReady } = useLoginEmailExperiment();
            return <div data-testid="probe">{`${variant}:${isReady}`}</div>;
        };

        render(<Probe />);
        expect(screen.getByTestId("probe")).toHaveTextContent("fixed_suffix:true");

        captureLoginExperimentEvent("login_email_viewed", { variant: "fixed_suffix" });
        expect(mockedPostHog.capture).not.toHaveBeenCalled();
    });

    test("useLoginSessionRecording은 로그인 화면이 열려 있는 동안만 녹화를 켜고 참조 카운트로 중지한다", () => {
        __resetPostHogStateForTest(mockedPostHog as unknown as PostHog);

        const LoginScreen: React.FC = () => {
            useLoginSessionRecording();
            return <div>login</div>;
        };

        const first = render(<LoginScreen />);
        expect(mockedPostHog.startSessionRecording).toHaveBeenCalledTimes(1);

        const second = render(<LoginScreen />);
        expect(mockedPostHog.startSessionRecording).toHaveBeenCalledTimes(1);

        first.unmount();
        expect(mockedPostHog.stopSessionRecording).not.toHaveBeenCalled();

        second.unmount();
        expect(mockedPostHog.stopSessionRecording).toHaveBeenCalledTimes(1);
    });
});

describe("LoginEmailField 변형 렌더링", () => {
    const Harness: React.FC<{ variant: "control" | "fixed_suffix"; onBlocked?: () => void }> = ({
        variant,
        onBlocked,
    }) => {
        const ref = useRef<HTMLInputElement | null>(null);
        const [controlVal, setControlVal] = useState("@jbnu.ac.kr");
        const [fixedVal, setFixedVal] = useState("");
        return (
            <LoginEmailField
                variant={variant}
                id="userid"
                className="auth-input"
                hasError={false}
                controlProps={{
                    ref,
                    type: "text",
                    inputMode: "email",
                    autoComplete: "email",
                    value: controlVal,
                    onChange: (e) => setControlVal(e.target.value),
                    onFocus: () => {},
                    onClick: () => {},
                    onBlur: () => {},
                }}
                fixedSuffixProps={{
                    ref,
                    value: fixedVal,
                    invalid: false,
                    placeholder: "학교메일",
                    onChange: (e) => {
                        const { local, tail } = splitJbnuInput(e.target.value);
                        setFixedVal(local + tail);
                    },
                    onBlur: () => {},
                    onBlockedDomain: () => onBlocked?.(),
                }}
            />
        );
    };

    test("control 변형은 기존 일반 input(@jbnu.ac.kr 프리필)을 렌더링한다", () => {
        render(<Harness variant="control" />);
        const input = screen.getByRole("textbox");
        expect(input).toHaveValue("@jbnu.ac.kr");
        expect(document.querySelector(".jbnu-email-field")).toBeNull();
    });

    test("locked가 true로 바뀌면 onFeatureFlags 구독을 해제해 뒤늦은 플래그 노출을 기록하지 않는다", () => {
        __resetPostHogStateForTest(mockedPostHog as unknown as PostHog);
        let registeredCallback: (() => void) | null = null;
        const unsubscribe = jest.fn();

        mockedPostHog.getFeatureFlag.mockReturnValue(undefined);
        mockedPostHog.onFeatureFlags.mockImplementation((cb) => {
            registeredCallback = () => cb([LOGIN_EMAIL_FLAG_KEY], { [LOGIN_EMAIL_FLAG_KEY]: "fixed_suffix" });
            return unsubscribe;
        });

        const Probe: React.FC<{ locked: boolean }> = ({ locked }) => {
            const { variant, isReady } = useLoginEmailExperiment(locked);
            return <div data-testid="probe">{`${variant}:${isReady}`}</div>;
        };

        const { rerender } = render(<Probe locked={false} />);
        expect(mockedPostHog.getFeatureFlag).toHaveBeenCalledTimes(2); // 초기 state + effect

        rerender(<Probe locked={true} />);
        expect(unsubscribe).toHaveBeenCalledTimes(1);

        // 잠긴 뒤 콜백이 불리더라도 추가 getFeatureFlag 호출이나 변형 변경이 일어나지 않아야 한다
        const callsBefore = mockedPostHog.getFeatureFlag.mock.calls.length;
        act(() => {
            registeredCallback?.();
        });
        expect(mockedPostHog.getFeatureFlag).toHaveBeenCalledTimes(callsBefore);
        expect(screen.getByTestId("probe")).toHaveTextContent("control:false");
    });

    test("fixed_suffix 변형은 고정 접미사 JbnuEmailInput을 렌더링하고 타 도메인 차단 콜백을 호출한다", () => {
        const onBlocked = jest.fn();
        render(<Harness variant="fixed_suffix" onBlocked={onBlocked} />);
        const input = screen.getByRole("textbox");
        expect(document.querySelector(".jbnu-email-field")).not.toBeNull();
        expect(screen.getByText("@jbnu.ac.kr")).toBeInTheDocument();

        fireEvent.change(input, { target: { value: "alice@gmail.com" } });
        expect(input).toHaveValue("alice@");
        expect(onBlocked).toHaveBeenCalledTimes(1);
    });

    test("포커스된 상태에서 control에서 fixed_suffix로 변형이 교체되어도 새 input이 포커스를 유지한다", () => {
        const { rerender } = render(<Harness variant="control" />);
        const initialInput = screen.getByRole("textbox");
        initialInput.focus();
        fireEvent.focus(initialInput);
        expect(document.activeElement).toBe(initialInput);

        rerender(<Harness variant="fixed_suffix" />);
        const swappedInput = screen.getByRole("textbox");
        expect(swappedInput).not.toBe(initialInput);
        expect(document.activeElement).toBe(swappedInput);
    });
});
