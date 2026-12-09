import React from "react";
import { Button, Spinner } from "@primer/react";
import { AlertTriangle } from "lucide-react";
import EmptyState from "./EmptyState";
import { reloadOnceForChunkError } from "../../Utils/chunkReload";

interface Props {
    children: React.ReactNode;
    /** 바뀌면 오류 상태를 지운다(예: 주소). 다른 화면으로 가면 다시 그려 본다 */
    resetKey?: string;
}

interface State {
    error: Error | null;
    /** 새 배포로 코드 파일을 못 받아 새로고침하는 중 */
    reloading: boolean;
}

/**
 * 화면을 그리다 오류가 나도 앱 전체가 하얗게 비지 않게, 그 자리에 안내와 새로고침 버튼을 보여 준다.
 * 새 배포로 코드 파일(chunk)을 못 받은 경우는 한 번 새로고침해 새 버전을 받는다.
 */
class AppErrorBoundary extends React.Component<Props, State> {
    state: State = { error: null, reloading: false };

    static getDerivedStateFromError(error: Error): Partial<State> {
        return { error };
    }

    componentDidCatch(error: Error, info: React.ErrorInfo) {
        if (reloadOnceForChunkError(error)) {
            this.setState({ reloading: true });
            return;
        }
        console.error("화면을 그리다 오류가 났습니다", error, info.componentStack);
    }

    componentDidUpdate(prev: Props) {
        if (this.state.error && prev.resetKey !== this.props.resetKey) {
            this.setState({ error: null, reloading: false });
        }
    }

    render() {
        if (!this.state.error) return this.props.children;
        if (this.state.reloading) {
            return (
                <div className="app-loading" role="status">
                    <Spinner size="small" />
                    <span>새 버전을 불러오는 중입니다…</span>
                </div>
            );
        }
        return (
            <div className="app-error">
                <EmptyState
                    framed
                    icon={<AlertTriangle size={28} />}
                    title="화면을 불러오지 못했습니다"
                    description="잠시 후 다시 시도해 주세요. 계속되면 새로고침하거나 홈으로 이동해 주세요."
                    action={
                        <div className="app-error-actions">
                            <Button variant="primary" size="small" onClick={() => window.location.reload()}>
                                새로고침
                            </Button>
                            <Button size="small" onClick={() => window.location.assign("/")}>
                                홈으로 가기
                            </Button>
                        </div>
                    }
                />
            </div>
        );
    }
}

export default AppErrorBoundary;
