import React, { forwardRef, useCallback, useRef, useState } from "react";
import { JBNU_EMAIL_DOMAIN } from "./useJbnuEmail";
import "./JbnuEmailInput.css";

/**
 * 입력창 글자를 아이디와 "사용자가 직접 친 도메인 앞부분"으로 나눈다.
 * - 도메인은 입력창 뒤에 고정 접미사로 보인다. 사용자가 "@"부터 직접 치기 시작하면 친 글자가
 *   접미사와 겹쳐 채워지고(tail), 접미사는 남은 부분만 보인다. ("abc@jb" → tail "@jb", 남은 접미사 "nu.ac.kr")
 * - 도메인과 다른 글자는 받지 않는다. ("abc@gm" → tail "@")
 * - 공백은 이메일 주소에 올 수 없으므로 지운다.
 */
export const splitJbnuInput = (raw: string): { local: string; tail: string } => {
    const noSpace = raw.replace(/\s+/g, "");
    const at = noSpace.indexOf("@");
    if (at === -1) return { local: noSpace, tail: "" };
    const typed = noSpace.slice(at);
    let matched = 0;
    while (
        matched < typed.length &&
        matched < JBNU_EMAIL_DOMAIN.length &&
        typed[matched].toLowerCase() === JBNU_EMAIL_DOMAIN[matched]
    ) {
        matched += 1;
    }
    return { local: noSpace.slice(0, at), tail: JBNU_EMAIL_DOMAIN.slice(0, matched) };
};

/** 아이디(@ 앞부분)만 뽑는다. */
export const toJbnuLocalPart = (raw: string) => splitJbnuInput(raw).local;

type Props = Omit<React.InputHTMLAttributes<HTMLInputElement>, "type" | "value"> & {
    value: string;
    /** 입력창 자체에 붙던 기존 클래스(예: auth-input). 테두리와 크기는 바깥 상자가 대신 받는다 */
    className?: string;
    invalid?: boolean;
    /** 다른 도메인 입력이 차단되었을 때 호출되는 콜백 */
    onBlockedDomain?: () => void;
};

/**
 * 전북대 메일 입력창 (로그인 A/B 테스트 fixed_suffix 변형).
 * 사용자는 아이디만 입력하고, "@jbnu.ac.kr"은 지울 수도 선택할 수도 없는 고정 접미사로 보인다.
 */
const JbnuEmailInput = forwardRef<HTMLInputElement, Props>(
    (
        {
            value,
            className = "",
            invalid = false,
            id,
            onChange,
            onBlockedDomain,
            "aria-describedby": describedBy,
            ...rest
        },
        forwardedRef
    ) => {
        const innerRef = useRef<HTMLInputElement | null>(null);
        const suffixId = id ? `${id}-domain` : undefined;
        const noticeId = id ? `${id}-notice` : undefined;
        const [droppedDomain, setDroppedDomain] = useState<string | null>(null);

        const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
            const raw = e.target.value.replace(/\s+/g, "");
            const at = raw.indexOf("@");
            const typedDomain = at >= 0 ? raw.slice(at) : "";
            const kept = splitJbnuInput(raw).tail;
            const blocked = Boolean(typedDomain && typedDomain.toLowerCase() !== kept.toLowerCase());
            setDroppedDomain(blocked ? typedDomain : null);
            if (blocked) onBlockedDomain?.();
            onChange?.(e);
        };

        const describedByIds =
            [describedBy, suffixId, droppedDomain ? noticeId : undefined].filter(Boolean).join(" ") || undefined;
        const remainingDomain = JBNU_EMAIL_DOMAIN.slice(splitJbnuInput(value).tail.length);

        const setRefs = useCallback(
            (el: HTMLInputElement | null) => {
                innerRef.current = el;
                if (typeof forwardedRef === "function") forwardedRef(el);
                else if (forwardedRef) (forwardedRef as React.MutableRefObject<HTMLInputElement | null>).current = el;
            },
            [forwardedRef]
        );

        const focusInput = (e: React.MouseEvent) => {
            const el = innerRef.current;
            if (!el || e.target === el || el.disabled) return;
            e.preventDefault();
            el.focus();
            const end = el.value.length;
            try {
                el.setSelectionRange(end, end);
            } catch {
                /* 일부 브라우저는 선택 범위 미지원 */
            }
        };

        return (
            <>
                <div
                    className={`jbnu-email-field ${className} ${invalid ? "input-error" : ""}`.trim()}
                    onMouseDown={focusInput}
                >
                    <span className="jbnu-email-sizer">
                        <span className="jbnu-email-mirror" aria-hidden="true">
                            {value || rest.placeholder || ""}
                        </span>
                        <input
                            {...rest}
                            ref={setRefs}
                            id={id}
                            type="text"
                            inputMode="email"
                            autoComplete="username"
                            autoCapitalize="none"
                            spellCheck={false}
                            size={1}
                            value={value}
                            onChange={handleChange}
                            aria-describedby={describedByIds}
                            aria-invalid={invalid || undefined}
                            className="jbnu-email-local"
                        />
                    </span>
                    <span id={suffixId} className="jbnu-email-domain" aria-label={JBNU_EMAIL_DOMAIN}>
                        <span aria-hidden="true">{remainingDomain}</span>
                    </span>
                </div>
                {droppedDomain && (
                    <span id={noticeId} className="field-error jbnu-email-notice" role="status">
                        전북대 메일(@jbnu.ac.kr)만 쓸 수 있어요. 다른 도메인은 입력되지 않아요.
                    </span>
                )}
            </>
        );
    }
);

JbnuEmailInput.displayName = "JbnuEmailInput";

export default JbnuEmailInput;
