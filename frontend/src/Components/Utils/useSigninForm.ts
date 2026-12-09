import React, { useEffect, useRef, useState } from "react";
import { signin } from "../../API/req";
import { useUser } from "./UserContext";
import { JBNU_EMAIL_DOMAIN, useJbnuEmail } from "./useJbnuEmail";
import { splitJbnuInput, toJbnuLocalPart } from "./JbnuEmailInput";
import { getEmailError, getPasswordError } from "./authValidation";
import {
    captureLoginExperimentEvent,
    LoginEmailVariant,
    LoginSurface,
    useLoginEmailExperiment,
    useLoginSessionRecording,
} from "../../Utils/posthog";
import type { ControlEmailFieldProps, FixedSuffixEmailFieldProps } from "./LoginEmailField";

type FieldErrors = { email?: string; password?: string };

interface UseSigninFormOptions {
    /** 로그인 화면 종류 (A/B 실험 이벤트 구분용) */
    surface: LoginSurface;
    /** 로그인 성공(세션 저장 뒤) */
    onSuccess: () => void;
    /** 메일 인증이 아직인 계정. 주지 않으면 서버 문구를 오류로 보여준다 */
    onNotVerified?: (email: string) => void;
}

/**
 * 로그인 화면과 로그인 모달이 같이 쓰는 로그인 폼 상태와 제출.
 * - 입력칸 검사(전북대 메일, 비밀번호 규칙), 중복 제출 막기, 세션 저장, 오류 문구를 한 곳에서 처리한다.
 * - PostHog Feature Flag(`jbnu-email-input-ab`)에 따라 이메일 입력 UI를 A/B 분기하고,
 *   로그인 UI가 열려 있는 동안에만 세션 리플레이(입력값 마스킹)와 핵심 UX 이벤트를 수집한다.
 */
export const useSigninForm = ({ surface, onSuccess, onNotVerified }: UseSigninFormOptions) => {
    // 사용자가 이메일을 입력하기 시작한 뒤에는 비동기 플래그 응답으로 UI가 갑자기 바뀌거나
    // 실제 표시된 변형과 다른 노출이 기록되지 않도록 변형을 고정한다.
    const [lockedVariant, setLockedVariant] = useState<LoginEmailVariant | null>(null);
    const { variant: experimentVariant, isReady: isExperimentReady } = useLoginEmailExperiment(
        lockedVariant !== null
    );
    useLoginSessionRecording();

    const emailVariant: LoginEmailVariant = lockedVariant ?? experimentVariant;

    // A안("control"): 기존 @jbnu.ac.kr 프리필 일반 input
    const {
        email: controlEmail,
        inputRef: emailInputRef,
        onChange: onControlEmailChange,
        onFocus: onControlEmailFocus,
        onClick: onControlEmailClick,
    } = useJbnuEmail();

    // B안("fixed_suffix"): 고정 접미사 JbnuEmailInput
    const [fixedValue, setFixedValue] = useState("");
    const fixedLocal = toJbnuLocalPart(fixedValue);
    const fixedEmail = fixedLocal ? `${fixedLocal}${JBNU_EMAIL_DOMAIN}` : "";

    const email = emailVariant === "fixed_suffix" ? fixedEmail : controlEmail;

    const [password, setPassword] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
    const [loading, setLoading] = useState(false);
    const { setAuth } = useUser();

    const firstInputAtRef = useRef<number | null>(null);
    const viewedSentRef = useRef(false);

    const trackExperiment = (eventName: string, properties: Record<string, unknown>) => {
        if (!isExperimentReady) return;
        captureLoginExperimentEvent(eventName, properties);
    };

    useEffect(() => {
        if (!isExperimentReady || viewedSentRef.current) return;
        viewedSentRef.current = true;
        captureLoginExperimentEvent("login_email_viewed", {
            variant: emailVariant,
            surface,
        });
    }, [isExperimentReady, emailVariant, surface]);

    const markEmailInteracted = () => {
        if (lockedVariant === null) {
            setLockedVariant(emailVariant);
        }
        if (firstInputAtRef.current === null) {
            firstInputAtRef.current = Date.now();
        }
    };

    const clearField = (field: keyof FieldErrors) => {
        if (fieldErrors[field]) setFieldErrors((prev) => ({ ...prev, [field]: undefined }));
    };

    const handleEmailBlur = () => {
        const emailErr = getEmailError(email);
        setFieldErrors((prev) => ({ ...prev, email: emailErr }));
        if (emailErr) {
            trackExperiment("login_email_validation_error", {
                variant: emailVariant,
                surface,
                trigger: "blur",
                reason: !email.trim() ? "empty" : "invalid_domain",
            });
        }
    };

    /** A안(기존 input) props */
    const controlEmailFieldProps: ControlEmailFieldProps = {
        ref: emailInputRef,
        type: "text",
        inputMode: "email",
        autoComplete: "email",
        value: controlEmail,
        "aria-invalid": !!fieldErrors.email || undefined,
        onChange: (e) => {
            markEmailInteracted();
            onControlEmailChange(e);
            clearField("email");
        },
        onFocus: onControlEmailFocus,
        onClick: onControlEmailClick,
        onBlur: handleEmailBlur,
    };

    /** B안(고정 접미사 JbnuEmailInput) props */
    const fixedSuffixEmailFieldProps: FixedSuffixEmailFieldProps = {
        ref: emailInputRef,
        value: fixedValue,
        invalid: !!fieldErrors.email,
        placeholder: "학교메일",
        onChange: (e) => {
            markEmailInteracted();
            const { local, tail } = splitJbnuInput(e.target.value);
            setFixedValue(local + tail);
            clearField("email");
        },
        onBlur: handleEmailBlur,
        onBlockedDomain: () => {
            trackExperiment("login_email_blocked_domain", {
                variant: "fixed_suffix",
                surface,
            });
        },
    };

    /** PasswordInput 에 그대로 펼쳐 넣는 값, 이벤트 */
    const passwordFieldProps = {
        value: password,
        onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
            setPassword(e.target.value);
            clearField("password");
        },
        onBlur: () => setFieldErrors((prev) => ({ ...prev, password: getPasswordError(password) })),
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (loading) return;
        setError(null);

        const emailErr = getEmailError(email);
        const pwdErr = getPasswordError(password);
        if (emailErr || pwdErr) {
            setFieldErrors({ email: emailErr, password: pwdErr });
            if (emailErr) {
                trackExperiment("login_email_validation_error", {
                    variant: emailVariant,
                    surface,
                    trigger: "submit",
                    reason: !email.trim() ? "empty" : "invalid_domain",
                });
            }
            return;
        }

        const elapsedMs = firstInputAtRef.current !== null ? Date.now() - firstInputAtRef.current : null;
        const timingProps = elapsedMs !== null ? { elapsed_ms: elapsedMs } : {};
        trackExperiment("login_submit_attempt", {
            variant: emailVariant,
            surface,
            ...timingProps,
        });

        setLoading(true);
        try {
            const result = await signin(email, password);
            // 기수(semester)는 비어 있을 수 있다(운영진이 만든 계정 등). 토큰과 이름만 있으면 로그인 성공이다
            if (result.access && result.username) {
                trackExperiment("login_submit_result", {
                    variant: emailVariant,
                    surface,
                    outcome: "success",
                    ...timingProps,
                });
                setAuth(
                    {
                        username: result.username,
                        semester: result.semester,
                        email,
                        is_staff: !!result.is_staff,
                    },
                    result.access,
                    result.refresh
                );
                onSuccess();
            } else if (onNotVerified && result.status === 401 && result.errorCode === "ACCOUNT_NOT_VERIFIED") {
                trackExperiment("login_submit_result", {
                    variant: emailVariant,
                    surface,
                    outcome: "not_verified",
                    ...timingProps,
                });
                setPassword("");
                setFieldErrors({});
                onNotVerified(email.trim());
            } else {
                trackExperiment("login_submit_result", {
                    variant: emailVariant,
                    surface,
                    outcome: "failed",
                    ...timingProps,
                });
                setError(result.message || "로그인에 실패했습니다.");
            }
        } catch {
            trackExperiment("login_submit_result", {
                variant: emailVariant,
                surface,
                outcome: "error",
                ...timingProps,
            });
            setError("로그인 요청 중 오류가 발생했습니다.");
        } finally {
            setLoading(false);
        }
    };

    return {
        emailVariant,
        emailInputRef,
        controlEmailFieldProps,
        fixedSuffixEmailFieldProps,
        passwordFieldProps,
        fieldErrors,
        error,
        loading,
        handleSubmit,
    };
};
