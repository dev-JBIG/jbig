import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { JBNU_EMAIL_DOMAIN, useJbnuEmail } from "./useJbnuEmail";
import Footer from "../Footer/Footer";

const Harness: React.FC<{ initial?: string }> = ({ initial }) => {
    const { email, inputRef, onChange, onFocus, onClick, setEmail } = useJbnuEmail(initial);
    return (
        <div>
            <input
                ref={inputRef}
                aria-label="이메일"
                type="text"
                value={email}
                onChange={onChange}
                onFocus={onFocus}
                onClick={onClick}
            />
            <button type="button" onClick={() => setEmail("user@jbnu.ac.kr")}>
                set
            </button>
        </div>
    );
};

describe("useJbnuEmail", () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    test("초기값이 없으면 @jbnu.ac.kr로 채우고 포커스·클릭 시 커서를 맨 앞으로 보낸다", () => {
        render(<Harness />);
        const input = screen.getByLabelText("이메일") as HTMLInputElement;
        expect(input).toHaveValue(JBNU_EMAIL_DOMAIN);

        input.setSelectionRange(5, 5);
        fireEvent.focus(input);
        act(() => {
            jest.runAllTimers();
        });
        expect(input.selectionStart).toBe(0);
        expect(input.selectionEnd).toBe(0);

        input.setSelectionRange(4, 4);
        fireEvent.click(input);
        act(() => {
            jest.runAllTimers();
        });
        expect(input.selectionStart).toBe(0);
        expect(input.selectionEnd).toBe(0);
    });

    test("직접 입력과 setEmail로 값을 바꿀 수 있다", () => {
        render(<Harness />);
        const input = screen.getByLabelText("이메일") as HTMLInputElement;

        fireEvent.change(input, { target: { value: "alice@jbnu.ac.kr" } });
        expect(input).toHaveValue("alice@jbnu.ac.kr");

        fireEvent.click(screen.getByRole("button", { name: "set" }));
        expect(input).toHaveValue("user@jbnu.ac.kr");
    });

    test("초기값을 주면 그대로 표시한다", () => {
        render(<Harness initial="jbig@jbnu.ac.kr" />);
        expect(screen.getByLabelText("이메일")).toHaveValue("jbig@jbnu.ac.kr");
    });
});

describe("Footer 소셜 링크", () => {
    test("인스타그램과 링크드인 그룹 링크를 함께 렌더링한다", () => {
        render(<Footer />);
        const insta = screen.getByRole("link", { name: /인스타그램/ });
        expect(insta).toHaveAttribute("href", "https://www.instagram.com/jbig.jbnu/");
        const linkedin = screen.getByRole("link", { name: /링크드인/ });
        expect(linkedin).toHaveAttribute("href", "https://www.linkedin.com/groups/40999294");
    });
});
