"""RFC 8291 (aes128gcm) + RFC 8292 (VAPID ES256) Web Push 발송 모듈.

추가 외부 패키지 없이 기존 requirements(cryptography, PyJWT, requests)만 사용한다.
"""
from __future__ import annotations

import base64
import ipaddress
import json
import logging
import os
import socket
import struct
import sys
import threading
import time
from urllib.parse import urlparse

import jwt
import requests
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from django.db import IntegrityError, close_old_connections, transaction

from .models import Notification, Post, PushSubscription, WebPushConfig

logger = logging.getLogger(__name__)

DEFAULT_VAPID_SUBJECT = 'mailto:admin@jbig.co.kr'
PUSH_TIMEOUT_SECONDS = 8
MAX_PUSH_TTL_SECONDS = 86400
_RECORD_SIZE = 4096


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b'=').decode('ascii')


def _b64url_decode(data: str) -> bytes:
    cleaned = data.strip()
    padding = '=' * ((4 - len(cleaned) % 4) % 4)
    return base64.urlsafe_b64decode(cleaned + padding)


def generate_vapid_keypair() -> tuple[str, str]:
    """새 EC P-256 VAPID 키 쌍을 생성해 (private_key_pem, public_key_b64url)을 반환한다."""
    private_key = ec.generate_private_key(ec.SECP256R1())
    private_pem = private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    ).decode('ascii')
    public_bytes = private_key.public_key().public_bytes(
        encoding=serialization.Encoding.X962,
        format=serialization.PublicFormat.UncompressedPoint,
    )
    return private_pem, _b64url_encode(public_bytes)


def get_vapid_credentials() -> tuple[str, str, str]:
    """(private_key_pem, public_key_b64url, subject)를 반환한다.

    1순위: 환경변수 VAPID_PRIVATE_KEY / VAPID_PUBLIC_KEY (/ VAPID_SUBJECT)
    2순위: DB 싱글톤 WebPushConfig (최초 호출 시 자동 생성)
    """
    env_priv = os.getenv('VAPID_PRIVATE_KEY', '').strip()
    env_pub = os.getenv('VAPID_PUBLIC_KEY', '').strip()
    env_sub = os.getenv('VAPID_SUBJECT', '').strip() or DEFAULT_VAPID_SUBJECT
    if env_priv and env_pub:
        return env_priv.replace('\\n', '\n'), env_pub, env_sub

    cfg = WebPushConfig.objects.filter(singleton_key=1).first()
    if cfg:
        return cfg.private_key_pem, cfg.public_key, cfg.subject or env_sub

    priv_pem, pub_b64 = generate_vapid_keypair()
    try:
        cfg = WebPushConfig.objects.create(
            singleton_key=1,
            private_key_pem=priv_pem,
            public_key=pub_b64,
            subject=env_sub,
        )
        return cfg.private_key_pem, cfg.public_key, cfg.subject
    except IntegrityError:
        cfg = WebPushConfig.objects.get(singleton_key=1)
        return cfg.private_key_pem, cfg.public_key, cfg.subject


def validate_push_endpoint(endpoint: str, *, resolve_dns: bool = False) -> bool:
    """SSRF 방어를 위해 공개 HTTPS 푸시 엔드포인트만 허용한다."""
    if not endpoint or len(endpoint) > 1000:
        return False
    try:
        parsed = urlparse(endpoint)
    except ValueError:
        return False
    if parsed.scheme != 'https' or not parsed.hostname:
        return False
    if parsed.username or parsed.password:
        return False
    host = parsed.hostname.lower()
    if host in {'localhost', 'localhost.localdomain'} or host.endswith(('.local', '.internal')):
        return False

    try:
        ip = ipaddress.ip_address(host)
        return ip.is_global
    except ValueError:
        pass

    if resolve_dns:
        try:
            infos = socket.getaddrinfo(host, parsed.port or 443, type=socket.SOCK_STREAM)
        except OSError:
            return False
        if not infos:
            return False
        for info in infos:
            ip_str = info[4][0]
            try:
                if not ipaddress.ip_address(ip_str).is_global:
                    return False
            except ValueError:
                return False
    return True


def validate_subscription_keys(p256dh: str, auth: str) -> bool:
    """클라이언트 구독 키(p256dh=65B uncompressed P-256, auth=16B) 형식을 검증한다."""
    try:
        pub_bytes = _b64url_decode(p256dh)
        auth_bytes = _b64url_decode(auth)
    except Exception:
        return False
    if len(pub_bytes) != 65 or pub_bytes[0] != 0x04 or len(auth_bytes) != 16:
        return False
    try:
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), pub_bytes)
    except ValueError:
        return False
    return True


def encrypt_webpush_payload(plaintext: bytes, p256dh: str, auth: str) -> bytes:
    """RFC 8291 (aes128gcm) 규격으로 Web Push 페이로드를 암호화한다."""
    ua_public_bytes = _b64url_decode(p256dh)
    auth_secret = _b64url_decode(auth)
    ua_public = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), ua_public_bytes)

    as_private = ec.generate_private_key(ec.SECP256R1())
    as_public_bytes = as_private.public_key().public_bytes(
        encoding=serialization.Encoding.X962,
        format=serialization.PublicFormat.UncompressedPoint,
    )

    ecdh_secret = as_private.exchange(ec.ECDH(), ua_public)
    key_info = b'WebPush: info\x00' + ua_public_bytes + as_public_bytes
    ikm = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=auth_secret,
        info=key_info,
    ).derive(ecdh_secret)

    salt = os.urandom(16)
    cek = HKDF(
        algorithm=hashes.SHA256(),
        length=16,
        salt=salt,
        info=b'Content-Encoding: aes128gcm\x00',
    ).derive(ikm)
    nonce = HKDF(
        algorithm=hashes.SHA256(),
        length=12,
        salt=salt,
        info=b'Content-Encoding: nonce\x00',
    ).derive(ikm)

    ciphertext = AESGCM(cek).encrypt(nonce, plaintext + b'\x02', None)
    header = salt + struct.pack('!I', _RECORD_SIZE) + bytes([len(as_public_bytes)]) + as_public_bytes
    return header + ciphertext


def build_vapid_authorization(endpoint: str, private_key_pem: str, public_key_b64: str, subject: str) -> str:
    """RFC 8292 VAPID Authorization 헤더 문자열을 생성한다."""
    parsed = urlparse(endpoint)
    audience = f'{parsed.scheme}://{parsed.netloc}'
    token = jwt.encode(
        {
            'aud': audience,
            'exp': int(time.time()) + 12 * 3600,
            'sub': subject,
        },
        private_key_pem,
        algorithm='ES256',
    )
    if isinstance(token, bytes):
        token = token.decode('ascii')
    return f'vapid t={token}, k={public_key_b64}'


def build_notification_push_payload(notification: Notification) -> dict:
    """Notification 모델 인스턴스를 푸시 알림 JSON 페이로드로 변환한다."""
    if notification.actor:
        # 기수는 비어 있을 수 있다(운영진이 만든 계정 등)
        prefix = f'{notification.actor.semester}기 ' if notification.actor.semester else ''
        actor_label = f'{prefix}{notification.actor.username}'
    else:
        actor_label = '익명'

    ntype = notification.notification_type
    NT = Notification.NotificationType
    if ntype == NT.COMMENT:
        body = f'{actor_label}님이 회원님의 글에 댓글을 남겼습니다.'
    elif ntype == NT.REPLY:
        body = f'{actor_label}님이 회원님의 댓글에 답글을 남겼습니다.'
    elif ntype == NT.LIKE:
        body = f'{actor_label}님이 회원님의 글을 좋아합니다.'
    elif ntype == NT.COMMENT_LIKE:
        body = f'{actor_label}님이 회원님의 댓글을 좋아합니다.'
    elif ntype == NT.APPLICATION_RECEIVED:
        body = f'{actor_label}님이 회원님의 모집에 지원했습니다.'
    elif ntype == NT.APPLICATION_ACCEPTED:
        body = '모집에 합류가 확정되었습니다!'
    elif ntype == NT.APPLICATION_REJECTED:
        body = '모집에 선발되지 않았습니다.'
    elif ntype == NT.RECRUITMENT_CLOSED:
        body = '지원하신 모집이 마감되었습니다.'
    else:
        body = '새로운 알림이 도착했습니다.'

    post = notification.post
    title = 'JBIG'
    url = '/'
    if post:
        post_title = (post.title or '').strip()
        if post_title:
            short_title = post_title[:40] + ('...' if len(post_title) > 40 else '')
            title = f'JBIG · {short_title}'
        if post.board_id:
            url = f'/board/{post.board_id}/{post.id}'

    if notification.comment and not notification.comment.is_deleted and notification.comment.content:
        snippet = notification.comment.content.strip()
        if snippet:
            short_comment = snippet[:60] + ('...' if len(snippet) > 60 else '')
            body = f'{body}\n"{short_comment}"'

    return {
        'title': title,
        'body': body,
        'url': url,
        'tag': f'jbig-noti-{notification.id}',
        'icon': '/JBIG-logo-192.png',
        'badge': '/JBIG-logo-192.png',
    }


def send_web_push(subscription: PushSubscription, payload: dict, *, credentials: tuple[str, str, str] | None = None) -> bool:
    """단일 구독자에게 Web Push를 발송한다. 만료(404/410) 시 구독을 자동 정리한다."""
    if not validate_push_endpoint(subscription.endpoint, resolve_dns=True):
        logger.warning('Blocked invalid push endpoint for subscription %s', subscription.id)
        return False

    priv_pem, pub_b64, subject = credentials or get_vapid_credentials()
    plaintext = json.dumps(payload, ensure_ascii=False).encode('utf-8')
    encrypted_body = encrypt_webpush_payload(plaintext, subscription.p256dh, subscription.auth)
    auth_header = build_vapid_authorization(subscription.endpoint, priv_pem, pub_b64, subject)

    headers = {
        'Authorization': auth_header,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        'TTL': str(MAX_PUSH_TTL_SECONDS),
        'Urgency': 'normal',
    }
    try:
        resp = requests.post(
            subscription.endpoint,
            data=encrypted_body,
            headers=headers,
            timeout=PUSH_TIMEOUT_SECONDS,
            allow_redirects=False,
        )
    except requests.RequestException as exc:
        logger.warning('Web push network error for sub %s: %s', subscription.id, exc)
        return False

    if resp.status_code in (200, 201, 202):
        return True
    if resp.status_code in (404, 410):
        logger.info('Removing expired push subscription %s (HTTP %s)', subscription.id, resp.status_code)
        PushSubscription.objects.filter(id=subscription.id).delete()
        return False

    logger.warning(
        'Web push failed for sub %s with HTTP %s: %s',
        subscription.id,
        resp.status_code,
        (resp.text or '')[:200],
    )
    return False


def _deliver_batch_worker(items: list[tuple[int, dict]]) -> None:
    close_old_connections()
    try:
        recipient_ids = {uid for uid, _ in items}
        subs_by_user: dict[int, list[PushSubscription]] = {}
        for sub in PushSubscription.objects.filter(user_id__in=recipient_ids):
            subs_by_user.setdefault(sub.user_id, []).append(sub)
        if not subs_by_user:
            return
        credentials = get_vapid_credentials()
        for recipient_id, payload in items:
            for sub in subs_by_user.get(recipient_id, ()):
                try:
                    send_web_push(sub, payload, credentials=credentials)
                except Exception:
                    logger.exception('Unexpected error sending web push to sub %s', sub.id)
    finally:
        close_old_connections()


def _is_test_mode() -> bool:
    return 'test' in sys.argv or os.getenv('JBIG_DISABLE_WEBPUSH') == '1'


def _build_push_item(notification: Notification) -> tuple[int, dict] | None:
    """받는 사람이 글을 읽을 수 있을 때만 (받는 사람 id, 페이로드)를 만든다.

    알림 목록(visible_notifications)과 같은 기준이라, 읽기 권한을 잃은 글의 제목과 댓글이 푸시로 새지 않는다.
    """
    if not notification or not notification.recipient_id:
        return None
    if notification.post_id and not (
        Post.objects.readable_for_user(notification.recipient).filter(pk=notification.post_id).exists()
    ):
        return None
    return notification.recipient_id, build_notification_push_payload(notification)


def dispatch_push_for_notifications(notifications: list[Notification]) -> None:
    """알림 생성 트랜잭션 커밋 후 백그라운드 스레드로 Web Push를 발송한다.

    푸시는 부가 기능이다. 여기서 실패해도 댓글, 좋아요 같은 원래 요청은 성공해야 하므로 예외를 밖으로 내보내지 않는다.
    """
    if not notifications or _is_test_mode():
        return
    items = []
    for notification in notifications:
        try:
            item = _build_push_item(notification)
        except Exception:
            logger.exception('Failed to build web push for notification %s', getattr(notification, 'id', None))
            continue
        if item:
            items.append(item)
    if not items:
        return

    def _spawn():
        thread = threading.Thread(
            target=_deliver_batch_worker,
            args=(items,),
            name='jbig-webpush',
            daemon=True,
        )
        thread.start()

    transaction.on_commit(_spawn)
