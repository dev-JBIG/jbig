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

    test("메일 주소를 통째로 입력하거나 붙여 넣어도 도메인이 두 번 붙지 않는다", () => {
        render(<Harness />);
        const input = screen.getByLabelText("이메일") as HTMLInputElement;

        fireEvent.change(input, { target: { value: "hong@jbnu.ac.kr@jbnu.ac.kr" } });
        expect(input).toHaveValue("hong@jbnu.ac.kr");
    });

    test("앞부분을 쓰다가 @ 를 치면 미리 채운 도메인을 떼어 직접 이어 쓸 수 있다", () => {
        render(<Harness />);
        const input = screen.getByLabelText("이메일") as HTMLInputElement;

        fireEvent.change(input, { target: { value: "hong@@jbnu.ac.kr" } });
        expect(input).toHaveValue("hong@");
        fireEvent.change(input, { target: { value: "hong@gmail.com" } });
        expect(input).toHaveValue("hong@gmail.com");
    });

    test("커서가 도메인 뒤에 있어 뒤에 입력되면 앞으로 옮기고 커서를 도메인 앞에 둔다", () => {
        render(<Harness />);
        const input = screen.getByLabelText("이메일") as HTMLInputElement;

        fireEvent.change(input, { target: { value: "@jbnu.ac.krhong" } });
        expect(input).toHaveValue("hong@jbnu.ac.kr");
        expect(input.selectionStart).toBe(4);
        expect(input.selectionEnd).toBe(4);
    });

    test("평소처럼 도메인 앞에 쓰면 그대로 둔다", () => {
        render(<Harness />);
        const input = screen.getByLabelText("이메일") as HTMLInputElement;

        fireEvent.change(input, { target: { value: "h@jbnu.ac.kr" } });
        expect(input).toHaveValue("h@jbnu.ac.kr");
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
