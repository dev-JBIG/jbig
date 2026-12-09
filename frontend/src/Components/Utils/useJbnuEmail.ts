import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export const JBNU_EMAIL_DOMAIN = "@jbnu.ac.kr";

const endsWithJbnu = (v: string) => v.toLowerCase().endsWith(JBNU_EMAIL_DOMAIN);

/**
 * 미리 채운 "@jbnu.ac.kr" 때문에 생기는 잘못된 값을 바로잡는다.
 * - 커서가 도메인 뒤에 있어 "@jbnu.ac.krhong" 처럼 들어가면 "hong@jbnu.ac.kr" 로 옮기고 커서는 도메인 앞에 둔다.
 * - 메일 주소를 통째로 입력하거나 붙여 넣어 "hong@jbnu.ac.kr@jbnu.ac.kr" 처럼 앞쪽에 이미 @ 가 있으면
 *   뒤에 붙어 있던 미리 채운 도메인을 뗀다(다른 도메인이면 그대로 두어 입력 검사가 안내한다).
 */
export const normalizeJbnuInput = (raw: string): { value: string; cursor: number | null } => {
    let value = raw;
    let cursor: number | null = null;
    if (value.length > JBNU_EMAIL_DOMAIN.length && value.toLowerCase().startsWith(JBNU_EMAIL_DOMAIN)) {
        const typed = value.slice(JBNU_EMAIL_DOMAIN.length);
        value = typed.includes("@") ? typed : typed + JBNU_EMAIL_DOMAIN;
        cursor = typed.includes("@") ? value.length : typed.length;
    }
    if (endsWithJbnu(value)) {
        const head = value.slice(0, -JBNU_EMAIL_DOMAIN.length);
        if (head.includes("@")) {
            value = head;
            cursor = head.length;
        }
    }
    return { value, cursor };
};

const moveCursorToStart =(el: HTMLInputElement) => {
    try {
        el.setSelectionRange(0, 0);
    } catch {
        // ignore (type=email browsers that don't support selection)
    }
};

export function useJbnuEmail(initial: string = "") {
    const [email, setEmailState] = useState<string>(initial || JBNU_EMAIL_DOMAIN);
    const [domainRemoved, setDomainRemoved] = useState<boolean>(
        initial !== "" && !endsWithJbnu(initial)
    );
    const inputRef = useRef<HTMLInputElement | null>(null);

    // autoFocus 등 mount 직후 포커스가 들어온 경우 커서를 앞으로 밀어둠
    useEffect(() => {
        const el = inputRef.current;
        if (el && el.value === JBNU_EMAIL_DOMAIN && document.activeElement === el) {
            setTimeout(() => moveCursorToStart(el), 0);
        }
    }, []);

    // 값을 고친 뒤 커서를 둘 위치(도메인 앞). 값이 화면에 반영된 직후 한 번만 적용한다
    const pendingCursorRef = useRef<number | null>(null);
    useLayoutEffect(() => {
        const el = inputRef.current;
        const pos = pendingCursorRef.current;
        if (el && pos !== null) {
            pendingCursorRef.current = null;
            try {
                el.setSelectionRange(pos, pos);
            } catch {
                // ignore
            }
        }
    });

    const handleChange = useCallback(
        (e: React.ChangeEvent<HTMLInputElement>) => {
            const { value: newVal, cursor } = normalizeJbnuInput(e.target.value);
            // 매 입력마다 덮어쓴다. 고친 값이 이전과 같아 다시 그리지 않으면 남은 위치가 다음 입력에 잘못 쓰일 수 있다
            pendingCursorRef.current = cursor;
            setEmailState((prev) => {
                if (!domainRemoved && endsWithJbnu(prev) && !endsWithJbnu(newVal)) {
                    setDomainRemoved(true);
                }
                return newVal;
            });
        },
        [domainRemoved]
    );

    // focus 이벤트 이후 브라우저가 커서를 끝으로 보내므로, setTimeout(0)로 다음 tick에 덮어씀
    const handleFocus = useCallback((e: React.FocusEvent<HTMLInputElement>) => {
        const el = e.currentTarget;
        if (el.value === JBNU_EMAIL_DOMAIN) {
            setTimeout(() => {
                if (el.value === JBNU_EMAIL_DOMAIN) moveCursorToStart(el);
            }, 0);
        }
    }, []);

    // 도메인만 있는 상태에서 클릭하면 click이 focus 뒤에 커서를 재배치하므로 여기서도 앞으로 보냄
    const handleClick = useCallback((e: React.MouseEvent<HTMLInputElement>) => {
        const el = e.currentTarget;
        if (el.value === JBNU_EMAIL_DOMAIN) {
            setTimeout(() => {
                if (el.value === JBNU_EMAIL_DOMAIN) moveCursorToStart(el);
            }, 0);
        }
    }, []);

    const setEmail = useCallback((value: string) => {
        setEmailState(value);
        setDomainRemoved(value !== "" && !endsWithJbnu(value));
    }, []);

    return {
        email,
        setEmail,
        inputRef,
        onChange: handleChange,
        onFocus: handleFocus,
        onClick: handleClick,
    };
}
