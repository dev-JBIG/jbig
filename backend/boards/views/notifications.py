"""알림: 만들기, 목록, 안 읽은 개수, 읽음 처리, Web Push 구독"""
from django.shortcuts import get_object_or_404
from drf_spectacular.utils import extend_schema, extend_schema_view
from rest_framework import generics, status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView
from ..models import Notification, Post, PushSubscription
from ..serializers import NotificationSerializer
from ..webpush import (
    dispatch_push_for_notifications,
    get_vapid_credentials,
    validate_push_endpoint,
    validate_subscription_keys,
)


def create_notification(recipient, actor, notification_type, post, comment=None):
    """알림을 생성하고 Web Push를 발송합니다. 본인에게는 알림을 보내지 않습니다."""
    if recipient == actor:
        return None
    notification = Notification.objects.create(
        recipient=recipient,
        actor=actor,
        notification_type=notification_type,
        post=post,
        comment=comment
    )
    dispatch_push_for_notifications([notification])
    return notification


def visible_notifications(user):
    """받는 사람의 알림 중 연결된 글을 지금도 읽을 수 있는 것만.
    글의 공개 범위가 바뀐 뒤 예전 알림으로 제목이 보이는 것을 막는다."""
    readable = Post.objects.readable_for_user(user).values('id')
    return Notification.objects.filter(recipient=user, post__in=readable)


@extend_schema(tags=['알림'])
@extend_schema_view(
    get=extend_schema(
        summary="알림 목록 조회",
        description="로그인한 사용자의 알림 목록을 조회합니다.",
    )
)
class NotificationListAPIView(generics.ListAPIView):
    serializer_class = NotificationSerializer
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        return (
            visible_notifications(self.request.user)
            .select_related('actor', 'post', 'post__board', 'comment')
            .order_by('-created_at')[:50]
        )


@extend_schema(tags=['알림'])
class NotificationUnreadCountAPIView(APIView):
    """읽지 않은 알림 개수를 반환합니다."""
    permission_classes = [IsAuthenticated]

    @extend_schema(
        summary="읽지 않은 알림 개수",
        description="로그인한 사용자의 읽지 않은 알림 개수를 반환합니다.",
    )
    def get(self, request):
        count = visible_notifications(request.user).filter(is_read=False).count()
        return Response({'unread_count': count})


@extend_schema(tags=['알림'])
class NotificationMarkReadAPIView(APIView):
    """알림을 읽음으로 표시합니다."""
    permission_classes = [IsAuthenticated]

    @extend_schema(
        summary="알림 읽음 처리",
        description="특정 알림 또는 전체 알림을 읽음으로 표시합니다.",
    )
    def post(self, request, notification_id=None):
        if notification_id:
            # 특정 알림 읽음 처리
            notification = get_object_or_404(
                Notification, id=notification_id, recipient=request.user
            )
            notification.is_read = True
            notification.save()
        else:
            # 전체 알림 읽음 처리
            Notification.objects.filter(recipient=request.user, is_read=False).update(is_read=True)
        return Response({'success': True})


@extend_schema(tags=['알림'])
class WebPushVapidPublicKeyAPIView(APIView):
    """Web Push 구독용 VAPID 공개키를 반환합니다."""
    permission_classes = [IsAuthenticated]

    @extend_schema(
        summary="Web Push VAPID 공개키 조회",
        description="브라우저 PushManager.subscribe()에 사용할 VAPID 공개키를 반환합니다.",
    )
    def get(self, request):
        _, public_key, _ = get_vapid_credentials()
        return Response({'public_key': public_key})


@extend_schema(tags=['알림'])
class WebPushSubscribeAPIView(APIView):
    """로그인한 사용자의 Web Push 구독을 등록·갱신합니다."""
    permission_classes = [IsAuthenticated]

    @extend_schema(
        summary="Web Push 구독 등록",
        description="브라우저/모바일 PWA PushSubscription을 저장합니다.",
    )
    def post(self, request):
        endpoint = (request.data.get('endpoint') or '').strip()
        keys = request.data.get('keys') if isinstance(request.data.get('keys'), dict) else {}
        p256dh = (keys.get('p256dh') or request.data.get('p256dh') or '').strip()
        auth = (keys.get('auth') or request.data.get('auth') or '').strip()

        if not validate_push_endpoint(endpoint):
            return Response(
                {'error': '유효하지 않은 푸시 엔드포인트입니다.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if not validate_subscription_keys(p256dh, auth):
            return Response(
                {'error': '유효하지 않은 푸시 암호화 키입니다.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        user_agent = (request.META.get('HTTP_USER_AGENT') or '')[:300]
        PushSubscription.objects.update_or_create(
            endpoint=endpoint,
            defaults={
                'user': request.user,
                'p256dh': p256dh,
                'auth': auth,
                'user_agent': user_agent,
            },
        )
        return Response({'success': True}, status=status.HTTP_201_CREATED)


@extend_schema(tags=['알림'])
class WebPushUnsubscribeAPIView(APIView):
    """로그인한 사용자의 Web Push 구독을 해제합니다."""
    permission_classes = [IsAuthenticated]

    @extend_schema(
        summary="Web Push 구독 해제",
        description="특정 엔드포인트의 Web Push 구독을 삭제합니다.",
    )
    def post(self, request):
        endpoint = (request.data.get('endpoint') or '').strip()
        if not endpoint:
            return Response(
                {'error': 'endpoint가 필요합니다.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        deleted, _ = PushSubscription.objects.filter(
            user=request.user,
            endpoint=endpoint,
        ).delete()
        return Response({'success': True, 'deleted': deleted})
