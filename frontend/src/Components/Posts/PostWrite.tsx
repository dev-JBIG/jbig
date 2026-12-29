import React, {useEffect, useRef, useState, useMemo, useCallback} from "react";
import "./PostWrite.css";
import {useNavigate, useParams} from "react-router-dom";
import MDEditor, { commands, ICommand } from '@uiw/react-md-editor';
import '@uiw/react-md-editor/markdown-editor.css';
import '@uiw/react-markdown-preview/markdown.css';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import { safeSanitizePlugin } from "../Utils/safeMarkdown";
import { Button } from '@primer/react';
import {createPost, fetchPostDetail, modifyPost, updateRecruitment, uploadAttachment, deleteUploadedFile, fetchDraft, saveDraft, deleteDraft} from "../../API/req"
import {Board, Section, UploadFile, RecruitmentFormData, FormType} from "../Utils/interfaces";
import { currentSessionId, SESSION_CHANGED_MESSAGE } from "../../API/req";
import {useUser} from "../Utils/UserContext";
import {useStaffAuth} from "../Utils/StaffAuthContext";
import {useAlert} from "../Utils/AlertContext";
import { useColorMode } from "../Utils/ThemeContext";
import AbsenceForm from "./AbsenceForm";
import FeedbackForm from "./FeedbackForm";
import StudyForm from "./StudyForm";
import RecruitmentForm from "./RecruitmentForm";
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_MB, UPLOAD_MESSAGES } from "../../Utils/uploadRules";

import {
    BLOCKED_EXTENSIONS,
    MAX_FILES,
    MAX_PHOTO_FILES,
    BRAG_BOARD_NAME,
    STUDY_BOARD_NAME_KEYWORDS,
    extractKeyFromUrl,
    isImageByName,
    isBoardWritable,
    formKindOf,
    getBoardVisibilityNotice,
} from "./postWriteRules";

// 테스트, 다른 화면이 예전 경로로 가져다 쓴다
export { extractKeyFromUrl } from "./postWriteRules";

interface PostWriteProps {
    boards?: Section[];
}

const PostWrite: React.FC<PostWriteProps> = ({ boards = [] }) => {
    const [title, setTitle] = useState("");
    const [content, setContent] = useState("");
    const [files, setFiles] = useState<UploadFile[]>([]);
    const [attachments, setAttachments] = useState<{ path: string; name: string; }[]>([]);
    const [existingAttachments, setExistingAttachments] = useState<
        { filename: string; url: string; sizeBytes?: number; path: string }[]
    >([]);
    const [selectedBoard, setSelectedBoard] = useState<Board | null>(null);
    const [submitting, setSubmitting] = useState(false);
    const [showRealName, setShowRealName] = useState(false);
    const [selectedTag, setSelectedTag] = useState('');
    const [recruitmentData, setRecruitmentData] = useState<RecruitmentFormData | null>(null);
    const [editLoadVersion, setEditLoadVersion] = useState(0);

    const fileInputRef = useRef<HTMLInputElement>(null);
    const imageInputRef = useRef<HTMLInputElement>(null);
    const boardSelectRef = useRef<HTMLSelectElement>(null);
    const pendingDraftBoardIdRef = useRef<number | null>(null);
    const uploadedPathsRef = useRef<Set<string>>(new Set());
    const savedRef = useRef(false);
    const draftLoadedRef = useRef(false);
    const loadedEditRef = useRef<string | null>(null);
    const inFlightRef = useRef(false);
    const imageUrlMapRef = useRef<Map<string, string>>(new Map());
    const editorRef = useRef<any>(null);
    const cursorPosRef = useRef<number>(0);

    const { category, id: postId } = useParams();
    const isEdit = !!postId;
    const postIdNumber = postId ? Number(postId) : null;
    const parsedCategory = category !== undefined ? Number(category) : NaN;
    const categoryBoardId = Number.isFinite(parsedCategory) && parsedCategory > 0 ? parsedCategory : null;
    const isFromAllPosts = !isEdit && categoryBoardId === null;
    const navigate = useNavigate();
    const { signOutLocal, accessToken, user } = useUser();
    const { staffAuth } = useStaffAuth();
    const { showAlert, showConfirm } = useAlert();
    const { resolvedColorMode } = useColorMode();

    const BOARD_LIST = useMemo(() => boards.flatMap((sec) => sec.boards), [boards]);
    const activeBoard = useMemo(() => {
        const fallbackFromUrl = categoryBoardId ? BOARD_LIST.find((b) => b.id === categoryBoardId) || null : null;
        const base = selectedBoard || fallbackFromUrl;
        if (!base) return null;
        const fromList = BOARD_LIST.find((b) => b.id === base.id);
        if (!fromList) return base;
        return {
            ...fromList,
            ...base,
            available_tags: base.available_tags?.length ? base.available_tags : fromList.available_tags,
            read_permission: base.read_permission ?? fromList.read_permission,
            post_permission: base.post_permission ?? fromList.post_permission,
            board_type: base.board_type ?? fromList.board_type,
            form_type: base.form_type ?? fromList.form_type,
        };
    }, [selectedBoard, BOARD_LIST, categoryBoardId]);
    const isPhotoBoard = !!(activeBoard && (activeBoard.board_type === 4 || activeBoard.name === "사진첩"));

    // 공개범위 안내: 수정 모드에서 activeBoard에 read_permission이 없을 수 있어 BOARD_LIST로 보완
    const boardVisibilityNotice = useMemo(() => {
        if (!activeBoard) return null;
        const fallbackBoard = BOARD_LIST.find((b) => b.id === activeBoard.id);
        const perm = activeBoard.read_permission ?? fallbackBoard?.read_permission;
        const boardType = activeBoard.board_type ?? fallbackBoard?.board_type;
        return getBoardVisibilityNotice(perm, boardType);
    }, [activeBoard, BOARD_LIST]);

    const filteredBoardList = useMemo(
        () => BOARD_LIST.filter((b) => isBoardWritable(b, staffAuth)),
        [BOARD_LIST, staffAuth]
    );

    const canUseDraft = useMemo(
        () => !!(user && category !== undefined && !isEdit),
        [user, category, isEdit]
    );

    const keptExistingCount = useMemo(
        () => existingAttachments.filter(a => attachments.some(att => att.path === a.path)).length,
        [existingAttachments, attachments]
    );
    const maxFiles = isPhotoBoard ? MAX_PHOTO_FILES : MAX_FILES;
    const remainingSlots = Math.max(0, maxFiles - keptExistingCount - files.length);

    const isImageFileName = (name: string) => isImageByName(name);
    const formatBytes = (n?: number) => n ? `${(n / 1024 / 1024).toFixed(2)} MB` : "";

    // 어떤 입력 폼을 띄울지는 board의 form_type으로 명시적으로 결정한다.
    // (board_type은 접근 권한 전용 — 사유서/에러피드백이 board_type=3을 공유해도 폼은 form_type으로 구분된다.)
    const isFeedbackBoard = activeBoard?.form_type === FormType.FEEDBACK;
    const isAbsenceBoard = activeBoard?.form_type === FormType.ABSENCE;

    const boardTags = activeBoard?.available_tags ?? [];
    const isBragBoard = activeBoard?.name === BRAG_BOARD_NAME;
    const hasTags = boardTags.length > 0 && !isBragBoard;
    const isRecruitmentTag = selectedTag === '팀원모집';

    const isStudyBoard = !isRecruitmentTag && !!activeBoard?.name &&
        STUDY_BOARD_NAME_KEYWORDS.every((keyword) => activeBoard.name.includes(keyword));

    useEffect(() => {
        if (isPhotoBoard) {
            setContent((prev) => (prev.trim() ? "" : prev));
        }
    }, [isPhotoBoard]);


    // 공통 이미지 업로드 로직
    const uploadInlineImage = useCallback(async (file: File): Promise<boolean> => {
        if (!accessToken) {
            showAlert({ message: "로그인이 필요합니다.", type: 'warning' });
            return false;
        }
        if (file.size > MAX_UPLOAD_BYTES) {
            showAlert({ message: UPLOAD_MESSAGES.imageTooLarge, type: 'warning' });
            return false;
        }

        try {
            const sessionId = currentSessionId();
            const res = await uploadAttachment(file);
            if (res.message || !res.path) {
                showAlert({ message: `이미지 업로드 실패: ${res.message || '알 수 없는 오류'}`, type: 'error' });
                return false;
            }
            // 올리는 동안 계정이 바뀌었으면 이전 계정 파일을 이 글에 넣지 않는다
            if (currentSessionId() !== sessionId) {
                showAlert({ message: SESSION_CHANGED_MESSAGE, type: 'warning' });
                return false;
            }

            const imageMarkdown = `![${res.name}](${res.url || `media-key://${res.path}`})`;
            
            // 커서 위치에 이미지 삽입
            setContent(prev => {
                const pos = cursorPosRef.current;
                const before = prev.substring(0, pos);
                const after = prev.substring(pos);

                // 앞뒤로 줄바꿈 추가 (필요한 경우)
                const needsNewlineBefore = before.length > 0 && !before.endsWith('\n');
                const needsNewlineAfter = after.length > 0 && !after.startsWith('\n');

                const newContent = before +
                    (needsNewlineBefore ? '\n' : '') +
                    imageMarkdown +
                    (needsNewlineAfter ? '\n' : '') +
                    after;

                // 커서 위치 업데이트
                const newPos = pos + (needsNewlineBefore ? 1 : 0) + imageMarkdown.length + (needsNewlineAfter ? 1 : 0);
                cursorPosRef.current = newPos;

                // setContent로 MDEditor value가 바뀌면 textarea 커서가 초기화되므로 복원
                requestAnimationFrame(() => {
                    const textarea = document.querySelector<HTMLTextAreaElement>('.w-md-editor-text-input');
                    if (textarea) {
                        textarea.focus();
                        textarea.setSelectionRange(newPos, newPos);
                    }
                });

                return newContent;
            });
            
            uploadedPathsRef.current.add(res.path);
            imageUrlMapRef.current.set(res.path, URL.createObjectURL(file));
            return true;
        } catch (error) {
            showAlert({ message: `이미지 업로드 실패: ${error instanceof Error ? error.message : '알 수 없는 오류'}`, type: 'error' });
            return false;
        }
    }, [accessToken, showAlert]);

    // blob URL 정리
    useEffect(() => {
        const imageUrlMap = imageUrlMapRef.current;
        return () => {
            if (typeof URL.revokeObjectURL === "function") {
                imageUrlMap.forEach((url) => URL.revokeObjectURL(url));
            }
            imageUrlMap.clear();
        };
    }, []);

    // 권한 체크
    useEffect(() => {
        if (!accessToken) {
            signOutLocal();
            showAlert({
                message: "로그인이 필요합니다.",
                type: 'warning',
                onClose: () => navigate("/signin")
            });
        }
    }, [accessToken, navigate, signOutLocal, showAlert]);

    // 게시판 접근 권한 체크
    useEffect(() => {
        if (!isEdit && activeBoard && !isBoardWritable(activeBoard, staffAuth)) {
            showAlert({
                message: "해당 게시판에는 글을 작성할 수 없습니다.",
                type: 'warning',
                onClose: () => navigate("/")
            });
        }
    }, [activeBoard, isEdit, staffAuth, navigate, showAlert]);

    // URL에서 게시판 변경 시 선택 상태 초기화 (수정 모드에서는 기존 게시글 로드 상태를 덮어쓰지 않음)
    useEffect(() => {
        if (isEdit) return;
        pendingDraftBoardIdRef.current = null;
        setSelectedBoard(null);
        setSelectedTag(''); // 게시판 변경 시 태그 초기화
        setRecruitmentData(null);
    }, [category, isEdit]);

    // 임시저장 복원 시 BOARD_LIST가 늦게 도착하면 보류했던 게시판을 반영한다
    useEffect(() => {
        const pendingBoardId = pendingDraftBoardIdRef.current;
        if (pendingBoardId === null || BOARD_LIST.length === 0) return;
        pendingDraftBoardIdRef.current = null;
        const board = BOARD_LIST.find((b) => b.id === pendingBoardId);
        if (board && isBoardWritable(board, staffAuth)) {
            setSelectedBoard((prev) => prev ?? board);
        }
    }, [BOARD_LIST, staffAuth]);

    // 자랑게시판에서는 태그/모집 상태 비활성화
    useEffect(() => {
        if (activeBoard?.name === BRAG_BOARD_NAME && selectedTag) {
            setSelectedTag('');
            setRecruitmentData(null);
        }
    }, [activeBoard, selectedTag]);

    // 초안 불러오기 (DB - 단일 버퍼)
    useEffect(() => {
        // 수정 모드이거나 이미 불러왔으면 스킵
        if (isEdit || draftLoadedRef.current || !canUseDraft || !accessToken) {
            return;
        }
        
        draftLoadedRef.current = true;

        (async () => {
            try {
                const draftSessionId = currentSessionId();
                const draft = await fetchDraft();
                if (!draft || (!draft.title && !draft.content_md)) {
                    return;
                }

                await showConfirm({
                    message: "이전에 임시 저장된 글이 있습니다. 불러올까요?",
                    title: "임시 저장 글 불러오기",
                    type: 'info',
                    confirmText: '불러오기',
                    cancelText: '취소',
                    onConfirm: async () => {
                        // 확인창이 열린 동안 계정이 바뀌었으면 이전 계정의 초안을 넣지 않는다
                        if (currentSessionId() !== draftSessionId) return;
                        if (draft.title) setTitle(draft.title);
                        if (draft.content_md) setContent(draft.content_md);
                        draft.uploaded_paths?.forEach(p => uploadedPathsRef.current.add(p));
                        // 저장된 게시판이 있으면 복원
                        if (draft.board_id) {
                            const board = BOARD_LIST.find(b => b.id === draft.board_id);
                            if (board) {
                                if (isBoardWritable(board, staffAuth)) {
                                    setSelectedBoard(board);
                                }
                            } else if (BOARD_LIST.length === 0) {
                                pendingDraftBoardIdRef.current = draft.board_id;
                            }
                        }
                    },
                    onCancel: async () => {
                        // 확인창이 열린 동안 계정이 바뀌었으면 지금 계정의 초안을 지우지 않는다
                        if (currentSessionId() !== draftSessionId) return;
                        // 임시저장 거부 시 DB에서 삭제 및 업로드된 파일도 삭제
                        await deleteDraft();
                        if (draft.uploaded_paths) {
                            draft.uploaded_paths.forEach(path => deleteUploadedFile(path).catch(() => {}));
                        }
                    }
                });
            } catch (err) {
                // 404 등 에러는 무시 (임시저장 없음)
                console.error('[Draft] Draft fetch failed:', err);
            }
        })();
    }, [canUseDraft, accessToken, isEdit, BOARD_LIST, staffAuth, showConfirm]);

    // 초안 자동 저장 (2초 debounce, DB - 단일 버퍼)
    useEffect(() => {
        if (!canUseDraft || !accessToken) {
            return;
        }
        
        const handler = setTimeout(() => {
            (async () => {
                try {
                    if (!title && !content && uploadedPathsRef.current.size === 0) {
                        // 비어있으면 DB에서 삭제
                        await deleteDraft().catch(() => {});
                    } else {
                        // DB에 저장 (upsert) - 현재 선택된 게시판도 함께 저장
                        await saveDraft({
                            board_id: activeBoard?.id || null,
                            title,
                            content_md: content,
                            uploaded_paths: Array.from(uploadedPathsRef.current)
                        });
                    }
                } catch (err) {
                    console.error('[Draft] Draft save failed:', err);
                }
            })();
        }, 2000);
        return () => clearTimeout(handler);
    }, [title, content, activeBoard, canUseDraft, accessToken]);

    // 수정 모드: 기존 게시글 로드
    useEffect(() => {
        if (!isEdit || !accessToken) return;
        const editKey = `${postId}:${user?.email}`;
        if (loadedEditRef.current === editKey) return;
        let cancelled = false;

        (async () => {
            try {
                const raw = await fetchPostDetail(Number(postId));
                if (cancelled) return;
                if (raw.loginRequired || raw.unauthorized || raw.notFound) throw new Error("게시글을 열 수 없습니다.");
                const src = raw.post_data ?? raw;
                // 서버와 같은 기준: 작성자와 운영진만 수정할 수 있다. 다 고친 뒤 저장에서 막히지 않게 미리 돌려보낸다
                if (src.is_owner === false && !user?.is_staff) {
                    showAlert({
                        message: "본인이 쓴 글만 수정할 수 있습니다.",
                        type: 'warning',
                        onClose: () => navigate(`/board/${category}/${postId}`, { replace: true })
                    });
                    return;
                }
                loadedEditRef.current = editKey;

                setTitle(src.title || "");
                setContent(src.content_md || "");
                setShowRealName(src.is_anonymous === false);
                setSelectedTag(typeof src.tag === "string" ? src.tag : "");

                if (src.recruitment) {
                    setRecruitmentData({
                        recruitment_type: src.recruitment.recruitment_type ?? 2,
                        max_members: src.recruitment.max_members ?? 0,
                        deadline: src.recruitment.deadline ? String(src.recruitment.deadline).slice(0, 10) : '',
                        required_skills: Array.isArray(src.recruitment.required_skills) ? src.recruitment.required_skills : [],
                        contact_info: src.recruitment.contact_info ?? '',
                        show_applicants: !!src.recruitment.show_applicants,
                    });
                } else {
                    setRecruitmentData(null);
                }

                const boardId = typeof src.board?.id === "number" ? src.board.id : Number(category);
                const fullBoard = BOARD_LIST.find(b => b.id === boardId);
                const boardName = src.board?.name || fullBoard?.name || "";
                // board_type/form_type/read_permission/available_tags를 함께 채워 수정 모드에서도 폼과 태그가 올바르게 뜬다.
                setSelectedBoard({
                    id: boardId,
                    name: boardName,
                    board_type: src.board?.board_type ?? fullBoard?.board_type,
                    form_type: src.board?.form_type ?? fullBoard?.form_type,
                    read_permission: src.board?.read_permission ?? src.board?.read_scope ?? fullBoard?.read_permission,
                    available_tags: src.board?.available_tags ?? fullBoard?.available_tags,
                } as Board);

                const attachmentPaths = Array.isArray(src.attachment_paths) ? src.attachment_paths : [];
                const normalizedExisting = attachmentPaths.map((att: any, idx: number) => {
                    if (typeof att === "string") {
                        const filename = att.split("/").pop() || `file_${idx}`;
                        return {
                            filename,
                            url: att,
                            sizeBytes: undefined,
                            path: extractKeyFromUrl(att, `error_${idx}`),
                        };
                    }
                    const explicitPath = typeof att?.path === "string"
                        ? att.path
                        : typeof att?.key === "string"
                            ? att.key
                            : undefined;
                    return {
                        filename: att?.name || `file_${idx}`,
                        url: att?.url || "",
                        sizeBytes: att?.size,
                        path: extractKeyFromUrl(att?.url || "", `error_${idx}`, explicitPath),
                    };
                });

                setAttachments(normalizedExisting.map((att: { path: string; filename: string }) => ({
                    path: att.path,
                    name: att.filename,
                })));

                setExistingAttachments(normalizedExisting);
                setEditLoadVersion(v => v + 1);
            } catch {
                if (cancelled) return;
                showAlert({
                    message: "게시글 정보를 불러오지 못했습니다.",
                    type: 'error',
                    onClose: () => navigate(-1)
                });
            }
        })();
        return () => { cancelled = true; };
    }, [isEdit, postId, accessToken, user?.email, user?.is_staff, navigate, category, BOARD_LIST, showAlert]);

    // 첨부파일 업로드
    const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const selected = e.target.files;
        if (!selected) return;

        let remaining = remainingSlots;
        if (remaining <= 0) {
            showAlert({ message: `첨부는 최대 ${MAX_FILES}개까지 가능합니다.`, type: 'warning' });
            if (fileInputRef.current) fileInputRef.current.value = "";
            return;
        }

        // 파일을 고른 시점의 계정. 여러 파일을 올리는 동안 계정이 바뀌면 멈춘다
        const pickSessionId = currentSessionId();
        const candidates = Array.from(selected);
        const willProcess = candidates.slice(0, remaining);
        let overSize = false, blockedFile = false;

        for (const file of willProcess) {
            const ext = file.name.split(".").pop()?.toLowerCase() || "";
            if (BLOCKED_EXTENSIONS.includes(ext)) { blockedFile = true; continue; }
            if (file.size > MAX_UPLOAD_BYTES) { overSize = true; continue; }
            if (isPhotoBoard && !(file.type.startsWith("image/") || isImageByName(file.name))) {
                blockedFile = true;
                continue;
            }
            if (!accessToken) { 
                showAlert({
                    message: "로그인이 필요합니다.",
                    type: 'warning',
                    onClose: () => navigate("/signin")
                }); 
                return; 
            }

            try {
                const res = await uploadAttachment(file);
                // 올리는 동안 계정이 바뀌었으면(성공, 실패 모두) 이 글에 넣지 않고 남은 파일도 멈춘다
                if (currentSessionId() !== pickSessionId) {
                    showAlert({ message: SESSION_CHANGED_MESSAGE, type: 'warning' });
                    break;
                }
                if (res.message || !res.path) {
                    showAlert({ message: `"${file.name}" 업로드 실패: ${res.message || '알 수 없는 오류'}`, type: 'error' });
                    continue;
                }

                const previewUrl = file.type.startsWith("image/") ? URL.createObjectURL(file) : "";
                setFiles(prev => [...prev, { file, url: previewUrl, id: Date.now(), path: res.path }]);
                setAttachments(prev => [...prev, { path: res.path, name: res.name }]);
                uploadedPathsRef.current.add(res.path);
                remaining--;
                if (remaining <= 0) break;
            } catch {
                showAlert({ message: `"${file.name}" 업로드 실패`, type: 'error' });
            }
        }

        if (blockedFile) {
            showAlert({
                message: isPhotoBoard
                    ? "사진첩에는 이미지 파일만 업로드할 수 있습니다."
                    : "jsp, php, asp, cgi 확장자 파일은 첨부할 수 없습니다.",
                type: 'warning'
            });
        }
        if (overSize) showAlert({ message: UPLOAD_MESSAGES.fileTooLarge, type: 'warning' });
        if (candidates.length > willProcess.length) {
            showAlert({ message: `최대 ${maxFiles}개까지 가능해서 ${candidates.length - willProcess.length}개는 제외되었습니다.`, type: 'info' });
        }
        if (fileInputRef.current) fileInputRef.current.value = "";
    };

    const handleRemoveFile = async (idx: number) => {
        const fileToRemove = files[idx];
        if (!fileToRemove) return;

        if (fileToRemove.url?.startsWith('blob:')) URL.revokeObjectURL(fileToRemove.url);
        setFiles(prev => prev.filter((_, i) => i !== idx));

        if (fileToRemove.path) {
            setAttachments(prev => prev.filter(att => att.path !== fileToRemove.path));
            if (accessToken && uploadedPathsRef.current.has(fileToRemove.path)) {
                deleteUploadedFile(fileToRemove.path).catch(() => {});
                uploadedPathsRef.current.delete(fileToRemove.path);
            }
        }
    };

    const handleRemoveExistingAttachment = (pathToRemove: string) => {
        setAttachments(prev => prev.filter(att => att.path !== pathToRemove));
    };

    // 유효성 검사
    const validateForm = (): boolean => {
        if (!title.trim()) { showAlert({ message: "제목을 입력하세요.", type: 'warning' }); return false; }

        if (isPhotoBoard) {
            if (attachments.length === 0) {
                showAlert({ message: "사진을 최소 1장 이상 업로드하세요.", type: 'warning' });
                return false;
            }
            if (attachments.some((att) => !isImageByName(att.name || att.path))) {
                showAlert({ message: "사진첩에는 이미지 파일만 업로드할 수 있습니다.", type: 'warning' });
                return false;
            }
            if (content.trim()) {
                showAlert({ message: "사진첩 게시판은 본문을 작성할 수 없습니다.", type: 'warning' });
                return false;
            }
            return true;
        }

        if (attachments.length > MAX_FILES) {
            showAlert({ message: `첨부는 최대 ${MAX_FILES}개까지 가능합니다.`, type: 'warning' });
            return false;
        }

        if (isAbsenceBoard) {
            if (/\| \*\*결석 날짜\*\* \|\s*\|/.test(content)) { showAlert({ message: "결석 날짜를 입력하세요.", type: 'warning' }); return false; }
            if (/\| \*\*결석 사유\*\* \|\s*(<br \/>)?\s*\|/.test(content)) { showAlert({ message: "결석 사유를 입력하세요.", type: 'warning' }); return false; }
        } else if (isFeedbackBoard) {
            if (/\| \*\*상세 내용\*\* \|\s*(<br \/>)?\s*\|/.test(content)) { showAlert({ message: "상세 내용을 입력하세요.", type: 'warning' }); return false; }
        } 
        
        else if (isStudyBoard) {
        // "소모임 이름"이나 "소모임장 소개"가 비어있는지 정규식으로 체크
        if (/\| \*\*소모임 이름\*\* \|\s*\|/.test(content)) { showAlert({ message: "소모임 이름을 입력하세요.", type: 'warning' }); return false; }
        if (/\| \*\*소모임장 소개\*\* \|\s*(<br \/>)?\s*\|/.test(content)) { showAlert({ message: "소모임장 소개를 입력하세요.", type: 'warning' }); return false; }
        }
        
        else if (!content.trim()) {
            showAlert({ message: "본문을 입력하세요.", type: 'warning' }); return false;
        }
        return true;
    };

    // 미사용 파일 정리
    const cleanupUnusedFiles = () => {
        if (uploadedPathsRef.current.size === 0 || !accessToken) return;

        const usedKeys = new Set<string>();
        // media-key:// 키 형식과 퍼블릭/CDN URL 형식(cdn.jbig.co.kr 등) 모두 매칭
        Array.from(
            content.matchAll(/(?:media-key:\/\/|https?:\/\/[^\s)]+?\/)(uploads\/[^\s)]+)/g)
        ).forEach(m => usedKeys.add(m[1]));
        attachments.forEach(a => usedKeys.add(a.path));

        uploadedPathsRef.current.forEach(path => {
            if (!usedKeys.has(path)) {
                deleteUploadedFile(path).catch(() => {});
                uploadedPathsRef.current.delete(path);
            }
        });
    };

    const handleSubmit = async (e?: React.FormEvent) => {
        e?.preventDefault();
        if (submitting || inFlightRef.current) return;

        if (!accessToken) { 
            signOutLocal(); 
            showAlert({
                message: "로그인이 필요합니다.",
                type: 'warning',
                onClose: () => navigate("/signin")
            }); 
            return; 
        }
        if (!activeBoard && !isEdit) {
            showAlert({
                message: "게시판을 선택하세요.",
                type: 'warning',
                onClose: () => boardSelectRef.current?.focus(),
            });
            return;
        }
        if (!validateForm()) { return; }

        inFlightRef.current = true;
        setSubmitting(true);

        try {
            cleanupUnusedFiles();

            if (isEdit && postIdNumber) {
                await modifyPost(postIdNumber, {
                    title, content_md: content, attachment_paths: attachments,
                    ...(activeBoard ? { board_id: activeBoard.id } : {}),
                    ...(hasTags ? { tag: selectedTag } : {}),
                    is_anonymous: !showRealName,
                });

                // 게시글 수정이 성공했으므로 커밋된 첨부·본문 파일의 임시 업로드 소유권을 해제한다.
                // 이후 updateRecruitment가 실패해 에디터에 남더라도 저장된 게시글의 파일을 삭제하지 않는다.
                const committedKeys = new Set<string>(attachments.map((att) => att.path));
                uploadedPathsRef.current.forEach((path) => {
                    if (committedKeys.has(path) || content.includes(path)) {
                        uploadedPathsRef.current.delete(path);
                    }
                });

                if (isRecruitmentTag && recruitmentData) {
                    await updateRecruitment(postIdNumber, {
                        recruitment_type: recruitmentData.recruitment_type,
                        max_members: recruitmentData.max_members,
                        deadline: recruitmentData.deadline ? recruitmentData.deadline + 'T23:59:59+09:00' : null,
                        required_skills: recruitmentData.required_skills,
                        contact_info: recruitmentData.contact_info,
                        show_applicants: recruitmentData.show_applicants,
                    });
                }
                savedRef.current = true;
                navigate(`/board/${activeBoard?.id ?? Number(category)}/${postIdNumber}`);
                return;
            }

            const postPayload: any = { title, content_md: content, attachment_paths: attachments, is_anonymous: !showRealName };
            if (hasTags && selectedTag) postPayload.tag = selectedTag;
            if (isRecruitmentTag && recruitmentData) {
                postPayload.recruitment = {
                    recruitment_type: recruitmentData.recruitment_type,
                    max_members: recruitmentData.max_members,
                    deadline: recruitmentData.deadline ? recruitmentData.deadline + 'T23:59:59+09:00' : null,
                    required_skills: recruitmentData.required_skills,
                    contact_info: recruitmentData.contact_info,
                    show_applicants: recruitmentData.show_applicants,
                };
            }
            const submitSessionId = currentSessionId();
            await createPost(activeBoard!.id, postPayload);
            // 게시글 등록 성공 시 DB 임시저장 삭제(등록하는 동안 계정이 바뀌었으면 지금 계정의 초안은 두고)
            if (canUseDraft && currentSessionId() === submitSessionId) {
                await deleteDraft().catch(() => {});
            }
            savedRef.current = true;
            navigate(`/board/${activeBoard!.id}`);
        } catch (err) {
            showAlert({ message: err instanceof Error ? err.message : "저장 중 오류가 발생했습니다.", type: 'error' });
        } finally {
            setSubmitting(false);
            inFlightRef.current = false;
        }
    };

    const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (file) {
            if (!file.type.startsWith('image/')) showAlert({ message: '이미지 파일만 삽입할 수 있습니다.', type: 'warning' });
            else await uploadInlineImage(file);
        }
        if (imageInputRef.current) imageInputRef.current.value = "";
    };

    const handlePaste = async (e: React.ClipboardEvent) => {
        const items = e.clipboardData?.items;
        if (!items) return;
        for (let i = 0; i < items.length; i++) {
            if (items[i].type.startsWith('image/')) {
                e.preventDefault();
                const file = items[i].getAsFile();
                if (file) await uploadInlineImage(file);
                return;
            }
        }
    };

    // MDEditor 커맨드
    const addImageCommand: ICommand = {
        name: 'add-image', keyCommand: 'add-image',
        buttonProps: { 'aria-label': 'Add image' },
        icon: <svg width="12" height="12" viewBox="0 0 20 20"><path fill="currentColor" d="M19 2H1c-.55 0-1 .45-1 1v14c0 .55.45 1 1 1h18c.55 0 1-.45 1-1V3c0-.55-.45-1-1-1zM6 5c1.1 0 2 .9 2 2s-.9 2-2 2-2-.9-2-2 .9-2 2-2zm12 11H2v-3l4-3 4 3 6-5 2 2v6z"/></svg>,
        execute: () => imageInputRef.current?.click()
    };

    const createAlignCommand = (name: string, align: string, pathD: string): ICommand => ({
        name, keyCommand: name,
        buttonProps: { 'aria-label': name },
        icon: <svg width="12" height="12" viewBox="0 0 20 20"><path fill="currentColor" d={pathD}/></svg>,
        execute: (state, api) => {
            api.replaceSelection(`<div style="text-align: ${align}">\n\n${state?.selectedText || '텍스트를 입력하세요'}\n\n</div>`);
        }
    });

    const alignLeftCommand = createAlignCommand('align-left', 'left', 'M2 3h16v2H2V3zm0 4h10v2H2V7zm0 4h16v2H2v-2zm0 4h10v2H2v-2z');
    const alignCenterCommand = createAlignCommand('align-center', 'center', 'M2 3h16v2H2V3zm3 4h10v2H5V7zm-3 4h16v2H2v-2zm3 4h10v2H5v-2z');
    const alignRightCommand = createAlignCommand('align-right', 'right', 'M2 3h16v2H2V3zm6 4h10v2H8V7zm-6 4h16v2H2v-2zm6 4h10v2H8v-2z');

    const textColorCommand: ICommand = {
        name: 'text-color', keyCommand: 'text-color',
        buttonProps: { 'aria-label': 'Text color' },
        icon: <svg width="12" height="12" viewBox="0 0 20 20"><path fill="currentColor" d="M10 2L3 18h3l1.5-4h5l1.5 4h3L10 2zm0 4.5L12.5 12h-5L10 6.5z"/><rect x="2" y="16" width="16" height="2" fill="red"/></svg>,
        execute: (state, api) => {
            const color = prompt('색상 코드를 입력하세요 (예: #FF0000, red):', '#FF0000');
            if (color) api.replaceSelection(`<span style="color: ${color}">${state?.selectedText || '색상을 변경할 텍스트'}</span>`);
        }
    };

    return (
        <form className="postwrite-form" onSubmit={handleSubmit}>
            {(!isAbsenceBoard || isFromAllPosts) && (
                <div className="postwrite-row">
                    <label htmlFor="postwrite-board-select">게시판</label>
                    <select ref={boardSelectRef} id="postwrite-board-select" className="board-select" value={activeBoard?.id ?? ""}
                        onChange={(e) => {
                            const nextBoard = filteredBoardList.find((b) => b.id === Number(e.target.value)) || null;
                            if (!nextBoard || nextBoard.id === activeBoard?.id) return;
                            const applyBoardSelection = (clearContent: boolean) => {
                                if (clearContent) setContent("");
                                setSelectedBoard(nextBoard);
                                setSelectedTag("");
                                setRecruitmentData(null);
                            };
                            const currentKind = isRecruitmentTag ? "recruitment" : formKindOf(activeBoard);
                            const nextKind = formKindOf(nextBoard);
                            if (currentKind === nextKind || !content.trim()) {
                                applyBoardSelection(false);
                                return;
                            }
                            showConfirm({
                                message: "게시판 작성 양식이 달라 작성 중인 본문이 초기화됩니다. 게시판을 변경할까요?",
                                onConfirm: () => applyBoardSelection(true),
                            });
                        }}>
                        <option value="" disabled hidden>게시판 선택</option>
                        {filteredBoardList.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </select>
                </div>
            )}

            {boardVisibilityNotice && (
                <div className="postwrite-visibility-notice">
                    {boardVisibilityNotice}
                </div>
            )}

            {hasTags && (
                <div className="postwrite-row">
                    <label>글 태그</label>
                    <div className="postwrite-tag-group">
                        <button type="button"
                            className={`pagination-btn ${selectedTag === '' ? 'active' : ''}`}
                            onClick={() => { setSelectedTag(''); setRecruitmentData(null); }}>
                            일반
                        </button>
                        {boardTags.map(tag => (
                            <button key={tag} type="button"
                                className={`pagination-btn ${selectedTag === tag ? 'active' : ''}`}
                                onClick={() => setSelectedTag(tag)}>
                                {tag}
                            </button>
                        ))}
                    </div>
                </div>
            )}

            <div className="postwrite-row">
                <label className="postwrite-label-bold">제목</label>
                <input className="postwrite-title-input" type="text" value={title} onChange={e => setTitle(e.target.value)}
                    maxLength={120} required
                    placeholder={
                        isPhotoBoard
                            ? "사진 제목을 입력하세요"
                            : isAbsenceBoard
                                ? "[X주차] 결석사유서 OOO"
                                : isFeedbackBoard
                                    ? "에러/피드백 제보 제목을 입력하세요"
                                    : "제목을 입력하세요"
                    } />
            </div>

            <div className="postwrite-row">
                <label className="postwrite-label-bold">본문</label>
                {isPhotoBoard ? (
                    <div className="postwrite-photo-hint">
                        사진첩은 제목과 사진만 등록됩니다. 본문은 작성되지 않습니다.
                    </div>
                ) : isRecruitmentTag ? (
                    <RecruitmentForm
                        key={isEdit ? `edit-${postId}-${editLoadVersion}` : 'create'}
                        setContent={setContent}
                        initialContent={content}
                        setRecruitmentData={setRecruitmentData}
                        initialRecruitmentData={recruitmentData}
                    />
                ) : isAbsenceBoard ? (
                    <AbsenceForm setContent={setContent} initialContent={content} />
                ) : isFeedbackBoard ? (
                    <FeedbackForm setContent={setContent} initialContent={content} />
                ) : isStudyBoard ? (
                    <StudyForm setContent={setContent} initialContent={content} />
                ) : (
                    <div className="content-body" onPaste={handlePaste}>
                        <MDEditor
                            ref={editorRef}
                            value={content}
                            enableScroll={false} //스크롤 동기화 해제
                            onChange={(v, event) => {
                                setContent(v || "");
                                // 커서 위치 업데이트
                                if (event) {
                                    const target = event.target as unknown as HTMLTextAreaElement;
                                    if (target?.selectionStart !== undefined) {
                                        cursorPosRef.current = target.selectionStart;
                                    }
                                }
                            }}
                            textareaProps={{
                                onBlur: (e: React.FocusEvent<HTMLTextAreaElement>) => {
                                    // blur 시에도 커서 위치 저장
                                    const target = e.target;
                                    if (target?.selectionStart !== undefined) {
                                        cursorPosRef.current = target.selectionStart;
                                    }
                                },
                                onClick: (e: React.MouseEvent<HTMLTextAreaElement>) => {
                                    // 클릭 시에도 커서 위치 업데이트
                                    const target = e.target as HTMLTextAreaElement;
                                    if (target?.selectionStart !== undefined) {
                                        cursorPosRef.current = target.selectionStart;
                                    }
                                },
                                onKeyUp: (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
                                    // 키보드 입력 후에도 커서 위치 업데이트
                                    const target = e.target as HTMLTextAreaElement;
                                    if (target?.selectionStart !== undefined) {
                                        cursorPosRef.current = target.selectionStart;
                                    }
                                },
                                onSelect: (e: React.SyntheticEvent<HTMLTextAreaElement>) => {
                                    // 마우스 드래그 선택, 방향키 이동 등 모든 커서 변경 시 업데이트
                                    const target = e.target as HTMLTextAreaElement;
                                    if (target?.selectionStart !== undefined) {
                                        cursorPosRef.current = target.selectionStart;
                                    }
                                },
                            }}
                            data-color-mode={resolvedColorMode} height={400} preview="edit"
                            previewOptions={{
                                remarkPlugins: [remarkMath], rehypePlugins: [safeSanitizePlugin, rehypeKatex],
                                components: {
                                    img: ({ src, alt, ...props }) => {
                                        let imageSrc = src;
                                        if (src?.startsWith('media-key://')) {
                                            const blobUrl = imageUrlMapRef.current.get(src.replace('media-key://', ''));
                                            if (blobUrl) imageSrc = blobUrl;
                                        }
                                        return <img loading="lazy" decoding="async" src={imageSrc} alt={alt} {...props} className="postwrite-preview-img" />;
                                    },
                                },
                            }}
                            commands={[
                                commands.bold, commands.italic, commands.strikethrough, commands.hr, commands.divider,
                                commands.title, commands.link, addImageCommand, commands.divider,
                                commands.quote, commands.code, commands.codeBlock, commands.divider,
                                commands.unorderedListCommand, commands.orderedListCommand, commands.checkedListCommand, commands.divider,
                                alignLeftCommand, alignCenterCommand, alignRightCommand, textColorCommand,
                            ]}
                        />
                        <input type="file" ref={imageInputRef} accept=".png,.jpg,.jpeg,.gif,.webp,.bmp" className="postwrite-hidden-input" onChange={handleImageUpload} />
                    </div>
                )}
            </div>

            <div className="postwrite-row">
                <label className="postwrite-checkbox-label">
                    <input
                        type="checkbox"
                        checked={showRealName}
                        onChange={(e) => setShowRealName(e.target.checked)}
                    />
                    <span>비회원에게도 실명이 표시돼요</span>
                    <span className="postwrite-checkbox-hint">
                        (체크 안 하면 회원에게만 실명이 보입니다)
                    </span>
                </label>
            </div>

            {isPhotoBoard ? (
                <div className="postwrite-row">
                    <label className="attachments-top">사진</label>
                    <div className="photo-upload-panel">
                        <Button
                            type="button"
                            variant="default"
                            onClick={() => fileInputRef.current?.click()}
                            disabled={remainingSlots === 0}
                        >
                            사진 선택
                        </Button>
                        <input
                            type="file"
                            ref={fileInputRef}
                            multiple
                            accept=".png,.jpg,.jpeg,.gif,.webp,.bmp"
                            disabled={remainingSlots === 0}
                            onChange={handleFileChange}
                            className="postwrite-hidden-input"
                        />
                        <div className="postwrite-img-hint">
                            (최대 {maxFiles}장, 파일당 {MAX_UPLOAD_MB}MB 제한)
                        </div>
                        <div className="photo-grid">
                            {existingAttachments.filter(a => attachments.some(att => att.path === a.path)).map((a) => (
                                <div className="photo-card" key={`ex-${a.path}`}>
                                    <img loading="lazy" decoding="async" src={a.url} alt={a.filename} className="photo-card-image" />
                                    <button type="button" className="photo-card-remove" onClick={() => handleRemoveExistingAttachment(a.path)}>
                                        삭제
                                    </button>
                                </div>
                            ))}
                            {files.map((item, idx) => (
                                <div className="photo-card" key={`new-${idx}`}>
                                    <img loading="lazy" decoding="async" src={item.url} alt={item.file.name} className="photo-card-image" />
                                    <button type="button" className="photo-card-remove" onClick={() => handleRemoveFile(idx)}>
                                        삭제
                                    </button>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            ) : (
                <div className="postwrite-row">
                    <label className="attachments-top">첨부 파일</label>
                    <input
                        type="file"
                        ref={fileInputRef}
                        multiple
                        disabled={remainingSlots === 0}
                        onChange={handleFileChange}
                        className="postwrite-file-input"
                    />
                    <div className="postwrite-files">
                        {existingAttachments.filter(a => attachments.some(att => att.path === a.path)).map((a) => (
                            <div className="postwrite-file-preview" key={`ex-${a.path}`}>
                                {isImageFileName(a.filename)
                                    ? <img loading="lazy" decoding="async" src={a.url} alt={a.filename} className="postwrite-file-thumb" />
                                    : <span className="postwrite-file-icon" aria-hidden="true">📄</span>}
                                <span className="file-name">{a.filename}</span>
                                {a.sizeBytes && <span className="file-size">({formatBytes(a.sizeBytes)})</span>}
                                <Button type="button" size="small" variant="danger" onClick={() => handleRemoveExistingAttachment(a.path)}>삭제</Button>
                            </div>
                        ))}
                        {files.map((item, idx) => (
                            <div className="postwrite-file-preview" key={`new-${idx}`}>
                                {item.url ? <img loading="lazy" decoding="async" src={item.url} alt="미리보기" className="postwrite-file-thumb" />
                                    : <span className="postwrite-file-icon" aria-hidden="true">📄</span>}
                                <span className="file-name">{item.file.name}</span>
                                <span className="file-size">({(item.file.size / 1024 / 1024).toFixed(2)} MB)</span>
                                <Button type="button" size="small" variant="danger" onClick={() => handleRemoveFile(idx)}>삭제</Button>
                            </div>
                        ))}
                    </div>
                    <div className="postwrite-img-hint">(최대 {maxFiles}개, 파일당 {MAX_UPLOAD_MB}MB 제한)</div>
                </div>
            )}

            <div className="postwrite-submit-row">
                <Button className="postwrite-submit" variant="primary" size="large" type="submit" disabled={submitting} aria-busy={submitting}>
                    {isEdit ? "수정하기" : "등록하기"}
                </Button>
            </div>
        </form>
    );
};

export default PostWrite;
