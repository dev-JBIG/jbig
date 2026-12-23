"""Web Push (VAPID, aes128gcm 암호화, 구독 API, 만료 정리) 단위 테스트."""
import base64
import os
import struct
import threading
from unittest.mock import MagicMock, patch

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from django.contrib.auth import get_user_model
from django.test import TransactionTestCase
from rest_framework.test import APIClient, APITestCase

from boards.models import Board, Category, Comment, Notification, Post, PushSubscription, WebPushConfig
from boards.webpush import (
    _b64url_encode,
    build_vapid_authorization,
    dispatch_push_for_notifications,
    encrypt_webpush_payload,
    get_vapid_credentials,
    send_web_push,
    validate_push_endpoint,
    validate_subscription_keys,
)

User = get_user_model()


def _make_ua_keys():
    priv = ec.generate_private_key(ec.SECP256R1())
    pub_bytes = priv.public_key().public_bytes(
        encoding=serialization.Encoding.X962,
        format=serialization.PublicFormat.UncompressedPoint,
    )
    auth_bytes = os.urandom(16)
    return priv, _b64url_encode(pub_bytes), _b64url_encode(auth_bytes), pub_bytes, auth_bytes


class WebPushCryptoAndApiTests(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email='pushuser@jbnu.ac.kr',
            username='푸시유저',
            password='Password123!',
            semester=8,
            is_active=True,
        )
        self.other = User.objects.create_user(
            email='pushother@jbnu.ac.kr',
            username='다른유저',
            password='Password123!',
            semester=8,
            is_active=True,
        )

    def test_aes128gcm_encryption_roundtrip(self):
        ua_priv, p256dh, auth, ua_pub_bytes, auth_bytes = _make_ua_keys()
        plaintext = b'{"title":"JBIG","body":"\xec\x95\x8c\xeb\xa6\xbc"}'
        encrypted = encrypt_webpush_payload(plaintext, p256dh, auth)

        salt = encrypted[:16]
        rs = struct.unpack('!I', encrypted[16:20])[0]
        idlen = encrypted[20]
        as_pub_bytes = encrypted[21:21 + idlen]
        ciphertext = encrypted[21 + idlen:]

        self.assertEqual(rs, 4096)
        self.assertEqual(idlen, 65)

        as_pub = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), as_pub_bytes)
        ecdh_secret = ua_priv.exchange(ec.ECDH(), as_pub)
        ikm = HKDF(
            algorithm=hashes.SHA256(),
            length=32,
            salt=auth_bytes,
            info=b'WebPush: info\x00' + ua_pub_bytes + as_pub_bytes,
        ).derive(ecdh_secret)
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

        decrypted = AESGCM(cek).decrypt(nonce, ciphertext, None)
        self.assertEqual(decrypted, plaintext + b'\x02')

    def test_vapid_auto_bootstrap_and_header(self):
        priv1, pub1, sub1 = get_vapid_credentials()
        priv2, pub2, sub2 = get_vapid_credentials()
        self.assertEqual(priv1, priv2)
        self.assertEqual(pub1, pub2)
        self.assertEqual(sub1, sub2)
        self.assertEqual(WebPushConfig.objects.count(), 1)

        header = build_vapid_authorization(
            'https://fcm.googleapis.com/fcm/send/sample',
            priv1,
            pub1,
            sub1,
        )
        self.assertTrue(header.startswith('vapid t='))
        self.assertIn(f', k={pub1}', header)

    def test_endpoint_and_key_validation(self):
        self.assertTrue(validate_push_endpoint('https://fcm.googleapis.com/fcm/send/abc'))
        self.assertTrue(validate_push_endpoint('https://web.push.apple.com/QABCD123'))
        self.assertFalse(validate_push_endpoint('http://fcm.googleapis.com/fcm/send/abc'))
        self.assertFalse(validate_push_endpoint('https://localhost/push'))
        self.assertFalse(validate_push_endpoint('https://127.0.0.1/push'))
        self.assertFalse(validate_push_endpoint('https://10.0.0.1/push'))
        self.assertFalse(validate_push_endpoint('https://169.254.169.254/latest/meta-data'))

        _, p256dh, auth, _, _ = _make_ua_keys()
        self.assertTrue(validate_subscription_keys(p256dh, auth))
        self.assertFalse(validate_subscription_keys('invalid', auth))
        self.assertFalse(validate_subscription_keys(p256dh, base64.urlsafe_b64encode(b'short').decode()))

    def test_vapid_subscribe_and_unsubscribe_api(self):
        self.client.force_authenticate(user=self.user)
        res = self.client.get('/api/notifications/push/vapid-public-key/')
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.data['public_key'])

        _, p256dh, auth, _, _ = _make_ua_keys()
        endpoint = 'https://fcm.googleapis.com/fcm/send/test-endpoint-1'

        # 잘못된 엔드포인트 거부
        bad = self.client.post('/api/notifications/push/subscribe/', {
            'endpoint': 'http://127.0.0.1/bad',
            'keys': {'p256dh': p256dh, 'auth': auth},
        }, format='json')
        self.assertEqual(bad.status_code, 400)

        # 정상 구독
        ok = self.client.post('/api/notifications/push/subscribe/', {
            'endpoint': endpoint,
            'keys': {'p256dh': p256dh, 'auth': auth},
        }, format='json')
        self.assertEqual(ok.status_code, 201)
        self.assertEqual(PushSubscription.objects.filter(user=self.user, endpoint=endpoint).count(), 1)

        # 다른 사용자가 같은 디바이스(엔드포인트)로 로그인 후 재구독 시 소유권 갱신
        self.client.force_authenticate(user=self.other)
        ok2 = self.client.post('/api/notifications/push/subscribe/', {
            'endpoint': endpoint,
            'keys': {'p256dh': p256dh, 'auth': auth},
        }, format='json')
        self.assertEqual(ok2.status_code, 201)
        self.assertEqual(PushSubscription.objects.get(endpoint=endpoint).user_id, self.other.id)

        # 구독 해제
        unsub = self.client.post('/api/notifications/push/unsubscribe/', {
            'endpoint': endpoint,
        }, format='json')
        self.assertEqual(unsub.status_code, 200)
        self.assertEqual(unsub.data['deleted'], 1)
        self.assertFalse(PushSubscription.objects.filter(endpoint=endpoint).exists())

    @patch('boards.webpush.validate_push_endpoint', return_value=True)
    @patch('boards.webpush.requests.post')
    def test_expired_subscription_removed_on_410(self, mock_post, _mock_validate):
        _, p256dh, auth, _, _ = _make_ua_keys()
        sub = PushSubscription.objects.create(
            user=self.user,
            endpoint='https://fcm.googleapis.com/fcm/send/expired-1',
            p256dh=p256dh,
            auth=auth,
        )
        mock_resp = MagicMock(status_code=410, text='Gone')
        mock_post.return_value = mock_resp

        sent = send_web_push(sub, {'title': 'JBIG', 'body': 'test', 'url': '/'})
        self.assertFalse(sent)
        self.assertFalse(PushSubscription.objects.filter(id=sub.id).exists())


@patch('boards.webpush._is_test_mode', return_value=False)
@patch('boards.webpush._deliver_batch_worker')
class WebPushDispatchTests(TransactionTestCase):
    """댓글, 좋아요 요청에서 실제로 타는 발송 경로. 발송 스레드가 할 일만 가로챈다."""

    def setUp(self):
        self.author = User.objects.create_user(
            email='author@jbnu.ac.kr', username='글쓴이', password='Password123!', semester=8, is_active=True,
        )
        self.no_semester = User.objects.create_user(
            email='nosem@jbnu.ac.kr', username='기수없음', password='Password123!', is_active=True,
        )
        category = Category.objects.create(name='푸시')
        self.board = Board.objects.create(name='푸시 게시판', category=category)
        self.post = Post.objects.create(author=self.author, board=self.board, title='제목', content_md='본문')

    def _api(self, user):
        client = APIClient()
        client.force_authenticate(user=user)
        return client

    def test_member_without_semester_can_comment_and_like(self, worker, _mode):
        client = self._api(self.no_semester)
        res = client.post(f'/api/posts/{self.post.id}/comments/', {'content': '안녕하세요'}, format='json')
        self.assertEqual(res.status_code, 201)
        self.assertEqual(client.post(f'/api/posts/{self.post.id}/like/').status_code, 200)
        self.assertEqual(Comment.objects.count(), 1)
        for thread in threading.enumerate():
            if thread.name == 'jbig-webpush':
                thread.join(timeout=5)
        bodies = sorted(item[1]['body'] for call in worker.call_args_list for item in call.args[0])
        self.assertEqual(len(bodies), 2)
        self.assertTrue(all(body.startswith('기수없음님이') for body in bodies))

    def test_push_failure_does_not_break_comment(self, worker, _mode):
        with patch('boards.webpush.build_notification_push_payload', side_effect=RuntimeError('boom')):
            res = self._api(self.no_semester).post(
                f'/api/posts/{self.post.id}/comments/', {'content': '댓글'}, format='json',
            )
        self.assertEqual(res.status_code, 201)
        worker.assert_not_called()

    def test_no_push_for_post_recipient_can_no_longer_read(self, worker, _mode):
        self.board.read_permission = 'staff'
        self.board.save()
        notification = Notification.objects.create(
            recipient=self.no_semester, actor=self.author,
            notification_type=Notification.NotificationType.REPLY, post=self.post,
        )
        dispatch_push_for_notifications([notification])
        worker.assert_not_called()
