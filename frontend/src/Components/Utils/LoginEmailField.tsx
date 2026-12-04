import React from "react";
import JbnuEmailInput from "./JbnuEmailInput";
import type { LoginEmailVariant } from "../../Utils/posthog";

export interface ControlEmailFieldProps {
    ref: React.RefObject<HTMLInputElement | null>;
    type: "text";
    inputMode: "email";
    autoComplete: string;
    value: string;
    "aria-invalid"?: boolean;
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
    onFocus: (e: React.FocusEvent<HTMLInputElement>) => void;
    onClick: (e: React.MouseEvent<HTMLInputElement>) => void;
    onBlur: () => void;
}

export interface FixedSuffixEmailFieldProps {
    ref: React.RefObject<HTMLInputElement | null>;
    value: string;
    invalid: boolean;
    placeholder: string;
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
    onBlur: () => void;
    onBlockedDomain: () => void;
}

interface LoginEmailFieldProps {
    variant: LoginEmailVariant;
    id: string;
    className: string;
    hasError: boolean;
    describedBy?: string;
    controlProps: ControlEmailFieldProps;
    fixedSuffixProps: FixedSuffixEmailFieldProps;
}

/**
 * 로그인 화면·모달 공용 이메일 입력 필드.
 * PostHog A/B 테스트 변형에 따라 기존 input("control") 또는 고정 접미사 JbnuEmailInput("fixed_suffix")을 렌더한다.
 */
const LoginEmailField: React.FC<LoginEmailFieldProps> = ({
    variant,
    id,
    className,
    hasError,
    describedBy,
    controlProps,
    fixedSuffixProps,
}) => {
    if (variant === "fixed_suffix") {
        return (
            <JbnuEmailInput
                className={className}
                id={id}
                aria-describedby={describedBy}
                {...fixedSuffixProps}
            />
        );
    }

    return (
        <input
            className={`${className} ${hasError ? "input-error" : ""}`.trim()}
            id={id}
            aria-describedby={describedBy}
            {...controlProps}
        />
    );
};

export default LoginEmailField;
