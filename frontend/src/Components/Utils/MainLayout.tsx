import React from "react";
import { useLocation } from "react-router-dom";
import Sidebar from "./Sidebar";
import AppErrorBoundary from "./AppErrorBoundary";
import "../Home/Home.css"
import { MainLayoutProps } from "./interfaces";

// 메인 컨텐츠 보여주는 페이지

const MainLayout: React.FC<MainLayoutProps> = ({ children, sidebarProps }) => {
    const location = useLocation();
    return (
        <>
            <Sidebar {...sidebarProps} />
            <main className="main-area">
                {/* 본문에서 오류가 나도 게시판 메뉴는 남기고 본문 자리에만 안내를 보인다 */}
                <AppErrorBoundary resetKey={location.pathname}>{children}</AppErrorBoundary>
            </main>
        </>
    );
};

export default MainLayout;
