import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AxiosError, AxiosHeaders } from "axios";
import PostList from "./PostList";
import { fetchBoardPosts } from "../../API/req";
import { useUser } from "../Utils/UserContext";

const mockNavigate = jest.fn();

// 실제 라우터처럼 렌더마다 같은 객체를 돌려준다(새 객체면 목록 effect 가 매번 다시 돈다)
const mockParams = { boardId: "999" };
const mockLocation = { pathname: "/board/999", search: "" };
const mockSearchParams = [new URLSearchParams(), jest.fn()];
jest.mock("react-router-dom", () => ({
    Link: ({ children, to }: any) => <a href={to}>{children}</a>,
    useNavigate: () => mockNavigate,
    useParams: () => mockParams,
    useLocation: () => mockLocation,
    useSearchParams: () => mockSearchParams,
}), { virtual: true });

jest.mock("../../API/req", () => ({
    fetchBoardPosts: jest.fn(),
    fetchSearchPosts: jest.fn(),
    fetchUserPosts: jest.fn(),
    fetchBoardSearchPosts: jest.fn(),
}));
jest.mock("../Utils/UserContext", () => ({ useUser: jest.fn() }));
jest.mock("../Utils/StaffAuthContext", () => ({ useStaffAuth: () => ({ staffAuth: false }) }));
const mockAlertValue = { showAlert: jest.fn() };
jest.mock("../Utils/AlertContext", () => ({ useAlert: () => mockAlertValue }));

const httpError = (status: number) =>
    new AxiosError("요청 실패", "ERR_BAD_REQUEST", undefined, undefined, {
        status,
        statusText: "",
        headers: {},
        config: { headers: new AxiosHeaders() },
        data: {},
    });

const boards = [{ id: 1, title: "커뮤니티", boards: [{ id: 4, name: "자유게시판" }] }] as any;

beforeEach(() => {
    jest.clearAllMocks();
    sessionStorage.clear();
    mockParams.boardId = "999";
    mockLocation.pathname = "/board/999";
    mockLocation.search = "";
});

test("없는 게시판이면 빈 목록 대신 게시판을 찾을 수 없다고 알린다", async () => {
    (useUser as jest.Mock).mockReturnValue({ accessToken: "token", signOutLocal: jest.fn() });
    (fetchBoardPosts as jest.Mock).mockRejectedValue(httpError(404));
    render(<PostList boards={boards} />);
    expect(await screen.findByText("게시판을 찾을 수 없습니다")).toBeInTheDocument();
    expect(screen.queryByText("게시글이 없습니다")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "홈으로 가기" })).toBeInTheDocument();
    // 안내 화면으로 바뀐 뒤 목록 요청을 되풀이하지 않는다
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(fetchBoardPosts).toHaveBeenCalledTimes(1);
});

test("읽을 수 없는 게시판이면 로그인하지 않은 사람에게 로그인을 안내한다", async () => {
    (useUser as jest.Mock).mockReturnValue({ accessToken: null, signOutLocal: jest.fn() });
    (fetchBoardPosts as jest.Mock).mockRejectedValue(httpError(403));
    render(<PostList boards={boards} />);
    expect(await screen.findByText("이 게시판을 볼 수 없습니다")).toBeInTheDocument();
    expect(screen.getByText("로그인한 회원만 볼 수 있는 게시판입니다.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "로그인하기" })).toBeInTheDocument();
});

test("게시글이 없는 게시판은 예전처럼 게시글이 없다고 보여 준다", async () => {
    (useUser as jest.Mock).mockReturnValue({ accessToken: "token", signOutLocal: jest.fn() });
    (fetchBoardPosts as jest.Mock).mockResolvedValue({ posts: [], totalPages: 0, postPermission: false });
    render(<PostList boards={boards} />);
    expect(await screen.findByText("게시글이 없습니다")).toBeInTheDocument();
    expect(screen.queryByText("게시판을 찾을 수 없습니다")).not.toBeInTheDocument();
});

test("2쪽 이후의 404(글이 지워져 쪽 수가 줄어듦)는 게시판 없음이 아니라 첫 쪽으로 돌린다", async () => {
    (useUser as jest.Mock).mockReturnValue({ accessToken: "token", signOutLocal: jest.fn() });
    (fetchBoardPosts as jest.Mock).mockRejectedValue(httpError(404));
    mockSearchParams[0] = new URLSearchParams("page=2");
    try {
        render(<PostList boards={boards} />);
        const setSearchParams = mockSearchParams[1] as jest.Mock;
        await waitFor(() => expect(setSearchParams).toHaveBeenCalled());
        const next = setSearchParams.mock.calls[0][0](new URLSearchParams("page=2"));
        expect(next.get("page")).toBe("1");
        expect(screen.queryByText("게시판을 찾을 수 없습니다")).not.toBeInTheDocument();
    } finally {
        mockSearchParams[0] = new URLSearchParams();
    }
});

test("로그인하지 않고 잠긴 게시판을 열면(401) 게시글이 없다 대신 로그인을 안내한다", async () => {
    (useUser as jest.Mock).mockReturnValue({ accessToken: null, signOutLocal: jest.fn() });
    (fetchBoardPosts as jest.Mock).mockRejectedValue(httpError(401));
    render(<PostList boards={boards} />);
    expect(await screen.findByText("이 게시판을 볼 수 없습니다")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "로그인하기" })).toBeInTheDocument();
    expect(screen.queryByText("게시글이 없습니다")).not.toBeInTheDocument();
});

test("통신 오류로 목록을 못 불러오면 게시글이 없다고 하지 않고 다시 시도하게 한다", async () => {
    (useUser as jest.Mock).mockReturnValue({ accessToken: "token", signOutLocal: jest.fn() });
    (fetchBoardPosts as jest.Mock).mockRejectedValueOnce(new AxiosError("Network Error", "ERR_NETWORK"));
    render(<PostList boards={boards} />);
    expect(await screen.findByText("게시글을 불러오지 못했습니다")).toBeInTheDocument();
    expect(screen.queryByText("게시글이 없습니다")).not.toBeInTheDocument();

    (fetchBoardPosts as jest.Mock).mockResolvedValue({ posts: [], totalPages: 0, postPermission: false });
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(await screen.findByText("게시글이 없습니다")).toBeInTheDocument();
    expect(fetchBoardPosts).toHaveBeenCalledTimes(2);
});

test("목록 캐시를 저장하지 못해도 받아온 목록은 보여 준다", async () => {
    (useUser as jest.Mock).mockReturnValue({ accessToken: "token", signOutLocal: jest.fn() });
    (fetchBoardPosts as jest.Mock).mockResolvedValue({ posts: [], totalPages: 0, postPermission: false });
    const setItem = jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("QuotaExceededError"); });
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    render(<PostList boards={boards} />);
    expect(await screen.findByText("게시글이 없습니다")).toBeInTheDocument();
    expect(screen.queryByText("게시글을 불러오지 못했습니다")).not.toBeInTheDocument();
    setItem.mockRestore();
    warn.mockRestore();
});

test("전체 글 보기(/board/0)에서 로그인 사용자는 글쓰기 버튼이 보이고 클릭 시 /board/0/write로 이동한다", async () => {
    mockParams.boardId = "0";
    mockLocation.pathname = "/board/0";
    (useUser as jest.Mock).mockReturnValue({ accessToken: "token", signOutLocal: jest.fn() });
    (fetchBoardPosts as jest.Mock).mockResolvedValue({ posts: [], totalPages: 1, postPermission: false });
    render(<PostList boards={boards} />);
    const writeButton = await screen.findByRole("button", { name: "글쓰기" });
    fireEvent.click(writeButton);
    expect(mockNavigate).toHaveBeenCalledWith("/board/0/write");
});

test("전체 글 보기(/board/0)에서 비로그인 사용자는 글쓰기 버튼이 보이지 않는다", async () => {
    mockParams.boardId = "0";
    mockLocation.pathname = "/board/0";
    (useUser as jest.Mock).mockReturnValue({ accessToken: null, signOutLocal: jest.fn() });
    (fetchBoardPosts as jest.Mock).mockResolvedValue({ posts: [], totalPages: 1, postPermission: false });
    render(<PostList boards={boards} />);
    await screen.findByText("게시글이 없습니다");
    expect(screen.queryByRole("button", { name: "글쓰기" })).not.toBeInTheDocument();
});

test("홈 미리보기 카드(isHome)에서는 전체 보기만 보이고 글쓰기 버튼은 보이지 않는다", async () => {
    mockParams.boardId = "0";
    mockLocation.pathname = "/";
    (useUser as jest.Mock).mockReturnValue({ accessToken: "token", signOutLocal: jest.fn() });
    (fetchBoardPosts as jest.Mock).mockResolvedValue({ posts: [], totalPages: 1, postPermission: false });
    render(<PostList boards={boards} isHome />);
    expect(await screen.findByRole("button", { name: "전체 보기" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "글쓰기" })).not.toBeInTheDocument();
});
