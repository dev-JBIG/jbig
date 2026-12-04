import React, { useLayoutEffect, useRef } from "react";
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
 * 첫 입력 전 비동기 플래그 응답으로 변형이 교체될 때 기존 입력에 포커스가 있었다면 새 입력으로 포커스를 유지한다.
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
    const isFocusedRef = useRef(false);
    const prevVariantRef = useRef<LoginEmailVariant>(variant);
    const activeRef = variant === "fixed_suffix" ? fixedSuffixProps.ref : controlProps.ref;

    useLayoutEffect(() => {
        if (prevVariantRef.current !== variant) {
            prevVariantRef.current = variant;
            if (isFocusedRef.current) {
                activeRef.current?.focus();
            }
        }
    }, [variant, activeRef]);

    if (variant === "fixed_suffix") {
        const { onBlur, ...restFixed } = fixedSuffixProps;
        return (
            <JbnuEmailInput
                className={className}
                id={id}
                aria-describedby={describedBy}
                {...restFixed}
                onFocus={() => {
                    isFocusedRef.current = true;
                }}
                onBlur={() => {
                    isFocusedRef.current = false;
                    onBlur();
                }}
            />
        );
    }

    const { onFocus, onBlur, ...restControl } = controlProps;
    return (
        <input
            className={`${className} ${hasError ? "input-error" : ""}`.trim()}
            id={id}
            aria-describedby={describedBy}
            {...restControl}
            onFocus={(e) => {
                isFocusedRef.current = true;
                onFocus(e);
            }}
            onBlur={() => {
                isFocusedRef.current = false;
                onBlur();
            }}
        />
    );
};

export default LoginEmailField;
