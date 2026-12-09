import React from "react";
import { render, screen } from "@testing-library/react";
import AppErrorBoundary from "./AppErrorBoundary";

const Boom = ({ fail }: { fail: boolean }) => {
    if (fail) throw new Error("render failed");
    return <p>본문</p>;
};

let consoleError: jest.SpyInstance;
beforeEach(() => {
    consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => consoleError.mockRestore());

test("그리다 오류가 나면 빈 화면 대신 안내와 새로고침 버튼을 보인다", () => {
    render(
        <AppErrorBoundary resetKey="/a">
            <Boom fail />
        </AppErrorBoundary>
    );
    expect(screen.getByText("화면을 불러오지 못했습니다")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "새로고침" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "홈으로 가기" })).toBeInTheDocument();
});

test("다른 주소로 가면 오류 화면을 지우고 다시 그린다", () => {
    const { rerender } = render(
        <AppErrorBoundary resetKey="/a">
            <Boom fail />
        </AppErrorBoundary>
    );
    rerender(
        <AppErrorBoundary resetKey="/b">
            <Boom fail={false} />
        </AppErrorBoundary>
    );
    expect(screen.getByText("본문")).toBeInTheDocument();
    expect(screen.queryByText("화면을 불러오지 못했습니다")).not.toBeInTheDocument();
});

test("새 배포로 코드 파일을 못 받으면 오류 화면 대신 새로고침하며 기다린다", () => {
    const reload = jest.fn();
    const originalLocation = window.location;
    Object.defineProperty(window, "location", { configurable: true, value: { ...originalLocation, reload } });
    sessionStorage.clear();
    const ChunkFail = () => {
        throw Object.assign(new Error("Loading chunk 9 failed."), { name: "ChunkLoadError" });
    };
    try {
        render(
            <AppErrorBoundary resetKey="/a">
                <ChunkFail />
            </AppErrorBoundary>
        );
        expect(reload).toHaveBeenCalledTimes(1);
        expect(screen.getByText("새 버전을 불러오는 중입니다…")).toBeInTheDocument();
        expect(screen.queryByText("화면을 불러오지 못했습니다")).not.toBeInTheDocument();
    } finally {
        Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
    }
});
